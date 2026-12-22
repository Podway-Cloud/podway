import { existsSync } from "node:fs";
import { NO_AGENT_MARKER } from "@podway/shared/pane";
/**
 * Commands run in the pod's persistent tmux session.
 *
 * First boot without credentials runs the CLI login; once the pod-agent sees
 * the authenticated transition it RESPAWNS the window into the kickoff session
 * (login is a separate process that dies — nothing is typed into a live REPL).
 * Already-authenticated pods boot straight into the agent.
 *
 * The kickoff travels as a FILE and is passed via --append-system-prompt-file,
 * so the onboarding instructions drive the agent WITHOUT appearing in the
 * transcript. Claude launches PROMPT-FREE: enabling remote control and typing
 * the visible kickoff trigger are done by the pod-agent's GREETER (greeter.ts),
 * which waits for real readiness and verifies every submit — a backgrounded
 * boot-shell script proved unreliable at both. (A positional launch prompt also
 * suppresses remote control, verified on claude 2.1.209.) codex's kickoff stays a
 * positional argument (no hidden-prompt flag exists); its remote control is a
 * SEPARATE daemon (`codex remote-control start`) the pod-agent runs out-of-band
 * (server.ts ensureCodexDaemon), not a TUI slash-command, so it doesn't affect the
 * launch line here.
 *
 * The permission mode is passed explicitly (Claude Code v2 does not reliably
 * honor a settings.json defaultMode); it comes from the env's `permissions.mode`
 * so a trusted first-party env can go fully open while the default stays guarded.
 */

/** Claude's debug log; its RC heartbeats are read by rc-heartbeat.ts. */
export const CLAUDE_DEBUG_LOG = "/home/dev/.podway/claude-debug.log";

export const KICKOFF_PATH = "/home/dev/.podway-kickoff";
/** The one short user turn shown in the transcript to start the kickoff (typed
 * by the greeter once remote control is up). */
export const KICKOFF_TRIGGER = "Time to get started.";
/** The equivalent for a COLD RESTART of an already-greeted pod (image update,
 * crash, machine restart): claude relaunches into a resumed conversation, but it
 * won't speak until it gets a turn — so the pod looked "empty and the agent
 * didn't lead" (seen live 2026-07-17). This nudge makes the kickoff's resume
 * block fire: read PLAN.md, orient in one line, continue. */
export const RESUME_TRIGGER = "Resuming — where are we?";
export const DEFAULT_PERMISSION_MODE = "acceptEdits";

/** Sanitize a remote-control session title: strip quotes/newlines, collapse
 * whitespace, cap length. Empty → a stable fallback. (Typed via tmux send-keys
 * -l, so this is belt-and-suspenders rather than shell-quoting safety.) */
export function sanitizeSessionName(raw: string | undefined): string {
  const clean = (raw ?? "").replace(/['\r\n]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
  return clean || "podway pod";
}

/**
 * The agent's credential file on a REAL POD, as an absolute path.
 *
 * Do NOT "fix" this to os.homedir(). The pod-agent is PID 1 and runs as ROOT — it drops to `dev`
 * with `su - dev` for everything user-facing (init.sh) — so homedir() here resolves to /root and
 * every credential check on every pod would silently look in the wrong place.
 *
 * Because it is absolute, it is also WRONG anywhere that is not a pod. Inside the server, prefer
 * `credPathFor()`, which honours the configured `credential.path` and only falls back to this.
 */
export function credentialsPathForAgent(agent: string): string {
  return agent === "codex" ? "/home/dev/.codex/auth.json" : "/home/dev/.claude/.credentials.json";
}

/** Block until first-boot env setup finishes, so the agent never opens a
 * half-copied ~/work. init.sh writes ~/.podway-setup-running synchronously when a
 * background copy/clone/install starts, and ~/.podway-setup-done when it ends well or
 * ~/.podway-setup-failed when a step failed. We wait ONLY while neither end marker is there — no sentinel (bare
 * pod) or both-present (wake) means no wait. Bounded so a hung setup can't trap
 * the user. No apostrophes: the whole boot command is wrapped in bash -lc '...'. */
const WAIT_FOR_SETUP =
  `if [ -f ~/.podway-setup-running ] && [ ! -f ~/.podway-setup-done ] && [ ! -f ~/.podway-setup-failed ]; then ` +
  `echo "Setting up your workspace..."; ` +
  `n=0; while [ ! -f ~/.podway-setup-done ] && [ ! -f ~/.podway-setup-failed ] && [ $n -lt 600 ]; do n=$((n+1)); sleep 1; done; ` +
  `fi`;

/**
 * Launch claude with the APP's API key stripped from its own environment. An env
 * (like doc-qa) injects ANTHROPIC_API_KEY as the built app's runtime key — but
 * Claude Code sees it too and interrupts the login flow with "Detected a custom
 * API key … use this key?", which derails onboarding (podway agents authenticate
 * via /login on the user's subscription, not an app key). `env -u` hides it from
 * the claude process only; the app's `pnpm dev`, run via the agent's bash tool,
 * re-sources /etc/podway/secrets.env through BASH_ENV and still gets the key.
 */
// The image's claude (bundle link, else the image's npm install), PATH only as a last resort — the
// same trap as CODEX_BIN below: ~/.npm-global/bin is first on PATH, so an old `npm i -g` there wins.
// No single quotes: this runs inside `bash -lc '…'`. PODWAY_CLAUDE_BIN (unset on pods) lets a test
// start a fake claude: read when the command is built, since a tmux window does not inherit it.
export const claudeBin = (): string =>
  process.env.PODWAY_CLAUDE_BIN || "$(command -v /usr/local/bin/claude /usr/bin/claude claude | head -1)";
/** claudeBin() for a direct spawn (no shell). */
export function claudeBinPath(): string {
  return [process.env.PODWAY_CLAUDE_BIN, "/usr/local/bin/claude", "/usr/bin/claude"].find((p) => p && existsSync(p)) ?? "claude";
}
const CLAUDE = () => `env -u ANTHROPIC_API_KEY -u ANTHROPIC_AUTH_TOKEN ${claudeBin()}`;
// Codex, with the app's OPENAI_API_KEY stripped from its own env — otherwise codex
// offers usage-based billing on that key instead of the user's ChatGPT subscription
// (device login). The app's `pnpm dev` still re-sources the key via BASH_ENV. Same
// pattern + rationale as CLAUDE above.
// The image's codex (bundle link, else the image's npm install), and PATH only as a last resort:
// ~/.npm-global/bin comes first on PATH, so an old `npm i -g @openai/codex` there hid the image's
// codex (test:2 ran 0.149 with a retired default model, 2026-11-04). No single quotes: this runs
// inside `bash -lc '…'`.
const CODEX_BIN = "$(command -v /usr/local/bin/codex /usr/bin/codex codex | head -1)";
const CODEX = `env -u OPENAI_API_KEY -u OPENAI_BASE_URL ${CODEX_BIN}`;

/** How a pod authenticates its agent:
 *  - `subscription` (default): the user's `/login` session. ~monthly hard expiry; native Remote Control.
 *  - `api-key`: a BYO API key (shelved — see docs/plans/api-key-pod-mode.md).
 *  - `setup-token`: a ~1-year `claude setup-token` (`CLAUDE_CODE_OAUTH_TOKEN`). Inference-only — no native
 *    Remote Control (drive via T3 instead) — for unattended pods that don't need "Open in Claude".
 *    See docs/strategy/agent-auth-lifecycle.md. */
export type AgentAuth = "subscription" | "api-key" | "setup-token";

/** The trimmed `podName` from a pod-spec JSON blob, or null if absent/blank/unparseable. The
 * dashboard writes a rename here (patchPodSpec), so reading it fresh is how a rename reaches the
 * pod's device name without a restart. Pure so the parse is unit-pinned. */
export function podNameFromSpec(specJson: string): string | null {
  try {
    const spec = JSON.parse(specJson) as { podName?: unknown };
    const n = typeof spec.podName === "string" ? spec.podName.trim() : "";
    return n || null;
  } catch {
    return null;
  }
}

/** Normalize a pod-spec's `agentAuth` field to a known mode; unknown/absent → "subscription".
 * The ONE place the spec value is trusted — every non-subscription mode MUST be listed here or it
 * silently degrades to subscription, and a token/key pod then boots down the `claude /login` path
 * and never launches on its token (the test:2 setup-token regression, 2026-08-30). */
export function normalizeAgentAuth(value: unknown): AgentAuth {
  return value === "api-key" || value === "setup-token" ? value : "subscription";
}

// Reserved secret names that carry the BYO API key past the ToS env denylist (which
// forbids a user-declared ANTHROPIC_API_KEY/OPENAI_API_KEY). The control plane stores
// the key under these names and injects them like any secret; boot maps them onto the
// REAL key var for the agent PROCESS ONLY (so the general env never carries it, leaving
// app code and other agents unaffected — the inverse of the subscription strip above).
export const RESERVED_ANTHROPIC_KEY = "PODWAY_AGENT_ANTHROPIC_KEY";
export const RESERVED_OPENAI_KEY = "PODWAY_AGENT_OPENAI_KEY";
const CLAUDE_APIKEY = () => `env ANTHROPIC_API_KEY="$${RESERVED_ANTHROPIC_KEY}" ${claudeBin()}`;
const CODEX_APIKEY = `env OPENAI_API_KEY="$${RESERVED_OPENAI_KEY}" ${CODEX_BIN}`;
// setup-token mode: the ~1-year OAuth token carried past the env denylist under a reserved name and
// mapped onto CLAUDE_CODE_OAUTH_TOKEN for the agent PROCESS ONLY (same shape as the api-key mapping).
export const RESERVED_CLAUDE_OAUTH_TOKEN = "PODWAY_AGENT_CLAUDE_OAUTH_TOKEN";
const CLAUDE_SETUP_TOKEN = () => `env CLAUDE_CODE_OAUTH_TOKEN="$${RESERVED_CLAUDE_OAUTH_TOKEN}" ${claudeBin()}`;

/** Codex's approval + sandbox flags — now `--dangerously-bypass-approvals-and-sandbox`,
 * claude's bypassPermissions analog, so both agents behave the same on a pod.
 *
 * This was deliberately held at `on-request` until "AGENTS.md literacy is verified to
 * load in an authed session", because bypass without the confirm-before-outbound rule in
 * context would be genuinely ungated. VERIFIED 2026-08-09 on a real authed codex pod: asked
 * from memory only (no file reads, no commands), it recited the rule — "stop, state exactly
 * what will happen and where it will appear, then wait for the user's explicit 'yes' in
 * chat". Conclusive because that text exists ONLY in the 356-line ~/.codex/AGENTS.md we
 * assemble every boot, NOT in that pod's 9-line ~/work/AGENTS.md. (It misattributed the
 * path to ~/work — provenance confusion, not a loading failure.)
 *
 * Why bypass rather than `--ask-for-approval never --sandbox workspace-write`: `never`
 * removes the prompt but ALSO removes escalation, so legitimate work outside ~/work (the
 * agent's own ~/.podway state, installing a tool) would silently fail instead of asking.
 * And an in-pod sandbox buys little here — podway's security model is CONTAINMENT: the
 * disposable pod IS the blast radius (docs/strategy/security-model.md).
 *
 * The concrete failure this fixes: an unattended codex pod could not answer an agent
 * message. It woke, composed the reply, then sat forever on "Would you like to run
 * `podway msg reply …`? 1. Yes" with nobody at the keyboard to press 1 (watched live). */
function codexPermFlags(): string {
  // check_for_update_on_startup=false: codex otherwise opens with an interactive
  // "Update available! … Press enter to continue" gate and WAITS. On a pod nobody
  // is at the keyboard, so the agent never starts, remote control never comes up,
  // and the cockpit shows a pod that looks alive and does nothing (found live on
  // cheerful-donkey-6bc4, 2026-07-29 — its codex sat on that prompt after an
  // update). Verified on the pod: with the flag, codex boots straight into its
  // session. Updating the CLI is ours to do in the image, not the user's to
  // confirm in a window they never look at.
  return "-c check_for_update_on_startup=false --dangerously-bypass-approvals-and-sandbox";
}

function claudePermFlag(mode: string): string {
  return mode === "bypassPermissions" ? "--dangerously-skip-permissions" : `--permission-mode ${mode}`;
}

/** A one-shot, NON-interactive agent run that reads its prompt from stdin (scheduled agent jobs,
 * scheduler.ts). Same auth/env rules as the interactive launch (the app key is stripped in subscription
 * mode — with it set, `claude -p` fails "Invalid API key", verified 2026-10-14). Nothing is saved as a
 * session, so the main agent's `--continue` / `resume --last` never picks a job's transcript. */
export function headlessCommandForAgent(agent: string, mode = DEFAULT_PERMISSION_MODE, agentAuth: AgentAuth = "subscription"): string {
  if (agent === "codex") {
    return `${agentAuth === "api-key" ? CODEX_APIKEY : CODEX} exec ${codexPermFlags()} --skip-git-repo-check --ephemeral -`;
  }
  const bin = agentAuth === "api-key" ? CLAUDE_APIKEY() : agentAuth === "setup-token" ? CLAUDE_SETUP_TOKEN() : CLAUDE();
  return `${bin} -p ${claudePermFlag(mode)} --no-session-persistence`;
}

/** The agent CLI invocation for an authenticated session (kickoff if present). In
 * api-key mode the CLI runs ON the BYO key (set for this process only) instead of the
 * subscription login, and the app-key strip is deliberately NOT applied. */
function agentInvocation(cli: string, mode: string, agentAuth: AgentAuth = "subscription"): string {
  const apiKey = agentAuth === "api-key";
  const setupToken = agentAuth === "setup-token"; // claude-only: run on the 1-year OAuth token
  if (cli !== "claude") {
    // codex: launch with the safe approval/sandbox flags. No hidden-system-prompt flag
    // exists, so the kickoff travels as a positional (kept short by the env; the
    // substance + runtime rules belong in AGENTS.md, which codex reads).
    const codex = `${apiKey ? CODEX_APIKEY : CODEX} ${codexPermFlags()}`;
    // RESUME the prior conversation on a restart, exactly as claude does below.
    // Without this, every boot started a BRAND-NEW codex session and re-ran the
    // kickoff — so the pod came back with no memory of its work, and the user's
    // Codex app filled with identical sessions titled by the kickoff prompt (12 of
    // them on one pod, one per restart; owner report + verified in the pod's
    // state DB, 2026-07-29). `codex resume --last` continues the most recent
    // recorded session; it fails when there is none, so fall back to a fresh
    // start — which is also the genuine first boot, where the kickoff belongs.
    // Decide BEFORE launching, the way claude's --continue guard does. Branching on
    // the resume command's EXIT CODE was guesswork: a resume that failed for any
    // reason fell through and started a FRESH session with the kickoff — which is
    // how a pod accumulated 14 identical sessions titled by the kickoff prompt.
    // Sessions live on the volume, so "has one" is a file test.
    const hasSession = `[ -n "$(ls -A ~/.codex/sessions 2>/dev/null)" ]`;
    return (
      `${WAIT_FOR_SETUP}; if ${hasSession}; then ${codex} resume --last; ` +
      `elif [ -s ${KICKOFF_PATH} ]; then ${codex} "$(cat ${KICKOFF_PATH})"; else ${codex}; fi`
    );
  }
  // claude: prompt-free launch; the pod-agent greeter types /remote-control and
  // the kickoff trigger once the session is verifiably ready.
  //
  // RESUME the prior conversation on a cold restart (image update, crash, machine
  // restart) so the pod comes back with its history instead of an empty session
  // (seen live 2026-07-17: "session started empty"). Claude stores per-directory
  // transcripts under ~/.claude/projects/<cwd-with-slashes-as-dashes>/*.jsonl —
  // derive that from pwd rather than hardcoding, and only pass --continue when one
  // exists (it errors with no prior conversation, which would break boot).
  // Suspend/resume doesn't come through here: that thaws the SAME process.
  const resume =
    `D="$HOME/.claude/projects/$(pwd | sed "s|/|-|g")"; ` +
    `if ls "$D"/*.jsonl >/dev/null 2>&1; then C=--continue; else C=; fi; `;
  // Claude Code v2.1.x shows a first-run THEME picker ("Choose the text style…") that BLOCKS launch
  // until dismissed — an authed boot sat at it and a `/login` never reached the sign-in URL (velsa,
  // 2026-08-25, on the image that bumped claude to v2.1.215). Seed `theme` in ~/.claude/settings.json
  // so the picker is skipped. Idempotent + non-destructive: only set when absent (respects a user's
  // own choice), merged into any existing settings.
  // Written with escaped DOUBLE quotes (no single quotes): the whole boot command is embedded in
  // `bash -lc '…'`, so any single quote would terminate it (a bare `node -e '…'` breaks the launch).
  const seedTheme =
    `node -e "const fs=require(\\"fs\\"),d=process.env.HOME+\\"/.claude\\",p=d+\\"/settings.json\\";` +
    `fs.mkdirSync(d,{recursive:true});let s={};try{s=JSON.parse(fs.readFileSync(p,\\"utf8\\"))}catch(e){}` +
    `if(!s.theme){s.theme=\\"dark\\";fs.writeFileSync(p,JSON.stringify(s,null,2))}" 2>/dev/null || true; `;
  // bypassPermissions via `--permission-mode bypassPermissions` shows an INTERACTIVE
  // "Bypass Permissions mode" accept gate on every launch — and seeding
  // `bypassPermissionsModeAccepted` in ~/.claude.json does NOT suppress it (verified
  // live on wasteful-lamprey-d109, 2026-07-25: key was true, gate still appeared).
  // The greeter then refuses to type into the gate and respawns → the pod sits stuck
  // at the gate. `--dangerously-skip-permissions` is claude's NON-INTERACTIVE bypass:
  // it enters the same mode with NO gate (verified — straight to the prompt in an
  // already-trusted ~/work). Any other mode keeps the normal --permission-mode flag.
  const permFlag = claudePermFlag(mode);
  // A stale/foreign/corrupt transcript makes `--continue` exit FAST with "No conversation found
  // to continue" — which, retried as-is, crash-loops the pod to a dead shell (seen live 2026-08-20
  // when a second agent harness wrote the same ~/work transcript). So run claude through `__cl`:
  // try `--continue`, and if it dies within 8s non-zero, drop it and start a FRESH session ONCE.
  // A genuinely resumable transcript continues normally; a bad one never bricks boot.
  const claudeCmd = apiKey ? CLAUDE_APIKEY() : setupToken ? CLAUDE_SETUP_TOKEN() : CLAUDE();
  // Debug log = the Remote Control heartbeat, the only signal a silently dropped link leaves
  // (rc-heartbeat.ts, anthropics/claude-code#34255).
  const debugFlag = `--debug-file ${CLAUDE_DEBUG_LOG}`;
  const runClaude =
    `__cl() { __t=$(date +%s); ${claudeCmd} $C ${permFlag} ${debugFlag} "$@"; __rc=$?; ` +
    `if [ -n "$C" ] && [ "$__rc" -ne 0 ] && [ $(( $(date +%s) - __t )) -lt 8 ]; then ` +
    `echo "podway: --continue could not resume; starting a fresh session"; ` +
    `${claudeCmd} ${permFlag} ${debugFlag} "$@"; fi; }; `;
  return (
    `${WAIT_FOR_SETUP}; ${seedTheme}${resume}${runClaude}` +
    `if [ -s ${KICKOFF_PATH} ]; then __cl --append-system-prompt-file ${KICKOFF_PATH}; else __cl; fi`
  );
}

/**
 * Sentinel printed to the pane when the agent process is gone. The greeter watches for
 * it so it never types a slash-command into what is actually a bash prompt.
 *
 * Why this exists (outage 2026-07-24, pod prime-cat-8ba8): the launcher ended in a bare
 * `exec bash`. Claude hit the "Bypass Permissions mode" accept screen — whose DEFAULT
 * option is "No, exit" — exited, and bash took the pane. The pane still read "Connected",
 * so the greeter kept typing: `/remote-control ...` and the kickoff both ran as shell
 * commands (`bash: /remote-control: No such file or directory`). One missing config key
 * became a wall of errors purely because a dead agent was indistinguishable from a live one.
 */
export const AGENT_EXITED_MARKER = "PODWAY-AGENT-EXITED";
const AGENT_EXIT_LOG = "/home/dev/.podway-agent-exits.log";

/**
 * Wrap an agent invocation so it is self-recovering and never fails silently:
 *  - a FAST exit (<60s) is a startup failure — a gate we could not answer, a crash — so
 *    retry once; that alone recovers the class of failure above.
 *  - a LONG session that ends is the user quitting: don't fight them, drop to a shell.
 *  - either way print the sentinel and append to a log, so the pane state is machine
 *    readable and the failure is diagnosable after the fact.
 * Single-quote free: the result is embedded inside `bash -lc '...'`.
 */
function superviseAgent(inner: string): string {
  return (
    `for __a in 1 2; do ` +
    `__s=$(date +%s); ${inner}; __rc=$?; __d=$(( $(date +%s) - __s )); ` +
    `echo "${AGENT_EXITED_MARKER} rc=$__rc after=${"$"}__d""s attempt=$__a $(date -Is)" >> ${AGENT_EXIT_LOG} 2>/dev/null; ` +
    `if [ "$__d" -ge 60 ] || [ "$__a" = 2 ]; then break; fi; ` +
    `echo "podway: agent exited after ${"$"}__d""s (rc=$__rc) - restarting once"; sleep 1; ` +
    `done; ` +
    `echo "${AGENT_EXITED_MARKER} - the agent is NOT running. This is a plain shell; ` +
    `commands typed here will not reach the agent. Run: podway-agent-restart"; ` +
    `exec bash`
  );
}

/** Command for a session known to be authenticated (used by the respawn). */
export function kickoffCommandForAgent(
  agent: string,
  mode = DEFAULT_PERMISSION_MODE,
  agentAuth: AgentAuth = "subscription",
): string {
  const cli = agent === "codex" ? "codex" : "claude";
  return `bash -lc 'cd ~/work 2>/dev/null || cd ~; ${superviseAgent(agentInvocation(cli, mode, agentAuth))}'`;
}

/** First-created-session command: login when unauthenticated, agent otherwise. In
 * api-key mode there is no login — the agent runs on the BYO key, so it always
 * launches (the key arrives as the reserved secret; a missing key surfaces as the
 * agent's own auth error, which is the honest signal). */
/** The login command for an agent — the SAME one boot and /agent/relogin run, with app keys stripped
 * so an app's key can never hijack the login (agent-auth-state D5). */
export function loginCommandFor(agent: string, codexLogin: CodexLogin = "browser", codex = CODEX): string {
  if (agent !== "codex") return `${CLAUDE()} /login`;
  // Browser (default, owner 2026-11-10): `codex login` waits on 127.0.0.1:1455 and prints the ChatGPT link;
  // the owner pastes back the address of the page that did not load, and /agent/input replays it to that
  // listener (codex-callback.ts). BROWSER=true: no browser on the pod, the link is only printed. The login
  // never times out by itself, so it ends after 15 min (the link's life). Device code is the fallback.
  // --foreground: `timeout` otherwise moves the login to its own process group, which outlives its window and
  // keeps port 1455.
  const login = codexLogin === "device" ? `${codex} login --device-auth` : `BROWSER=true timeout --foreground 900 ${codex} login`;
  return codexLoginInScratch(login);
}

/**
 * Run a Codex login in a SCRATCH CODEX_HOME, never the live one. `codex login` deletes
 * $CODEX_HOME/auth.json the moment it starts, so "Sign in again" on a working Codex signed it out even
 * when the owner gave up (test:2, 2026-11-10). The new auth.json replaces the live one only after the login
 * exited 0 and wrote a file that parses (tmp + mv, 0600, the old one kept as auth.json.bak); a cancelled,
 * timed-out or failed login just removes the scratch dir. The live file changing IS how the pod-agent sees
 * the login land (credentialState hash), so that path is unchanged. No single quotes: it runs inside
 * `bash -lc '…'`.
 */
export function codexLoginInScratch(login: string): string {
  return (
    // A login KILLED outright (pod-agent restart, window killed) never reaches the rm below: prune those.
    `find "$HOME/.podway/codex-login" -mindepth 1 -maxdepth 1 -mmin +60 -exec rm -rf {} + 2>/dev/null; ` +
    `D="$HOME/.podway/codex-login/$(date +%s%N)"; mkdir -p "$D" && chmod 700 "$HOME/.podway/codex-login" "$D"; ` +
    `cp -p "$HOME/.codex/config.toml" "$D/" 2>/dev/null; ` +
    `if CODEX_HOME="$D" ${login} && [ -s "$D/auth.json" ] && jq -e . "$D/auth.json" >/dev/null 2>&1; then ` +
    `mkdir -p "$HOME/.codex" && { [ ! -f "$HOME/.codex/auth.json" ] || cp -p "$HOME/.codex/auth.json" "$HOME/.codex/auth.json.bak"; } && ` +
    `install -m 600 "$D/auth.json" "$HOME/.codex/auth.json.tmp" && mv -f "$HOME/.codex/auth.json.tmp" "$HOME/.codex/auth.json"; ` +
    `fi; rm -rf "$D"`
  );
}

/** The Codex STANDALONE build the RC daemon needs (the npm codex can't daemonize). The daemon insists on
 * THIS path — run from the bundle's copy it fails "daemon executable not found at ~/.codex/…" (test:2,
 * 2026-11-24). init.sh copies the bundle's copy here at boot, but only when the spec lists codex AT BOOT:
 * Codex added to a live pod had none until the next restart, and its daemon never started (podway ops). */
export const CODEX_STANDALONE = "/home/dev/.codex/packages/standalone/current/codex";
export const CODEX_STANDALONE_BUNDLE_DIR = "/opt/podway/codex-standalone/packages/standalone";

/** Missing from the volume, but the bundle can supply it. */
export function codexStandaloneSeedable(exists: (p: string) => boolean = existsSync): boolean {
  return !exists(CODEX_STANDALONE) && exists(`${CODEX_STANDALONE_BUNDLE_DIR}/current/codex`);
}

/** init.sh's codex-standalone-seed, for a running pod: copy the CONTENTS (a `cp -a SRC DST` onto an existing
 * DST nests it as DST/standalone), make `current` relative, hand it to the pod user. */
export function codexStandaloneSeedCommand(
  src = CODEX_STANDALONE_BUNDLE_DIR,
  dst = "/home/dev/.codex/packages/standalone",
  owner = "1000:1000",
): string {
  return (
    `set -e; rm -rf "${dst}/standalone"; mkdir -p "${dst}"; cp -a "${src}/." "${dst}/"; ` +
    `rel=$(ls -1 "${dst}/releases" | head -1); [ -n "$rel" ] && ln -sfn "releases/$rel" "${dst}/current"; ` +
    `chown -R ${owner} "$(dirname "${dst}")" || true; test -x "${dst}/current/codex"`
  );
}

/** How Codex signs in: the "Paste the link" browser flow, or the ChatGPT device code. */
export type CodexLogin = "browser" | "device";

export function bootCommandForAgent(
  agent: string,
  mode = DEFAULT_PERMISSION_MODE,
  agentAuth: AgentAuth = "subscription",
  codexLogin: CodexLogin = "browser",
): string {
  const cli = agent === "codex" ? "codex" : "claude";
  if (agentAuth === "api-key") {
    return `bash -lc 'cd ~/work 2>/dev/null || cd ~; ${superviseAgent(agentInvocation(cli, mode, "api-key"))}'`;
  }
  // setup-token is Claude-only: the ~1-year OAuth token IS the auth (no /login), so claude always
  // launches on it. Codex on a setup-token pod keeps its own device-auth login (below).
  if (agentAuth === "setup-token" && cli === "claude") {
    return `bash -lc 'cd ~/work 2>/dev/null || cd ~; ${superviseAgent(agentInvocation(cli, mode, "setup-token"))}'`;
  }
  // Strip the app's API key from /login too, so it isn't hijacked by the "use this
  // API key?" prompt (see CLAUDE/CODEX above). Codex: the browser login's localhost:1455 callback is
  // completed by the owner pasting the failed page's address (loginCommandFor); a headless pod used to
  // need `--device-auth`, which stays as the fallback.
  const login = loginCommandFor(cli === "claude" ? "claude-code" : "codex", codexLogin);
  const creds = credentialsPathForAgent(agent);
// Codex's login is its own process that EXITS when done: start Codex right after it signed in, or the
  // window fell to PODWAY-AGENT-EXITED with nothing to relaunch it (an added Codex — the login→respawn
  // hook is primary-only; podway ops, 2026-11-24). `claude /login` IS the claude session, so no chain.
  const afterLogin = cli === "codex" ? `; [ -f ${creds} ] && ${agentInvocation(cli, mode)}` : "";
  return (
    `bash -lc 'cd ~/work 2>/dev/null || cd ~; ` +
    `${superviseAgent(`if [ -f ${creds} ]; then ${agentInvocation(cli, mode)}; else ${login}${afterLogin}; fi`)}'`
  );
}

/**
 * Does an agent process belong on this pod now? Signed in, or once signed in: an EXPIRED login keeps its
 * file, so it counts and the owner still sees the reconnect state. An API key, or Claude on a setup-token,
 * is the login itself (no file).
 */
export function agentConnected(agent: string, agentAuth: AgentAuth, credsPath = credentialsPathForAgent(agent)): boolean {
  return agentAuth === "api-key" || (agentAuth === "setup-token" && agent !== "codex") || existsSync(credsPath);
}

/** The window of an agent nobody connected: a plain shell with one line. `exit` opens a new shell, because the
 * window (and with it the whole tmux session) must not close. */
export function notConnectedCommand(agent: string): string {
  const name = agent === "codex" ? "Codex" : "Claude";
  return (
    `bash -lc ': ${NO_AGENT_MARKER}; cd ~/work 2>/dev/null || cd ~; trap : INT; while :; do ` +
    `echo "${name} is not connected. To connect it, open this pod in your Podway dashboard. This is a normal shell."; ` +
    `bash; sleep 1; done'`
  );
}

/** Agents start only when the owner connects them (owner, 2026-12-22: a signed-out Claude costs ~80 MB of
 * host memory per pod). Off, i.e. the login starts at boot as before: PODWAY_AGENTS_ON_CONNECT=0 for the
 * pod-agent, or `"agentsOnConnect": false` in the pod-spec (the control plane writes it when ITS
 * PODWAY_AGENTS_ON_CONNECT is 0). Neither needs a new image. */
export function agentsOnConnect(spec: Record<string, unknown>, env: Record<string, string | undefined> = process.env): boolean {
  return env.PODWAY_AGENTS_ON_CONNECT !== "0" && spec.agentsOnConnect !== false;
}

/** What an agent's window runs: the agent (or its login) — or, on a pod that starts agents on Connect, the
 * plain shell until someone asks for the login (`login`). */
export function windowCommandForAgent(
  agent: string,
  mode: string,
  agentAuth: AgentAuth,
  o: { onConnect: boolean; login?: boolean; codexLogin?: CodexLogin; credsPath?: string },
): string {
  if (o.onConnect && !o.login && !agentConnected(agent, agentAuth, o.credsPath)) return notConnectedCommand(agent);
  return bootCommandForAgent(agent, mode, agentAuth, o.codexLogin);
}
