import { execFile } from "node:child_process";
import { chownSync, closeSync, existsSync, openSync, readFileSync, readSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";

const URL_RE = /https?:\/\/[^\s"'<>)]+/g;

/** Login state for the agent's credentials file: exists? + a short content
 * hash the gateway uses to detect a new/refreshed login (never the secret). */
export function credentialState(agent: string, credsPath: string): {
  agent: string;
  authed: boolean;
  hash: string;
  /** The credentials file exists but its token is DEAD (past its hard expiry) — the agent is
   * effectively logged out even though the file is present. This is the blind spot that hid an
   * expired claude login on a prod pod for weeks (2026-08-22): `authed` used to be file-presence. */
  expired: boolean;
  /** The HARD-expiry epoch (ms) of the refresh token, when the credential shape exposes it — the
   * moment past which no refresh is possible. Drives the "sign-in expiring soon" fault (the
   * keepalive isn't keeping up). null when unknown (odd shape, API key, or unreadable). */
  expiresAt: number | null;
} {
  try {
    const content = readFileSync(credsPath, "utf8");
    const hash = createHash("sha256").update(content).digest("hex").slice(0, 16);
    if (content.trim().length === 0) return { agent, authed: false, hash, expired: false, expiresAt: null };
    const expiresAt = credentialExpiresAt(agent, content);
    // A rejected refresh (invalid_grant) makes Claude blank the tokens but KEEP refreshTokenExpiresAt,
    // so the hard expiry alone still reads healthy (owner investigation, 2026-11-04). Blank = dead.
    const expired = (expiresAt != null && expiresAt < Date.now()) || credentialBlanked(agent, content);
    return { agent, authed: !expired, hash, expired, expiresAt };
  } catch {
    return { agent, authed: false, hash: "", expired: false, expiresAt: null };
  }
}

/**
 * Has a requested reconnect actually LANDED a new login? True only when the credential's hard expiry
 * (refreshTokenExpiresAt) has moved meaningfully FORWARD from where it was when the reconnect began —
 * a fresh login resets the ~30-day clock. A routine access-token refresh rewrites the credential file
 * (bumping its mtime) but does NOT move the hard expiry, so an mtime-based "did it land?" check fired
 * within seconds and retired the sign-in window before the owner could paste the code — the code then
 * fell back to the running agent's own pane and the login never completed (velsa, podway dev,
 * 2026-09-13). `marginMs` only rejects jitter: a real reconnect adds WEEKS.
 */
export function reconnectLanded(
  baseExpiresAt: number | null,
  curExpiresAt: number | null,
  marginMs = 60 * 60 * 1000, // 1h
): boolean {
  if (curExpiresAt == null) return false; // no live credential yet — the reconnect is still in progress
  if (baseExpiresAt == null) return true; // there was no prior login to renew; any credential is the new one
  return curExpiresAt > baseExpiresAt + marginMs;
}

/** Claude wrote an emptied login after the server rejected its refresh token: refreshToken "" (and
 * accessToken "", expiresAt 0). Only the Claude OAuth shape; any other shape reads as not blanked. */
function credentialBlanked(agent: string, content: string): boolean {
  if (agent === "codex") return false;
  try {
    const j = JSON.parse(content) as Record<string, unknown>;
    const o = j.claudeAiOauth as Record<string, unknown> | undefined;
    if (!o || typeof o !== "object") return false;
    return o.refreshToken === "" || (o.accessToken === "" && o.expiresAt === 0);
  } catch {
    return false;
  }
}

/** The hard-expiry epoch (ms) from a credential blob, or null when the shape doesn't expose one.
 * Same fields credentialExpired reads — factored so both the expired check and the "expiring soon"
 * fault share ONE definition of where the ceiling lives. */
function credentialExpiresAt(agent: string, content: string): number | null {
  try {
    const j = JSON.parse(content) as Record<string, unknown>;
    if (agent === "codex") {
      const t = ((j.tokens as Record<string, unknown>) ?? j) as Record<string, unknown>;
      return num(t.refresh_token_expires_at) ?? num(t.expires_at) ?? num(t.expiry);
    }
    const o = ((j.claudeAiOauth as Record<string, unknown>) ?? j) as Record<string, unknown>;
    return num(o.refreshTokenExpiresAt);
  } catch {
    return null;
  }
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}
/** Chars that may legally continue a URL on the next screen row (no whitespace). */
const URL_CONTINUATION = /^[A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]+$/;

export interface TmuxExecOpts {
  /** Run tmux as this uid/gid — MUST match the uid the session was spawned
   * with: tmux's server socket lives in /tmp/tmux-<uid>, so a root process
   * querying a dev-owned session finds no server and silently sees nothing. */
  uid?: number;
  gid?: number;
}

function tmux(args: string[], opts: TmuxExecOpts = {}): Promise<string> {
  return new Promise((resolve) => {
    execFile(
      "tmux",
      args,
      { maxBuffer: 4 * 1024 * 1024, uid: opts.uid, gid: opts.gid },
      (err, stdout) => resolve(err ? "" : stdout),
    );
  });
}

/**
 * The PURE half of extractLinks: turn captured pane text into complete URLs.
 *
 * Split out so the wrapped-URL rejoin is testable. It has now failed twice in production and both
 * times the symptom was the same — the cockpit stuck on "Getting Claude's sign-in link…" because
 * the trailing `&state=` was lost — so it gets a test rather than a third fix.
 */
export function linksFromPaneText(text: string, limit = 5): string[] {
  if (!text) return [];

  const lines = text.split("\n");
  const found: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    URL_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = URL_RE.exec(line))) {
      let url = m[0];
      let cut = false;
      // Claude Code 2.1.x indents every row of its sign-in box (2 spaces on a phone, ogo.co.il dev
      // 2026-10-22): continuation rows then start at the URL's OWN indent. Only when spaces alone
      // precede the URL; the start row's `-J` padding is ignored in that case too.
      const indent = /^ +$/.test(line.slice(0, m.index)) ? m.index : 0;
      const lineEnd = indent ? line.trimEnd().length : line.length;
      // The claude /login TUI slices a long URL across consecutive rows, each cut at the pane boundary
      // — but ~2 chars SHORT of the full pane width, so the OLD gate `line.length >= paneWidth - 1`
      // never fired (and its `next.length < paneWidth - 1` broke on every middle row): the trailing
      // `&state=…` was dropped, the URL never completed, and the wizard hung on "Getting the sign-in
      // link…", flaky by pane width (velsa, 2026-08-25). Now: if the match runs to the row end, keep
      // appending the following PURE-URL rows — with NO width math. A row that isn't wholly URL-charset
      // (empty, a shell prompt with its trailing space, or prose with spaces) ends the rejoin, which is
      // exactly the real URL's boundary.
      if (m.index + m[0].length === lineEnd) {
        for (let row = i + 1; row < lines.length; row++) {
          // TRIM THE ROW FIRST. `capture-pane -J` PRESERVES trailing spaces, so the last row of a
          // wrapped URL — the short one — arrives padded to the pane width. URL_CONTINUATION is
          // anchored and disallows spaces, so that row failed and the rejoin stopped one row early,
          // dropping the trailing `&state=…`. isCompleteAuthUrl then rejected the URL forever and the
          // cockpit sat on "Getting Claude's sign-in link…" (test:1, 2026-09-06; measured: the state
          // row was len=79 with a six-space tail — failing the test, passing once trimmed).
          //
          // This is also the 'Missing state parameter' failure from 2026-08-22: that fix corrected the
          // width maths but not the padding, so the same final row was still being lost.
          let raw = lines[row];
          if (!raw) break;
          if (indent) {
            if (!raw.startsWith(" ".repeat(indent)) || raw[indent] === " ") break;
            raw = raw.slice(indent);
          }
          // `capture-pane -J` PRESERVES trailing spaces, so the LAST row of a wrapped URL — being
          // short — arrives padded to the pane width and fails the anchored charset test. That lost
          // the trailing `&state=`, the URL never completed, and the cockpit sat on "Getting Claude's
          // sign-in link…" (test:1, 2026-09-06; the state row measured len=79 with a six-space tail).
          //
          // But the trailing space is LOAD-BEARING elsewhere: it is what ends the rejoin at a shell
          // prompt. Trimming unconditionally made `bash-5.2$ ` read as URL charset and the rejoin
          // swallowed the prompt into the URL — caught by the real-PTY tests, which is why they exist.
          //
          // So a padded row is only accepted when it CONTINUES QUERY PARAMS (`=` or `&`). A prompt has
          // neither; every real continuation of an OAuth URL has both.
          const trimmed = raw.replace(/\s+$/, "");
          const padded = trimmed.length !== raw.length;
          // Inside an indented box no shell prompt can follow at that indent, so trim always.
          // A padded row that is pure base64url is the tail of a wrapped param VALUE (state=…split by the
          // wrap, ogo.co.il dev 2026-11-22): no `=`/`&`, but no prompt is ever made of only these chars
          // either (prompts carry `$`, `#`, `>`, `@`, `:` or a space).
          const next = indent || !padded || /[=&]/.test(trimmed) || /^[A-Za-z0-9_-]+$/.test(trimmed) ? trimmed : raw;
          // A scroll arrow ending the row = the box cut the URL off: report nothing, never a
          // truncated URL (it opens a wrong page).
          if (/[↓▼…]$/.test(next) && URL_CONTINUATION.test(next.slice(0, -1))) {
            cut = true;
            break;
          }
          if (!next || !URL_CONTINUATION.test(next)) break;
          url += next;
          i = row; // consumed — don't re-scan these rows as fresh fragments
        }
      }
      // Strip trailing sentence punctuation the pane text glued on — the CLI often prints the URL at
      // the end of a sentence ("…remote control at https://claude.ai/code/session_x."), and URL_RE
      // includes that trailing `.`, so the captured session/sign-in URL 404s (velsa, n8n pod). None of
      // these chars ever legitimately end one of our URLs (query params end alphanumeric).
      url = url.replace(/[.,;:!?]+$/, "");
      if (!cut) found.push(url);
    }
  }

  const unique = [...new Set(found)];
  // Drop truncated fragments when a longer version was recovered.
  const complete = unique.filter((u) => !unique.some((v) => v !== u && v.startsWith(u)));
  return complete.slice(-limit);
}

/**
 * Extract the most recent URLs from a tmux session. Two wrapping regimes:
 * - Plain output wrapped by tmux: joined-line capture (`-J`) recovers it whole.
 * - TUI screens (e.g. the Claude login box) draw a long URL as SEPARATE
 *   full-width rows — nothing is "wrapped" from tmux's perspective, so `-J`
 *   can't help. We rejoin those: while a URL match runs to the end of a
 *   full-width row and the next row is pure URL-charset, append it.
 * Returns up to `limit` most-recent unique URLs (most recent last); fragments
 * that are strict prefixes of a longer recovered URL are dropped.
 */
export async function extractLinks(
  sessionName: string,
  opts: { scrollback?: number; limit?: number } & TmuxExecOpts = {},
): Promise<string[]> {
  const scrollback = opts.scrollback ?? 200;
  const limit = opts.limit ?? 5;
  const exec: TmuxExecOpts = { uid: opts.uid, gid: opts.gid };

  const text = await tmux(["capture-pane", "-pJ", "-S", `-${scrollback}`, "-t", sessionName], exec);
  if (!text) return [];
    return linksFromPaneText(text, limit);
}

/**
 * Non-whitespace characters currently VISIBLE in the pane (no scrollback).
 * ~0 while a TUI agent is still cold-starting on a blank screen — the client
 * uses this to show a "starting the CLI…" state until something paints.
 */
export async function paneCharCount(sessionName: string, opts: TmuxExecOpts = {}): Promise<number> {
  const text = await tmux(["capture-pane", "-p", "-t", sessionName], opts);
  return (text.match(/\S/g) ?? []).length;
}

/** The pane's visible text (the current screen). Used for the terminal recorder. */
export async function capturePane(sessionName: string, opts: TmuxExecOpts = {}): Promise<string> {
  return tmux(["capture-pane", "-p", "-t", sessionName], opts);
}

export interface RawWindow {
  index: number;
  name: string;
  active: boolean;
}

/** tmux list-windows format string: index<TAB>name<TAB>active. */
export const WINDOW_FORMAT = "#{window_index}\t#{window_name}\t#{window_active}";

/** Parse `tmux list-windows -F WINDOW_FORMAT` output. Pure — unit-tested. A window
 * name may itself contain tabs? No: tmux names can't contain a literal tab in -F
 * output, so split on \t is safe. Bad lines are dropped, result sorted by index. */
export function parseWindowList(out: string): RawWindow[] {
  return out
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => {
      const [idx, name, active] = l.split("\t");
      return { index: Number(idx), name: name ?? "", active: active === "1" };
    })
    .filter((w) => Number.isInteger(w.index))
    .sort((a, b) => a.index - b.index);
}

/** The session's tmux windows, in index order — the source of the web terminal's
 * tab strip (docs/plans/multi-agent-plan.md, "cheap-tabs"). tmux is the multiplexer;
 * this just reads its window list. Returns [] on any tmux error (never throws into
 * the tick loop). */
export async function listWindows(
  sessionName: string,
  opts: TmuxExecOpts = {},
): Promise<RawWindow[]> {
  try {
    return parseWindowList(
      await tmux(["list-windows", "-t", sessionName, "-F", WINDOW_FORMAT], opts),
    );
  } catch {
    return [];
  }
}

/** The tmux target for the AGENT's window. The agent boots in the lowest-index
 * window (the launcher's); everything that must reach the AGENT specifically —
 * the greeter's RC/kickoff typing, scheduled-job injection, the kickoff respawn —
 * must target it, NOT `main` (which resolves to whatever window the user switched
 * to). This is the fix for the Exp-1 finding that `-t main` follows the active
 * window. `windows` MUST be index-sorted (listWindows/parseWindowList are). Falls
 * back to the bare session (active window) when the list is empty — correct when
 * there is only one window. */
export function targetForWindows(sessionName: string, windows: RawWindow[]): string {
  return windows.length > 0 ? `${sessionName}:${windows[0].index}` : sessionName;
}

/** Resolve the agent's window target live from tmux. */
export async function agentWindowTarget(
  sessionName: string,
  opts: TmuxExecOpts = {},
): Promise<string> {
  return targetForWindows(sessionName, await listWindows(sessionName, opts));
}

/**
 * Start an agent in a NEW tmux window on a LIVE session (multi-agent slice 3).
 *
 * Deliberately additive: we do NOT recreate the pod to change its agent set, because
 * a recreate kills the running agent's session — the very session the user is adding
 * a partner to. Creating a window leaves the existing agent untouched.
 *
 * Idempotent by NAME: the window is named after the agent, so a repeated add finds
 * the existing window and returns its index rather than spawning a second copy.
 * Returns the window index, or null if tmux refused.
 */
export async function spawnAgentWindow(
  sessionName: string,
  agent: string,
  command: string,
  opts: TmuxExecOpts = {},
): Promise<number | null> {
  const existing = (await listWindows(sessionName, opts)).find((w) => w.name === agent);
  if (existing) return existing.index;
  try {
    // -d: create it in the background so we do not yank the user's active tab
    // out from under them mid-task.
    await tmux(
      ["new-window", "-d", "-t", sessionName, "-n", agent, "-c", "/home/dev/work", command],
      opts,
    );
  } catch {
    return null;
  }
  return (await listWindows(sessionName, opts)).find((w) => w.name === agent)?.index ?? null;
}

/** Switch the session's active window (a tab click). No-op safe: tmux errors are swallowed. */
export async function selectWindow(
  sessionName: string,
  index: number,
  opts: TmuxExecOpts = {},
): Promise<void> {
  try {
    await tmux(["select-window", "-t", `${sessionName}:${index}`], opts);
  } catch {
    /* window may have closed between list and click — ignore */
  }
}

/**
 * Scroll a pane through tmux's own history (copy mode) and report whether it is still scrolled
 * back. tmux draws in the terminal's ALTERNATE screen, so the browser has no scrollback of its own —
 * the history lives here (owner, 2026-10-22: "can't scroll back"). `lines` > 0 = older (enters copy
 * mode with -e, which leaves it again on reaching the bottom), < 0 = newer, 0 = back to live.
 */
export async function scrollPane(target: string, lines: number, opts: TmuxExecOpts = {}): Promise<boolean> {
  const inMode = async () => (await tmux(["display", "-p", "-t", target, "#{pane_in_mode}"], opts)).trim() === "1";
  if (lines > 0) {
    if (!(await inMode())) await tmux(["copy-mode", "-e", "-t", target], opts);
    await tmux(["send-keys", "-t", target, "-X", "-N", String(lines), "scroll-up"], opts);
  } else if (await inMode()) {
    await tmux(["send-keys", "-t", target, "-X", ...(lines < 0 ? ["-N", String(-lines), "scroll-down"] : ["cancel"])], opts);
  }
  return inMode();
}

/** Open a new shell window in the session, rooted at ~/work, and make it active
 * (the tab strip's "+"). Best-effort — a tmux hiccup shouldn't crash the client. */
export async function newWindow(sessionName: string, opts: TmuxExecOpts = {}): Promise<void> {
  try {
    await tmux(["new-window", "-t", sessionName, "-c", "/home/dev/work"], opts);
  } catch {
    /* ignore — the client re-reads the window list on the next refresh */
  }
}

/** Cheap non-crypto hash so the recorder only writes when the screen changed. */
export function paneHash(s: string): string {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
  return h.toString(36);
}

export interface IdleStatus {
  idleMs: number;
  idle: boolean;
  ready: boolean;
}

export function idleStatus(idleMs: number, thresholdMs: number, ready: boolean): IdleStatus {
  return { idleMs, idle: idleMs >= thresholdMs, ready };
}

/** Where Claude Code records each session, incl. the RC bridge id once active. */
/**
 * Where the live agent sessions write their state.
 *
 * Overridable ONLY so tests can be hermetic. It was a hard-coded path, and
 * `sessionStateFromDisk()` is consulted while deciding whether remote control came up — so on
 * any machine with a live Claude session (a dev pod, the CI runner) the greeter found a real URL
 * and reported rcActive TRUE no matter what the test's fake tmux said. The suite then passed or
 * failed on machine history rather than on the code, which is the exact trap greeter.test.ts
 * already documents for the RC-session hash.
 */
const sessionsDir = (): string =>
  process.env.PODWAY_SESSIONS_DIR || "/home/dev/.claude/sessions";

/**
 * Is this session file's owning process still running? `<pid>.json` files are
 * left behind on exit, so "the file exists" says nothing about the session. On
 * Linux /proc is the cheap, permission-free answer (we share the pod with the
 * CLI, so no cross-user surprises).
 */
function pidAlive(name: string): boolean {
  return /^\d+$/.test(name) && existsSync(`/proc/${name}`);
}

/**
 * Claude Code's own view of a session, read from `~/.claude/sessions/<pid>.json`
 * rather than scraped from the terminal.
 *
 * - `bridgeSessionId` ("session_…") appears once remote control is active → the
 *   hand-off URL is `https://claude.ai/code/<bridgeSessionId>`. Robust where
 *   pane-scraping isn't: the printed URL wraps across Claude's TUI box padding.
 * - `status` is the agent's REAL state — `busy` | `shell` | `idle` | `waiting`.
 *   This is the honest "is it working?" signal. Terminal output is NOT: measured
 *   live 2026-07-17, a session sitting at `waiting` repaints every ~15–32s, so
 *   output-based idle resets forever and the pod never sleeps (5h+ observed),
 *   while `busy` pairs with ~0ms idle. See docs/plans/pre-alpha-plan.md P0.1.
 *
 * Files are named `<pid>.json` and OUTLIVE their process (a killed/restarted CLI
 * leaves its last state behind), so we only read sessions whose pid is still
 * alive. A stale file otherwise reports a dead session's `busy` (pod never
 * sleeps) or its `bridgeSessionId` (we believe remote control is on when it
 * isn't, and hand out a dead URL).
 */
/**
 * Claude's session file says "shell" both while a turn runs a command AND while Claude sits IDLE with a
 * background task still running (a server it started, "1 shell still running" in its footer). Treating the
 * idle case as busy deferred every scheduled job and notice on the GTM pod for days, showed "Working" on
 * its card and kept it out of night updates (2026-11-11). The pane tells them apart: Claude prints
 * "esc to interrupt" only while a turn runs. main.ts samples the agent pane while the file says "shell".
 */
export function readShellPane(text: string): { idle: boolean; bgTasks: number } {
  const idle = !/esc to interrupt/i.test(text);
  const m = /(\d+)\s+(?:background\s+)?shells?\b/i.exec(text);
  return { idle, bgTasks: m ? Number(m[1]) : idle ? 1 : 0 };
}
let shellHint: { idle: boolean; bgTasks: number; at: number } | null = null;
/** The Remote Control link of the live Claude running in ONE tmux pane ("main:@0.%0", as Claude writes it
 * in its session file's `tmux` field), or undefined. Per pane, so an added Claude's link never reads as the
 * primary's. The greeter uses it to never type `/remote-control` into an already-linked Claude: that only
 * opens the "Disconnect this session / ❯ Continue" menu (emailprices.com, 2026-12-01). */
export function bridgeUrlForPane(tmuxRef: string): string | undefined {
  let files: string[];
  try {
    files = readdirSync(sessionsDir());
  } catch {
    return undefined;
  }
  for (const f of files) {
    if (!f.endsWith(".json") || !pidAlive(f.slice(0, -".json".length))) continue;
    try {
      const j = JSON.parse(readFileSync(`${sessionsDir()}/${f}`, "utf8")) as { tmux?: unknown; bridgeSessionId?: unknown };
      if (j.tmux === tmuxRef && typeof j.bridgeSessionId === "string" && j.bridgeSessionId.startsWith("session_")) {
        return `https://claude.ai/code/${j.bridgeSessionId}`;
      }
    } catch {
      // skip unreadable/partial files
    }
  }
  return undefined;
}

/** How long a pane reading counts: a stale "idle" must never hide a turn that started since. */
export const SHELL_HINT_MS = 45_000;
export function noteShellPane(text: string, now = Date.now()): void {
  shellHint = { ...readShellPane(text), at: now };
}

/** The agent pane's ref as Claude writes it in its session file's `tmux` field ("main:@0.%0"), or undefined. */
export async function agentPaneRef(sessionName: string, opts: TmuxExecOpts = {}): Promise<string | undefined> {
  const target = await agentWindowTarget(sessionName, opts);
  const ref = await tmux(["display-message", "-p", "-t", target, "#{session_name}:#{window_id}.#{pane_id}"], opts).catch(() => "");
  return ref.trim() || undefined;
}

/** `paneRef`: read only the Claude in that pane (a session file with no `tmux` field still counts). Without
 * it every live Claude is merged — so a leftover sign-in window stuck at /login ("dialog open") read as the
 * AGENT waiting on the owner, and held its chat jobs all day (TheAgenticWork, 2026-12-01). */
export function sessionStateFromDisk(now = Date.now(), paneRef?: string): {
  url?: string;
  status?: string;
  /** Claude's own status before the pane refinement ("shell" stays "shell" here). */
  rawStatus?: string;
  /** Background tasks of an IDLE Claude (status refined from "shell" to "idle"). */
  bgTasks?: number;
  waitingFor?: string;
  startedAt?: number;
} {
  let files: string[];
  try {
    files = readdirSync(sessionsDir());
  } catch {
    return {};
  }
  const out: { url?: string; status?: string; rawStatus?: string; bgTasks?: number; waitingFor?: string; startedAt?: number } = {};
  for (const f of files) {
    if (!f.endsWith(".json")) continue;
    if (!pidAlive(f.slice(0, -".json".length))) continue;
    try {
      const j = JSON.parse(readFileSync(`${sessionsDir()}/${f}`, "utf8")) as {
        bridgeSessionId?: unknown;
        status?: unknown;
        waitingFor?: unknown;
        startedAt?: unknown;
        tmux?: unknown;
      };
      if (paneRef && typeof j.tmux === "string" && j.tmux !== paneRef) continue;
      // Newest live claude start (rc-heartbeat.ts: a just-restarted claude has no heartbeat yet).
      if (typeof j.startedAt === "number" && (out.startedAt == null || j.startedAt > out.startedAt)) out.startedAt = j.startedAt;
      // `waitingFor: "dialog open"` — the CLI telling us a modal is blocking the
      // session. Read live 2026-07-17 off a pod stuck on the Remote Control menu.
      if (!out.waitingFor && typeof j.waitingFor === "string") out.waitingFor = j.waitingFor;
      if (!out.url && typeof j.bridgeSessionId === "string" && j.bridgeSessionId.startsWith("session_")) {
        out.url = `https://claude.ai/code/${j.bridgeSessionId}`;
      }
      // Any session that's actively working wins — a pod is "working" if ANY of
      // its sessions is busy/running a shell.
      if (typeof j.status === "string" && (!out.status || j.status === "busy" || j.status === "shell")) {
        out.status = j.status;
      }
    } catch {
      // skip unreadable/partial files
    }
  }
  out.rawStatus = out.status;
  if (out.status === "shell" && shellHint?.idle && now - shellHint.at < SHELL_HINT_MS) {
    out.status = "idle";
    out.bgTasks = shellHint.bgTasks;
  }
  return out;
}

const CLAUDE_PROJECTS_DIR = "/home/dev/.claude/projects";
const CODEX_SESSIONS_DIR = "/home/dev/.codex/sessions";

/** Parse the timestamp of the LAST entry in a Claude transcript. Reads only the file's TAIL so a huge
 * transcript costs a bounded read, not a full slurp. Claude appends one JSON object per line, each
 * with a top-level `"timestamp":"<ISO>"`. Returns epoch ms of the newest line that has one, else 0. */
/**
 * The last `maxBytes` of a text file, starting at a line boundary ("" if missing/unreadable).
 * The autopilot read the WHOLE Claude transcript every 30 s to look at its last 400 lines; on the
 * afisha crawler (2026-10-25) that file was 475 MB, so the pod-agent peaked at 2.75 GB and the pod
 * hit out-of-memory when its crawl spiked too.
 */
/** Every live Claude with Remote Control on: its bridge id ("session_…") and its transcript path
 * (`~/.claude/projects/<cwd-with-slashes-as-dashes>/<sessionId>.jsonl`, the mapping boot.ts uses). */
export function liveBridgeSessions(claudeRoot = CLAUDE_PROJECTS_DIR): { bridgeSessionId: string; transcript: string }[] {
  let files: string[];
  try {
    files = readdirSync(sessionsDir());
  } catch {
    return [];
  }
  const out: { bridgeSessionId: string; transcript: string }[] = [];
  for (const f of files) {
    if (!f.endsWith(".json") || !pidAlive(f.slice(0, -".json".length))) continue;
    try {
      const j = JSON.parse(readFileSync(`${sessionsDir()}/${f}`, "utf8")) as { bridgeSessionId?: unknown; sessionId?: unknown; cwd?: unknown };
      if (typeof j.bridgeSessionId !== "string" || !j.bridgeSessionId.startsWith("session_")) continue;
      if (typeof j.sessionId !== "string" || typeof j.cwd !== "string") continue;
      out.push({ bridgeSessionId: j.bridgeSessionId, transcript: `${claudeRoot}/${j.cwd.replace(/\//g, "-")}/${j.sessionId}.jsonl` });
    } catch {
      // skip unreadable/partial files
    }
  }
  return out;
}

/** PIDs of the live Claude sessions (~/.claude/sessions/<pid>.json). */
export function claudeSessionPids(): number[] {
  try {
    return readdirSync(sessionsDir())
      .filter((f) => f.endsWith(".json") && pidAlive(f.slice(0, -5)))
      .map((f) => Number(f.slice(0, -5)))
      .filter((n) => Number.isInteger(n) && n > 0);
  } catch {
    return [];
  }
}

/**
 * Total CPU ms used by every DESCENDANT of `roots` (the agent's background shells and what they ran,
 * incl. reaped children via cutime/cstime) — read from /proc. Undefined with no roots or no /proc.
 * The autopilot uses it to tell a background job that works from one that only waits.
 * ponytail: assumes USER_HZ = 100 (true on Linux x86/arm builds we ship).
 */
export function descendantsCpuMs(roots: number[], proc = "/proc"): number | undefined {
  if (!roots.length) return undefined;
  const kids = new Map<number, number[]>();
  const cpu = new Map<number, number>();
  let entries: string[];
  try {
    entries = readdirSync(proc).filter((d) => /^\d+$/.test(d));
  } catch {
    return undefined;
  }
  for (const d of entries) {
    try {
      const st = readFileSync(`${proc}/${d}/stat`, "utf8");
      const f = st.slice(st.lastIndexOf(")") + 2).split(" "); // f[0]=state f[1]=ppid … f[11..14]=u/s/cu/cs time
      const pid = Number(d);
      const ppid = Number(f[1]);
      cpu.set(pid, (Number(f[11]) + Number(f[12]) + Number(f[13]) + Number(f[14])) * 10);
      kids.set(ppid, [...(kids.get(ppid) ?? []), pid]);
    } catch {
      /* the process exited mid-scan */
    }
  }
  let total = 0;
  const stack = roots.flatMap((r) => kids.get(r) ?? []);
  const seen = new Set<number>();
  while (stack.length) {
    const p = stack.pop()!;
    if (seen.has(p)) continue;
    seen.add(p);
    total += cpu.get(p) ?? 0;
    stack.push(...(kids.get(p) ?? []));
  }
  return total;
}

export function readTail(file: string, maxBytes = 2 * 1024 * 1024): string {
  let fd = -1;
  try {
    const size = statSync(file).size;
    const n = Math.min(size, maxBytes);
    if (n === 0) return "";
    fd = openSync(file, "r");
    const buf = Buffer.alloc(n);
    readSync(fd, buf, 0, n, size - n);
    const text = buf.toString("utf8");
    // Started mid-file: drop the partial first line.
    return n < size ? text.slice(text.indexOf("\n") + 1) : text;
  } catch {
    return "";
  } finally {
    if (fd >= 0) try { closeSync(fd); } catch { /* already closed */ }
  }
}

function lastTimestampInJsonl(file: string): number {
  let fd = -1;
  try {
    const size = statSync(file).size;
    if (size === 0) return 0;
    const readBytes = Math.min(size, 65536);
    fd = openSync(file, "r");
    const buf = Buffer.alloc(readBytes);
    readSync(fd, buf, 0, readBytes, size - readBytes);
    const lines = buf.toString("utf8").split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      const m = lines[i].match(/"timestamp"\s*:\s*"([^"]+)"/);
      if (m) {
        const t = Date.parse(m[1]);
        if (Number.isFinite(t)) return t;
      }
    }
    return 0;
  } catch {
    return 0;
  } finally {
    if (fd >= 0) try { closeSync(fd); } catch { /* already closed */ }
  }
}

/**
 * The HONEST "last active" signal: ms since the agent's most recent transcript entry — a message,
 * tool CALL, or tool RESULT — across Claude and Codex. This is the same source the Claude app shows
 * ("active 5h ago"), and it correctly reports a pod that's mid-task (running a tool logs entries) as
 * recent, while a genuinely-quiet pod ages. It is NOT `idleMs` (terminal OUTPUT time — spinners and
 * redraws tick it) and NOT the file mtime (touched by non-message re-saves). Claude carries a
 * per-entry ISO `timestamp` we parse; Codex has no such field we read, so its rollout file MTIME
 * stands in (honest per codexActivityFromDisk). Returns null when nothing has been written yet.
 */
export function lastAgentActivityMs(
  now = Date.now(),
  claudeRoot = CLAUDE_PROJECTS_DIR,
  codexRoot = CODEX_SESSIONS_DIR,
): number | null {
  let newest = 0;
  const walk = (dir: string, depth: number, maxDepth: number, onFile: (path: string, name: string) => void): void => {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      const p = `${dir}/${name}`;
      try {
        const st = statSync(p);
        if (st.isDirectory()) {
          if (depth < maxDepth) walk(p, depth + 1, maxDepth, onFile);
        } else {
          onFile(p, name);
        }
      } catch {
        /* skip */
      }
    }
  };
  // Claude: newest per-entry timestamp across all transcripts.
  walk(claudeRoot, 0, 5, (p, name) => {
    if (!name.endsWith(".jsonl")) return;
    const ts = lastTimestampInJsonl(p);
    if (ts > newest) newest = ts;
  });
  // Codex: rollout file mtime (no parseable per-entry timestamp).
  walk(codexRoot, 0, 3, (p, name) => {
    if (!name.startsWith("rollout-") || !name.endsWith(".jsonl")) return;
    try {
      const m = statSync(p).mtimeMs;
      if (m > newest) newest = m;
    } catch {
      /* skip */
    }
  });
  if (newest === 0) return null;
  return Math.max(0, now - newest);
}

/**
 * The text of an OWNER's turn in one transcript line, or null (activation funnel: "agent first message").
 * Claude: a `user` entry that is not meta, not a subagent's, and not a tool result. Codex: an
 * `event_msg` of type `user_message`. Turns Podway itself typed are not the owner's: the kickoff/resume
 * triggers and the kickoff text (`ignore`), slash commands and harness tags (`<…>`), `[podway…]` notices and
 * autopilot nudges.
 */
export function ownerTurn(line: string, ignore: ReadonlySet<string>): { text: string; at: number } | null {
  let d: Record<string, any>;
  try {
    d = JSON.parse(line);
  } catch {
    return null;
  }
  let text: string | null = null;
  if (d?.type === "user" && !d.isMeta && !d.isSidechain && d.message?.role === "user") {
    const c = d.message.content;
    if (typeof c === "string") text = c;
    else if (Array.isArray(c) && !c.some((b) => b?.type === "tool_result")) {
      text = c.filter((b) => b?.type === "text").map((b) => String(b.text ?? "")).join(" ");
    }
  } else if (d?.type === "event_msg" && d.payload?.type === "user_message") {
    text = String(d.payload.message ?? "");
  }
  const t = text?.trim();
  if (!t || t.startsWith("<") || t.startsWith("/") || t.startsWith("[podway") || t.includes("(Autopilot:") || ignore.has(t)) return null;
  const at = Date.parse(String(d.timestamp ?? ""));
  return Number.isFinite(at) ? { text: t, at } : null;
}

/**
 * When the owner first typed to the agent (epoch ms), or null — read incrementally: each file from where
 * the last call stopped, and never again once found (a first turn never changes). The reader is stateful;
 * the pod-agent keeps one.
 */
export function firstOwnerTurnReader(
  ignore: () => string[],
  claudeRoot = CLAUDE_PROJECTS_DIR,
  codexRoot = CODEX_SESSIONS_DIR,
): () => number | null {
  let found: number | null = null;
  const offsets = new Map<string, number>();
  const scan = (file: string, skip: ReadonlySet<string>): number | null => {
    let fd = -1;
    try {
      const size = statSync(file).size;
      const from = offsets.get(file) ?? 0;
      if (size <= from) return null;
      fd = openSync(file, "r");
      // ponytail: at most 4 MB per call per file; a bigger backlog is read over the next calls.
      const buf = Buffer.alloc(Math.min(size - from, 4 << 20));
      readSync(fd, buf, 0, buf.length, from);
      const end = buf.lastIndexOf(10); // only whole lines; a half-written one is read next time
      if (end < 0) return null;
      offsets.set(file, from + end + 1);
      let first: number | null = null;
      for (const line of buf.subarray(0, end).toString("utf8").split("\n")) {
        const turn = line.includes('"user') ? ownerTurn(line, skip) : null;
        if (turn && (first === null || turn.at < first)) first = turn.at;
      }
      return first;
    } catch {
      return null;
    } finally {
      if (fd >= 0) try { closeSync(fd); } catch { /* already closed */ }
    }
  };
  const walk = (dir: string, depth: number, onFile: (p: string) => void): void => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names) {
      const p = `${dir}/${n}`;
      try {
        if (statSync(p).isDirectory()) {
          if (depth < 5) walk(p, depth + 1, onFile);
        } else if (n.endsWith(".jsonl")) onFile(p);
      } catch {
        /* skip */
      }
    }
  };
  return () => {
    if (found !== null) return found;
    const skip = new Set(ignore().map((s) => s.trim()).filter(Boolean));
    let first: number | null = null;
    const onFile = (p: string) => {
      const t = scan(p, skip);
      if (t !== null && (first === null || t < first)) first = t;
    };
    walk(claudeRoot, 0, onFile);
    walk(codexRoot, 0, onFile);
    found = first;
    return found;
  };
}
/**
 * The newest Claude transcript .jsonl for a given working directory, or null if none.
 *
 * Claude Code stores a session's transcript at
 * `~/.claude/projects/<cwd-with-slashes-as-dashes>/<session-id>.jsonl` — the same mapping the pod's
 * own resume uses (boot.ts: `pwd | sed "s|/|-|g"`). The context-overflow guard needs the ACTIVE
 * session's transcript to trim its image blobs, and "newest by last-entry timestamp" is the active
 * one. Scoped to the one project dir (not a fleet-wide walk) so it can't pick another repo's session.
 */
export function newestClaudeTranscript(cwd: string, claudeRoot = CLAUDE_PROJECTS_DIR): string | null {
  const dir = `${claudeRoot}/${cwd.replace(/\//g, "-")}`;
  let best: string | null = null;
  let bestTs = -1;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return null;
  }
  for (const name of names) {
    if (!name.endsWith(".jsonl")) continue;
    const p = `${dir}/${name}`;
    const ts = lastTimestampInJsonl(p) || (() => { try { return statSync(p).mtimeMs; } catch { return 0; } })();
    if (ts > bestTs) { bestTs = ts; best = p; }
  }
  return best;
}

/** Codex writes NO live state file (unlike Claude), and its TUI can't be reliably scraped
 * (stripped binary; the pane is often not even rendering). But it APPENDS to a rollout log
 * `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` as it works — every message / tool call /
 * tool result. So the newest rollout's MTIME is an honest activity signal that survives
 * Codex version bumps: fresh ⇒ working, stale ⇒ idle. Null when Codex has no session yet. */
const CODEX_BUSY_MS = 60_000;
export function codexActivityFromDisk(
  now = Date.now(),
  root = CODEX_SESSIONS_DIR,
): "busy" | "idle" | null {
  let newest = 0;
  const walk = (dir: string, depth: number): void => {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      const p = `${dir}/${name}`;
      try {
        const st = statSync(p);
        if (st.isDirectory()) {
          if (depth < 3) walk(p, depth + 1); // YYYY/MM/DD nesting, bounded
        } else if (name.startsWith("rollout-") && name.endsWith(".jsonl")) {
          if (st.mtimeMs > newest) newest = st.mtimeMs;
        }
      } catch {
        /* skip */
      }
    }
  };
  walk(root, 0);
  if (newest === 0) return null; // no session written yet — Codex is present but hasn't run
  return now - newest < CODEX_BUSY_MS ? "busy" : "idle";
}

/** Same cap/strip as the provider-side `/healthz` sanitizer (`cleanStr` in
 * packages/provider/src/incus/provider.ts): control characters stripped, length capped.
 * Duplicated here (not imported) because pod-agent is the UPSTREAM producer of the field —
 * provider re-sanitizes on the way in, this is belt-and-suspenders at the source so a
 * careless env marker never leaves the pod as raw multi-line log content. */
const MAX_HEALTH_STR = 300;
function cleanStr(s: string): string {
  // Char-code filter (not a regex literal) so raw control bytes never get embedded in this
  // source file directly -- replace ASCII control chars (codes 0-31) and DEL (127) with a
  // space, same rule as the provider-side sanitizer, then cap the length.
  let out = "";
  for (let i = 0; i < s.length && out.length < MAX_HEALTH_STR; i++) {
    const code = s.charCodeAt(i);
    out += code < 32 || code === 127 ? " " : s[i];
  }
  return out;
}

/** First-boot setup ended with a failed step and has not succeeded since: "failed" = init.sh runs it again at the
 * next start; "app-answers" = the app worked at the last start, so init.sh left it alone. null = no failure. */
export function setupFailedOnDisk(homeDir = "/home/dev"): "failed" | "app-answers" | null {
  if (existsSync(`${homeDir}/.podway-setup-done`)) return null;
  try {
    return readFileSync(`${homeDir}/.podway-setup-failed`, "utf8").trim() === "app-answers" ? "app-answers" : "failed";
  } catch {
    return null;
  }
}

/** Shown in place of the last milestone ("ghost is live"), which is not true any more. */
export const SETUP_FAILED_PROGRESS = "Setup did not finish. Restart the pod to try again.";

/**
 * The CURRENT env-declared first-boot setup milestone (see
 * openspec/changes/add-deploy-progress/design.md) — a generic marker convention so ANY
 * environment can surface its own deploy progress without the platform parsing app-specific
 * output. Present only WHILE setup is actively running: `~/.podway-setup-running` exists and
 * `~/.podway-setup-done` does not (mirrors boot.ts's WAIT_FOR_SETUP gate). Older images/envs
 * that never write either marker file correctly read as "setup not running" → null.
 *
 * Prefers the bare message in `~/.podway-progress` (the unambiguous "current" value an env or
 * its `progress()` helper keeps up to date); else falls back to the LAST
 * `podway-progress: <message>` line in `~/.podway-setup.log` (init.sh tees all setup-step
 * stdout/stderr there verbatim, no prefixing). Returns null once setup is done or no marker was
 * ever emitted (an env that opts out is unaffected). Sanitized like every other `/healthz`
 * string so this can never smuggle raw log content or a secret past the health boundary.
 */
export function setupProgressFromDisk(homeDir = "/home/dev"): string | null {
  const running = existsSync(`${homeDir}/.podway-setup-running`);
  const done = existsSync(`${homeDir}/.podway-setup-done`);
  if (!running || done) return null;
  const failed = setupFailedOnDisk(homeDir);
  if (failed) return failed === "failed" ? SETUP_FAILED_PROGRESS : null; // the app runs: only the health issue stays

  try {
    const bare = readFileSync(`${homeDir}/.podway-progress`, "utf8").trim();
    if (bare) return cleanStr(bare);
  } catch {
    // no current-marker file yet — fall through to the log tail
  }

  try {
    const log = readFileSync(`${homeDir}/.podway-setup.log`, "utf8");
    const lines = log.split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      const m = lines[i].match(/^podway-progress:\s*(.*)$/);
      if (m) return cleanStr(m[1].trim());
    }
  } catch {
    // no setup log yet
  }

  return null;
}

/**
 * A config file that a disk-full event left EMPTY breaks its program forever (GTM, 2026-09-25: the
 * Codex RC daemon's settings.json). Rewrite ONLY an empty file with `fallback`, keeping the empty one
 * as `<file>.empty-bak`. Missing or non-empty files are never touched. Returns whether it repaired.
 */
export function repairEmptyJsonFile(p: string, fallback: string, uid?: number, gid?: number): boolean {
  try {
    if (statSync(p).size !== 0) return false;
  } catch {
    return false;
  }
  renameSync(p, `${p}.empty-bak`);
  writeFileSync(p, fallback);
  if (uid != null && gid != null) chownSync(p, uid, gid);
  return true;
}

/** The Claude login's plan ("pro", "max", "team", "enterprise"), from `claudeAiOauth.subscriptionType`
 * only — the token is never read out. null when unknown or unreadable. */
export function credentialPlan(credsPath: string): string | null {
  try {
    const t = (JSON.parse(readFileSync(credsPath, "utf8")) as { claudeAiOauth?: { subscriptionType?: unknown } })
      .claudeAiOauth?.subscriptionType;
    return typeof t === "string" && t ? t.toLowerCase() : null;
  } catch {
    return null;
  }
}

/** A captured OAuth URL is only usable once the WHOLE thing has painted. The claude TUI hard-wraps
 * the sign-in URL across ~6 pane lines, so a health tick that samples MID-RENDER can grab a partial —
 * and the partial is CACHED STICKILY, so a truncated URL sticks forever. `redirect_uri` alone is not
 * enough: it appears EARLY (line 2), so a 5-of-6-line capture ending at `…code_challenge_method=S256`
 * still has it but is missing the trailing `&state=…`, which OAuth requires — Claude then rejects it
 * as "Missing state parameter" (velsa hit this on afisha, 2026-08-22). `state` is the LAST param, so
 * requiring BOTH redirect_uri AND state proves the URL painted end-to-end before we cache it. We keep
 * re-capturing each tick until then. Non-oauth `/login` URLs pass through unchanged. */
export const isCompleteAuthUrl = (u: string): boolean => {
  if (!/oauth/i.test(u)) return true;
  // Claude Code 2.1.330 prints a SHORT link (canary, 2026-11-23): `claude.ai/oauth/authorize?<token>`,
  // no params. Its encoder (`tZe` in the 2.1.330 binary) writes the scope set as a base64url bitmask
  // (2 chars for /login's scopes) followed by the 43-char code_challenge: 45 chars. Only a full-length
  // token is complete, so a link cut mid-paint is never cached. A new scope would make it 46 and the
  // CLI-drift canary goes red before the pin moves. Keep in sync: apps/web/lib/sign-in-link.ts,
  // scripts/incus/golden-path-probe.mjs.
  const short = /^https:\/\/claude\.ai\/oauth\/authorize\?([^=&]*)$/.exec(u);
  if (short) return /^[A-Za-z0-9_-]{45}$/.test(short[1]);
  if (!/[?&]redirect_uri=/.test(u) || !/[?&]state=/.test(u)) return false;
  // Claude's PKCE values are 32 random bytes in base64url: exactly 43 chars. A shorter one means the
  // rejoin lost a row (a 26-char state reached the owner, ogo.co.il dev 2026-11-22): never cache it.
  if (/claude\.(com|ai)\//.test(u)) {
    const param = (k: string) => new URL(u).searchParams.get(k) ?? "";
    return param("state").length === 43 && param("code_challenge").length === 43;
  }
  return true;
};
