import { jobAlertHeldMs, jobHeld, jobsOverdueMs, runningJobHolds } from "./scheduler.js";
import { activeUpdateHolds } from "./update-holds.js";
import http from "node:http";
import { existsSync, copyFileSync, chmodSync, chownSync, appendFileSync, statSync, readFileSync, writeFileSync, rmSync, readdirSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { dirname as pathDirname } from "node:path";
import { execFile, execFileSync } from "node:child_process";
import { OomWatcher } from "./oom-watcher.js";
import { readAccessToken, syncRcTitles } from "./rc-title-sync.js";
import { parseOomKillCount } from "./oom-cgroup.js";
import { TunnelMux } from "./relay-tunnel.js";
import { RelayProxy } from "./relay-proxy.js";
import { hostname } from "node:os";
import { WebSocketServer, WebSocket } from "ws";
import { handleControlMessage, takeOutcomes, type ControlDeps } from "./control-link.js";
import { classifyAgentAuth, parseCodexCallback, parseClientMessage, RELAY_LIMITS, type AgentAuthState, type AgentMessage, type WindowInfo } from "@podway/shared";
import { createLogger, type Logger } from "@podway/shared/log";
import { PtySession, type PtySessionOptions } from "./session.js";
import {
  extractLinks,
  idleStatus,
  paneCharCount,
  capturePane,
  paneHash,
  credentialState,
  credentialPlan,
  reconnectLanded,
  sessionStateFromDisk,
  liveBridgeSessions,
  codexActivityFromDisk,
  lastAgentActivityMs,
  firstOwnerTurnReader,
  setupFailedOnDisk,
  setupProgressFromDisk,
  listWindows,
  selectWindow,
  newWindow,
  scrollPane,
  spawnAgentWindow,
  newestClaudeTranscript,
  repairEmptyJsonFile,
  isCompleteAuthUrl,
} from "./signals.js";
import { runGreeter, driveLoginMenu, startResumeWatch, type GreeterOptions } from "./greeter.js";
import {
  classifyGate,
  rcDisabledByOrg,
  authFailureInPane,
  agentGone,
  paneAcceptsInput,
  looksLikeAgentTui,
  atContextLimit,
  type GateKind,
} from "@podway/shared/pane";
import { recoverContextOverflow, type RecoveryState } from "./context-recovery.js";
import { freshUnstick, readScreen, reportedWaitingFor, stepUnstick, STALL_MS, type UnstickState } from "./agent-unstick.js";
import type { RcState } from "@podway/shared/protocol";
import { classifyRcState, isOrphanedRcYield, shouldAttemptRcRestore } from "./rc-state.js";
import { LOGIN_TTL_MS, parseLoginPane, nextLoginAttempt, type LoginAttempt } from "./login-capture.js";
import { forwardCodexCallback } from "./codex-callback.js";
import { RemoteSignin, bridgeWsToTcp, systemRemoteSigninDeps } from "./remote-signin.js";
import { healOwnership, mkdirOwned } from "./owned-fs.js";
import { buildReport, ReportLimiter, REPORTS_OUTBOX, secretValuesFrom, type ReportInput } from "./bug-report.js";
import { bridgeDeadSinceMs, rcBridgeDead } from "./rc-heartbeat.js";
import { type CodexLogin, agentConnected, KICKOFF_PATH, KICKOFF_TRIGGER, RESUME_TRIGGER, credentialsPathForAgent, CODEX_STANDALONE, codexStandaloneSeedable, codexStandaloneSeedCommand, sanitizeSessionName, podNameFromSpec, loginCommandFor, RESERVED_ANTHROPIC_KEY, RESERVED_CLAUDE_OAUTH_TOKEN } from "./boot.js";
import { shouldRepair, pruneHistory, isCapped, recoveryDue, oauthRetryAllowed, type RepairAttempt } from "./repair-policy.js";
import {
  collectDescendants,
  devServerProcess,
  declaredStartupProcesses,
  leadingCdPath,
  isSupervisionPaused,
  nextCacheDir,
  parseListeningPids,
  isPodUserPid,
  pausePath,
  pidfileState,
  respawnStartupProcess,
  shouldCleanNextCache,
  finishedCleanly,
  tailLines,
  restartForSecrets,
  SUPERVISE_PAUSE_DIR,
  FailingEpisodes,
  reportsStartupFailure,
  type StartupProcess,
} from "./startup-supervisor.js";
import { computeIssues } from "./health-checks.js";
import { postSwitchStep, startedOnNewRelease, type PostSwitch } from "./post-switch.js";
import { scrub } from "./bug-report.js";
import { MetricsSampler, realSamplerDeps } from "./metrics.js";
import { PreviewShotter } from "./preview-shot.js";
import { setGithubToken, githubStatus, clearGithubToken, listRepos, cloneRepo, onRepoCloned, ghDeviceStart, ghDevicePoll } from "./gh-auth.js";
import { readRequests, addRequest, removeRequest, setKeysIn, openRequests } from "./secret-requests.js";

/** The remote-control hand-off URL Claude Code prints when `/remote-control` is active. */
const SESSION_URL_RE = /https:\/\/claude\.ai\/code\/session_[A-Za-z0-9]+/;
/** Claude's OAuth sign-in URL (same shape the gateway matches on the links frame). */
const AUTH_URL_RE = /https:\/\/(claude\.(com|ai)|[a-z.]*anthropic\.com)\/[^\s]*(oauth|login)/i;
/** The ChatGPT sign-in link `codex login` prints (browser flow) — complete only with its PKCE challenge + state. */
const CODEX_AUTHORIZE_RE = /^https:\/\/auth\.openai\.com\/oauth\/authorize\?(?=.*code_challenge=)(?=.*state=)/;

/** Strip ANSI so a device code isn't split by colour escapes. */
const stripAnsiText = (s: string): string => s.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "");

/** Walk the container's cgroup-v2 tree and read every `memory.events` `oom_kill` count,
 * keyed by cgroup path. This is the OOM signal readable INSIDE an Incus container (dmesg
 * is not). Records even a 0 so a later increment on that cgroup is detectable. Cheap:
 * a pod's tree is a handful of small files. */
function readCgroupOomCounts(root = "/sys/fs/cgroup"): Record<string, number> {
  const out: Record<string, number> = {};
  const walk = (dir: string, rel: string): void => {
    try {
      out[rel || "/"] = parseOomKillCount(readFileSync(`${dir}/memory.events`, "utf8"));
    } catch {
      /* no memory.events at this level (e.g. the cgroup-ns root) — skip */
    }
    try {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory()) walk(`${dir}/${e.name}`, `${rel}/${e.name}`);
      }
    } catch {
      /* unreadable dir — skip */
    }
  };
  walk(root, "");
  return out;
}

/** The Codex RC daemon refuses to start on an empty one (GTM disk-full, 2026-09-25). */
const CODEX_DAEMON_SETTINGS = "/home/dev/.codex/app-server-daemon/settings.json";
/** Owner turned Codex remote control OFF (cockpit toggle). Lives on the home
 * volume so the choice survives restarts/updates — ensureCodexDaemon honors it
 * on every boot/wake instead of silently re-enabling. */
const CODEX_RC_OFF = "/home/dev/.podway/codex-rc-off";
/** Podway has YIELDED Claude's remote-control to an external harness (T3 Code):
 * stop re-running the `/remote-control` greeter on boot/resume so Podway and the
 * harness don't fight for the tmux session. Symmetric to CODEX_RC_OFF; on the
 * home volume so the yield survives restart/resume. Credentials are NOT touched —
 * the agent stays signed in and the harness drives it with the same on-disk login.
 * Cleared when control is handed back. */
const CLAUDE_RC_OFF = "/home/dev/.podway/claude-rc-off";
const PODWAY_STARTUP_JSON = "/home/dev/.podway/startup.json";
// The agent's open secret requests. On the PERSISTENT home volume: under /etc/podway an update-recreate
// wiped them, so an ask made before an update silently vanished from the Secrets tab (2026-11-23).
const SECRET_REQUESTS_PATH = process.env.PODWAY_SECRET_REQUESTS ?? "/home/dev/.podway/secret-requests.json";
/** The two CLIs a pod can host. A tmux window NAMED after one hosts that agent
 * (spawnAgentWindow names added-agent windows this way — the pod-side registry). */
const AGENT_IDS = ["claude-code", "codex"] as const;

/** Owner-facing label for a stuck gate the watchdog surfaces (3b). */
function gateLabel(gate: GateKind): string {
  switch (gate) {
    case "login-menu": return "the sign-in menu";
    case "api-key": return "the API-key prompt";
    case "bypass": return "the permissions prompt";
    case "trust": return "the folder-trust prompt";
    case "proceed": return "a confirmation only you can answer";
    case "login-continue": return "the post-login continue prompt";
    case "oauth-retry": return "a rejected sign-in code — reconnect to try again";
    case "rc-menu": return "the Remote Control menu";
  }
}

/** Rolling, timestamped record of the terminal (on-change pane snapshots), so the
 * Claude CLI's transient states (a /login prompt, a billing-mode flip) are
 * inspectable post-mortem instead of gone by the time anyone SSHes in. Bounded;
 * owner-scoped on the pod's volume. */
const TERMINAL_LOG = "/home/dev/.podway-terminal.log";
const TERMINAL_LOG_CAP = 1_000_000; // ~1MB; truncated to the last half when exceeded
/** How long the one-time "conversation was reset" notice stays up after a fresh-session reset before it
 * self-retires (the agent having stayed healthy). Long enough to be seen on a normal check, short enough
 * that it can't nag for days on a 24/7 pod that never overflows again (velsa, 2026-09-13). */
const CONTEXT_RESET_NOTICE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours


/** Agents start on Connect: a login the owner opened and left ends this long after its newest link appeared.
 * Exactly the link's own life (LOGIN_TTL_MS; the pod stops serving it then), so stopping never takes away a
 * link that still works, and waiting longer would only keep a dead one in memory. */
export const SIGNIN_IDLE_MS = LOGIN_TTL_MS;
/** Never stop a login this soon after a code or a key reached it. */
export const SIGNIN_INPUT_GRACE_MS = 2 * 60_000;
/** A second "start the login" this soon, before the first showed its link, joins it instead of restarting it. */
const SIGNIN_JOIN_MS = 20_000;
/** An older web app never says hello and waits for a link: start the login for it after this. */
const HELLO_WAIT_MS = 3_000;

export interface AgentServerOptions extends PtySessionOptions {
  /** The current release's VERSION file (podway-bundle-apply). Read ONCE at start: tests override it. */
  bundleVersionPath?: string;
  /** Where the last release this pod-agent started on is recorded (the after-update check). */
  releaseMarkerPath?: string;
  /** Bind host — pod-internal by default (control plane is the security boundary). */
  host?: string;
  port?: number;
  idleThresholdMs?: number;
  /** How often to push status + refresh links (ms). */
  tickMs?: number;
  /** Login→kickoff separation: when the pod boots unauthenticated and this is
   * set, the window is respawned into `command` once `credsPath` appears —
   * the login process dies and an agent-led kickoff session starts fresh. */
  authedRespawn?: { credsPath: string; command: string };
  /** The pod's agent + its credentials file, so status reports login state
   * (clients — and later the launch wizard — read it; nothing is captured). */
  credential?: { agent: string; path: string };
  /** The pod's user-facing display name — what the Codex app should show for this
   * pod's remote-control device. Codex exposes NO --name flag (verified on 0.145.0:
   * `remote-control start` takes only -c overrides), so the pod reports it at pairing
   * time. Absent → the machine hostname, which is the pod slug. Claude already uses
   * the same name for its RC session title, so both apps now agree with the dashboard. */
  displayName?: string;
  /** Every agent the pod's SPEC declares (primary first). The watchdog compares
   * against this — deriving the list from running windows would make a missing
   * agent invisible to the check meant to notice it (caught in live testing,
   * 2026-07-29: killing an agent's window produced no repair at all). */
  declaredAgents?: string[];
  /** How the session watchdog ends the process when a dead tmux session can only be recovered by a
   * full re-boot: prod exits (default) so the service manager restarts the agent. Injectable because
   * the e2e runs this server IN-PROCESS inside the Playwright runner — a real process.exit there kills
   * the whole test run (this was the ~50% sharded-e2e flake, root-caused 2026-09-08). */
  exitForRestart?: () => void;
  /** Builds the boot command for an agent being ADDED to a live pod (slice 3).
   * main.ts owns the pod-spec (permission mode etc.), so it supplies this rather
   * than the server guessing. Absent → /agent/add is unavailable. */
  agentCommandFor?: (agent: string, codexLogin?: CodexLogin, login?: boolean) => string;
  /** Does this pod start an agent only when the owner connects it (boot.ts agentsOnConnect)? Then
   * agentCommandFor gives a plain shell for a signed-out agent, unless `login` asks for its login.
   * Absent = no: the login starts at boot. */
  onConnect?: () => boolean;
  /** Greeter (claude only): once an AUTHED session is up, enable remote control
   * + seed the kickoff trigger, with verification (see greeter.ts). Runs at
   * boot when already authed, or right after the login→kickoff respawn. */
  greeter?: Pick<GreeterOptions, "rcTitle" | "agentAuth" | "kickoffTrigger" | "resumeTrigger" | "greetedMarkerPath">;
  /** The pod's agent login mode, read live from the pod-spec. The greeter carries it too, but a pod
   * whose MAIN agent is Codex has no greeter — without this an ADDED Claude on a setup-token read as
   * RC-capable and sat at rcState "unknown" forever (test:2, 2026-11-04). */
  agentAuth?: () => GreeterOptions["agentAuth"];
  /** The app port the preview proxies to (Stats app-health probe). Default 3000. */
  appPort?: number | null;
}

/**
 * The in-pod terminal server: one persistent PTY/tmux session mirrored to N
 * WebSocket clients, plus sidecar status/link/health signals. No end-user auth —
 * it binds internally and trusts the control-plane connection.
 */
/** Read a request body with a hard size cap. An unauthenticated agent that binds on
 * the private network must not be OOM-able by a peer streaming an endless body. */
function readBounded(req: import("node:http").IncomingMessage, maxBytes = 2_000_000): Promise<string> {
  return new Promise((resolve, reject) => {
    let b = "";
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > maxBytes) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      b += c;
    });
    req.on("end", () => resolve(b));
    req.on("error", reject);
  });
}

export class AgentServer {
  private readonly http: http.Server;
  private readonly wss: WebSocketServer;
  private readonly session: PtySession;
  private readonly clients = new Set<WebSocket>();
  /** Relay fetches this pod is waiting on, by request id. */
  private readonly relayWaiters = new Map<
    string,
    (r: { status: number; body: string; error?: string }) => void
  >();
  /** Pairing-command requests this pod is waiting on, by request id. */
  private readonly pairWaiters = new Map<string, (r: { command: string; expiresAt: number }) => void>();
  /** Send on the CURRENT control socket, or null if the gateway is not connected. */
  private controlSend: ((msg: unknown) => void) | null = null;
  /** The egress tunnel: each SOCKS CONNECT on the local relay proxy becomes a stream
   * over the control link to the owner's relay. Long-lived (the control link comes and
   * goes); a link drop resets it, ending every app connection rather than stranding it. */
  private readonly tunnelMux = new TunnelMux((msg) => this.controlSend?.(msg));
  private relayProxy: RelayProxy | null = null;
  private relaySeq = 0;

  /**
   * Ask the owner's relay (via the gateway) to fetch a URL. Resolves with the result
   * or rejects — never hangs: a relay that dies mid-fetch would otherwise leak a waiter
   * and block the agent's /fetch forever.
   */
  // 30s, not 90s: a real residential page load is a few seconds; a browser that hasn't
  // answered in 30s is hung (e.g. a site stalling a headless fetch), and the relay rung
  // is now always retried (fetch-ladder never memory-skips it), so a fast-fail is cheap.
  submitRelayFetch(url: string, timeoutMs = 30_000): Promise<{ status: number; body: string; finalUrl?: string; error?: string }> {
    return new Promise((resolve, reject) => {
      const send = this.controlSend;
      if (!send) return reject(new Error("no relay connected"));
      const id = `pr-${++this.relaySeq}-${Date.now()}`;
      const timer = setTimeout(() => {
        this.relayWaiters.delete(id);
        reject(new Error("relay timed out"));
      }, timeoutMs);
      this.relayWaiters.set(id, (r) => {
        clearTimeout(timer);
        this.relayWaiters.delete(id);
        if (r.error) reject(new Error(r.error));
        else resolve(r);
      });
      send({ type: "relay-fetch", id, url });
    });
  }

  /**
   * Ask the gateway to mint a pairing command the owner can run to bring up a relay.
   * Used when a fetch is refused everywhere and no relay is connected — the pod hands
   * the owner a ready-to-run line instead of a dead end. Never hangs.
   */
  submitRelayPairRequest(timeoutMs = 15_000): Promise<{ command: string; expiresAt: number }> {
    return new Promise((resolve, reject) => {
      const send = this.controlSend;
      if (!send) return reject(new Error("gateway not connected"));
      const id = `pair-${++this.relaySeq}-${Date.now()}`;
      const timer = setTimeout(() => {
        this.pairWaiters.delete(id);
        reject(new Error("pairing request timed out"));
      }, timeoutMs);
      this.pairWaiters.set(id, (r) => {
        clearTimeout(timer);
        this.pairWaiters.delete(id);
        resolve(r);
      });
      send({ type: "relay-pair-request", id });
    });
  }

  /** Whether the owner's relay is connected right now, per the last relay-state frame
   * the gateway pushed. Absent/unreadable/false all mean "no relay". */
  private relayConnected(): boolean {
    try {
      const statePath = process.env.PODWAY_RELAY_STATE ?? "/etc/podway/relay-state.json";
      const s = JSON.parse(readFileSync(statePath, "utf8")) as { connected?: boolean };
      return Boolean(s.connected);
    } catch {
      return false;
    }
  }

  /**
   * If a fetch was refused by the network (not merely empty) and no relay is up, ask
   * the gateway for a pairing command the owner can run. Returns undefined when a relay
   * would not help, one is already connected, or the gateway is unreachable — in all
   * of which the plain result already carries the right advice.
   */
  private async maybeRelaySetup(
    out: { ok: boolean; reports: { outcome: string }[] },
  ): Promise<{ command: string; expiresAt: number } | undefined> {
    if (out.ok || !this.controlSend || this.relayConnected()) return undefined;
    // A relay changes network origin and identity — it helps a block/challenge/login,
    // not an empty client-rendered shell (that is the browser rung's job).
    const networkRefused = out.reports.some((r) =>
      r.outcome === "blocked" || r.outcome === "challenged" || r.outcome === "login",
    );
    if (!networkRefused) return undefined;
    return this.submitRelayPairRequest().catch(() => undefined);
  }
  private readonly opts: Required<Pick<AgentServerOptions, "host" | "port" | "idleThresholdMs" | "tickMs">>;
  private tick?: NodeJS.Timeout;
  // A lighter, faster poll JUST for the tmux window list, so a tab the user closes (its shell exits
  // — no web action we can hook) disappears from the tab strip within ~1s instead of waiting up to a
  // full tickMs (3s) for the next onTick. refreshWindows broadcasts only on change, so this is cheap.
  private windowTick?: NodeJS.Timeout;
  /** RC title sync (rc-title-sync.ts): its timer, an in-flight guard, failure kinds already logged. */
  private rcTitleTick?: NodeJS.Timeout;
  private rcTitleBusy = false;
  private readonly rcTitleFailed = new Set<string>();
  private refreshingWindows = false;
  private lastLinks: string[] = [];
  private lastWindows: WindowInfo[] = [];
  /** Cached index of the agent's tmux window (see agentTarget()). */
  private agentWindowIndex: number | null = null;
  /** The remote-control session URL, once seen in the terminal. Sticky (RC prints
   * it once, then it scrolls away) and reported on /healthz so the control plane
   * can persist the "Open in Claude app" link WITHOUT a client having been
   * connected to observe the frame — the boot greeter enables RC with no watcher. */
  private lastSessionUrl?: string;
  /** Last recorded pane hash — the terminal recorder only writes on change. */
  private lastPaneHash?: string;
  /** Idle back-off (see idleTickDue): when someone last asked us something (HTTP or a WS attach), when
   * the pane last changed, and how many ticks were skipped in a row. */
  private lastInterestAt = Date.now();
  private lastPaneChangeAt = Date.now();
  private idleSkips = 0;
  /** Whether the Codex remote-control daemon is up, refreshed on each tick. This is
   * an HONEST signal — "this pod is registered and available in your Codex app" —
   * NOT "an app is paired": pairing lives server-side and nothing local reveals it
   * (see codex-pair-panel.tsx). */
  private codexRcActive = false;
  /** The app bundle this process started from (see the constructor); null on an image without releases. */
  private readonly startedBundleId: string | null;
  /** agent id → its captured sign-in value (Claude: OAuth URL, Codex: device code).
   * Sticky: the value scrolls out of the pane seconds after it prints. */
  // agent id → its current login attempt (value + issuedAt/expiresAt + running). Survives scroll-away,
  // but ends when the login exits (agent-auth-state D4) — the old sticky string served dead codes.
  private readonly loginAttempts = new Map<string, LoginAttempt>();
  /** Added agents whose login menu we've already driven (once each). */
  private readonly loginDriven = new Set<string>();
  /**
   * Agents whose OWNER asked for a reconnect and whose sign-in link we must therefore surface EVEN
   * THOUGH a credentials file still exists.
   *
   * Every auth-URL path below is gated on the credentials file being ABSENT — reasonable when the
   * only way to reach /login was being signed out, and completely wrong for the Reconnect button,
   * whose whole purpose is renewing a login that is still valid but EXPIRING. In that case the file
   * exists, so the tick deleted the captured URL, took the "already signed in" branch, and never
   * published anything: the cockpit sat on "Getting Claude's sign-in link…" forever (test:1,
   * 2026-09-06, both rounds).
   *
   * Round 1 only ever "unstuck" because the failed exchange DELETED the credentials — the
   * destruction was what let the flow proceed, which is the clearest possible sign the gate is on
   * the wrong condition.
   *
   * Cleared when the reconnect resolves (a new credential lands, or the flow gives up), so this can
   * never keep a stale sign-in link alive on a healthy pod.
   */
  private readonly reconnectInFlight = new Map<string, { startedAt: number; baseExpiry: number | null; baseHash?: string }>();
  /**
   * The tmux window a RECONNECT drives its `/login` in — never the agent's own pane.
   *
   * Driving the login where the agent works is a race the agent wins: it is autonomous, so its next
   * turn prints over the prompt and the sign-in flow simply vanishes. Observed on test:1
   * (2026-09-06): the owner fetched their OAuth code, came back to paste it, and the pane had moved
   * on to "Writing PLAN.md… Ran 1 shell command" — there was nothing left to paste into, and the
   * cockpit dropped back to its normal view because no login was in progress any more.
   *
   * Relentless makes this strictly worse: the more autonomous the agent, the faster it clobbers the
   * prompt. So the login gets its own window instead of trying to win the race. The credentials file
   * is shared, so authenticating there signs the agent in exactly as before — and the agent keeps
   * working throughout instead of being frozen behind a prompt.
   */
  private static readonly SIGNIN_WINDOW = "signin";
  /** How long a requested reconnect keeps surfacing its link. Long enough for a human to finish an
   * OAuth round-trip in a browser, short enough that an abandoned attempt goes quiet by itself. */
  private static readonly RECONNECT_WINDOW_MS = 15 * 60 * 1000;
  /** A reconnect's signin window may take a moment to appear; only after this is "no window" proof it ended. */
  private static readonly SIGNIN_WINDOW_GRACE_MS = 10_000;
  /** agent id → its OWN remote-control session URL (sticky). An added Claude's RC
   * link prints in ITS window; the pod-level capture only ever watched the
   * primary's, so the added agent looked permanently unconnected. */
  private readonly agentSessionUrls = new Map<string, string>();
  /** Added agents we've already run the RC greeter for (once each per process). */
  private readonly rcEnabled = new Set<string>();
  /** Repair attempts per target ("session", or an agent id) — the watchdog's memory.
   * Bounded by pruneHistory; drives the cap that stops an infinite respawn loop. */
  private readonly repairs = new Map<string, RepairAttempt[]>();
  /** Per supervised target: consecutive respawns that came up but never SERVED on the probe
   * port. Drives the corrupted-`.next` recovery (wipe the cache after a failed-to-serve
   * respawn) and the outcome-based cap (a respawn that serves clears the slate). */
  private readonly failedServes = new Map<string, number>();
  /** Targets with a post-respawn serve-check already scheduled, so ticks don't stack them. */
  private readonly serveCheckPending = new Set<string>();
  /** Recent repairs, newest last, bounded — reported on /healthz so the control
   * plane can turn them into pod EVENTS. A journal line only an operator with SSH
   * can read is not an audit trail for the owner. */
  private readonly recentRepairs: { target: string; reason: string; at: string; cause?: string }[] = [];
  /** Watches for OOM kills — reported as incidents, and used to attribute an agent
   * respawn to out-of-memory. Detection is the cgroup v2 `oom_kill` counter, NOT dmesg:
   * a container can't read the host kernel ring buffer (`Operation not permitted`), so
   * the old dmesg watcher was silently blind on the whole Incus fleet (see oom-cgroup.ts).
   * The cursor lives on tmpfs: it resets on a container recreate (correct — the cgroup
   * counters reset too) but survives a pod-agent process restart. */
  private readonly oomWatcher = new OomWatcher({
    readOomCounts: () => readCgroupOomCounts(),
    // null when never written yet → scan() baselines instead of replaying historical counts.
    readCursor: () => {
      try {
        return JSON.parse(
          readFileSync(process.env.PODWAY_OOM_CURSOR ?? "/run/podway-oom-cursor", "utf8"),
        ) as Record<string, number>;
      } catch {
        return null;
      }
    },
    writeCursor: (c) => {
      try {
        writeFileSync(process.env.PODWAY_OOM_CURSOR ?? "/run/podway-oom-cursor", JSON.stringify(c));
      } catch {
        /* best-effort */
      }
    },
    now: Date.now,
  });
  /** Targets that burned their attempts; reported so the cockpit can say so
   * instead of showing a state that looks transient forever. */
  private readonly cappedTargets = new Set<string>();
  /** When each startup job's failing episode began — `since` on its issue (the agent-notice key). */
  private readonly failingEpisodes = new FailingEpisodes();
  // doctor-gaps (2026-11-05): what doctor saw and /healthz did not. Probed every ~30 s in healthProbes().
  /** Agents whose window is a bare shell (PODWAY-AGENT-EXITED). */
  private exitedAgents = new Set<string>();
  private probeTick = 0;
  /** Last exit of each respawned startup process, keyed `startup:<slug>`. */
  private readonly lastExit = new Map<string, number | null>();
  /** Startup targets that exited 0 (finished): not restarted until `podway startup restart` runs them again. */
  private readonly finishedTargets = new Set<string>();
  /** secrets.env fingerprint (sha256, never the values) — a change restarts the dev server. */
  private secretsPrint: string | null | undefined = undefined;
  /** The after-update check (post-switch.ts). */
  private postSwitch: PostSwitch = { stage: "idle" };
  /** Added agents whose window we've already respawned after their login (once each).
   * Mirrors the PRIMARY agent's maybeRespawnAuthed: the `claude /login` process must
   * be killed and the CLI restarted, or the pane sits forever on "Login successful.
   * Press Enter to continue…" — the exact state the primary path was built to avoid. */
  private readonly loginRespawned = new Set<string>();
  /** pod-bug-reports: one budget for manual + automatic reports; auto ones also once per key per 6h. */
  private readonly reportLimiter = new ReportLimiter(5, 3_600_000);
  private readonly autoReported = new Map<string, number>();
  private codexRcFailStreak = 0;
  private codexNoStandaloneLogged = false;
  private codexSeeding = false;
  private codexSeedFailed = false;
  private readonly log: Logger;
  /** "Sign in through your pod" (remote-signin.ts): an on-demand Chrome the owner drives over RFB. */
  private readonly remoteSignin: RemoteSignin;
  /** tmux queries must run as the uid that owns the session's tmux server. */
  private readonly tmuxUid?: number;
  private readonly tmuxGid?: number;
  private readonly authedRespawn?: { credsPath: string; command: string };
  private readonly credential?: { agent: string; path: string };
  private readonly agentCommandFor?: AgentServerOptions["agentCommandFor"];
  private readonly onConnect: () => boolean;
  /** Logins started on request (startSignin), per agent, until they land or idle out. */
  private readonly signins = new Map<string, { startedAt: number; inputAt: number; codexLogin: CodexLogin }>();
  /** Agents last seen with a plain shell for a window (see tendSignins). */
  private readonly notConnected = new Set<string>();
  private readonly declaredAgents: string[];
  private readonly exitForRestart: () => void;
  /** The pending watchdog exit — close() cancels it, or it outlives the server (a test run's process.exit). */
  private exitTimer?: NodeJS.Timeout;
  private readonly displayName?: string;
  private readonly greeter?: Pick<GreeterOptions, "rcTitle" | "agentAuth" | "kickoffTrigger" | "resumeTrigger" | "greetedMarkerPath">;
  private readonly agentAuthOf?: () => GreeterOptions["agentAuth"];
  /** When each agent's rcState last changed (epoch ms) — doctor flags an "unknown" that never resolves. */
  private readonly rcSince = new Map<string, { state: string; at: number }>();
  private agentAuthMode(): GreeterOptions["agentAuth"] {
    return this.greeter?.agentAuth ?? this.agentAuthOf?.();
  }
  private bootedUnauthed = false;
  /** Set when credentials are seen ABSENT or EXPIRED while running, so the next renewal
   * respawns the window (and therefore `--continue`s) even though boot was authenticated. */
  private credsWentBad = false;
  /** Hash of the credential when it was flagged bad while the FILE still read usable (pane-only). */
  private badCredsHash: string | null = null;
  private respawned = false;
  private greeterStarted = false;
  private loginAssistantStarted = false;
  private stopResumeWatch?: () => void;
  private readonly metrics: MetricsSampler;
  private readonly previewShotter: PreviewShotter;
  /** Activation funnel: when the owner first typed to the agent. Podway's own turns (kickoff, resume) don't count. */
  private readonly firstOwnerTurn = firstOwnerTurnReader(() => {
    let kickoff = "";
    try {
      kickoff = readFileSync(KICKOFF_PATH, "utf8");
    } catch {
      /* no kickoff on this pod */
    }
    return [KICKOFF_TRIGGER, RESUME_TRIGGER, kickoff];
  });
  /** Slugs with a startup stop/start/restart in flight — a second command for the same slug is refused
   * rather than allowed to spawn a competing process (overlapping restarts spawned ~6 procs all
   * crash-looping on the port; afisha-crawler, 2026-08-26). */
  private readonly startupInFlight = new Set<string>();

  /**
   * Snapshot the credentials file before a reconnect, and put it back if the flow DESTROYS it.
   *
   * A failed OAuth exchange makes claude delete ~/.claude/.credentials.json outright. Observed on
   * test:1 (2026-09-06): a reconnect against a login with 27 days still on it ended with no
   * credentials file at all, the agent restarted on a fresh session, and everything in the old
   * session was gone — while the owner saw only "Getting Claude's sign-in link..." spinning.
   *
   * The restore rule is deliberately narrow: put the snapshot back ONLY when the file is ABSENT. A
   * successful login always leaves a file, so this can never overwrite a freshly minted credential,
   * which is the one thing a guard like this must never do. A delete-then-write during a normal
   * login is covered by re-checking over a grace window instead of restoring on first sight.
   */
  private guardCredentialsThroughLogin(agent: string): void {
    const src = this.credPathFor(agent);
    const snap = `${src}.prelogin`;
    try {
      if (!existsSync(src)) return;
      copyFileSync(src, snap);
      chmodSync(snap, 0o600);
    } catch (e) {
      this.log.warn("relogin_snapshot_failed", { agent, err: String(e) });
      return;
    }

    // Detached: the reconnect must not wait on this, and the restore must still happen long after
    // the caller has its answer.
    for (const delay of [30_000, 60_000, 120_000]) {
      const t = setTimeout(() => {
        try {
          if (existsSync(src)) return;   // a login (or a retry) wrote one — never touch it
          copyFileSync(snap, src);
          chmodSync(src, 0o600);
          this.log.warn("relogin_credentials_restored", {
            agent,
            afterMs: delay,
            note: "the login flow deleted the credentials file; restored the pre-login copy",
          });
        } catch (e) {
          this.log.error("relogin_restore_failed", { agent, err: String(e) });
        }
      }, delay);
      if (typeof t.unref === "function") t.unref();
    }
  }


  constructor(options: AgentServerOptions & { logger?: Logger }) {
    this.log = options.logger ?? createLogger("pod-agent");
    // The bundle THIS process started from, fixed for its lifetime. Reading `current/VERSION` per request
    // let the OLD pod-agent report the NEW bundle in the seconds between a switch and its restart (seen on
    // test:2, 2026-11-03) — so a restart that silently failed would have passed applyBundle's check.
    this.startedBundleId = currentBundleId(options.bundleVersionPath);
    {
      let release = this.startedBundleId;
      if (!release) {
        try {
          release = readFileSync("/etc/podway/image-version", "utf8").trim() || null;
        } catch {
          /* unknown image */
        }
      }
      if (startedOnNewRelease(release, options.releaseMarkerPath ?? "/home/dev/.podway/last-release")) {
        this.postSwitch = { stage: "waiting", since: Date.now() };
      }
    }
    this.tmuxUid = options.uid;
    this.tmuxGid = options.gid;
    this.authedRespawn = options.authedRespawn;
    this.credential = options.credential;
    this.agentCommandFor = options.agentCommandFor;
    this.onConnect = options.onConnect ?? (() => false);
    this.declaredAgents = options.declaredAgents ?? [];
    this.displayName = options.displayName;
    this.greeter = options.greeter;
    this.agentAuthOf = options.agentAuth;
    this.exitForRestart = options.exitForRestart ?? (() => process.exit(1));
    // "Booted unauthed" = the CLI came up with no credentials, so login is still pending.
    // Track it even when there's NO kickoff to respawn into (an OSS/bare pod) so RC still
    // gets enabled after login — both sources point at the same creds file.
    const bootCredsPath = this.authedRespawn?.credsPath ?? this.credential?.path;
    if (bootCredsPath) this.bootedUnauthed = !existsSync(bootCredsPath);
    this.opts = {
      host: options.host ?? "::",
      port: options.port ?? 8080,
      idleThresholdMs: options.idleThresholdMs ?? 15 * 60 * 1000,
      tickMs: options.tickMs ?? 3000,
    };
    this.session = new PtySession(options);
    this.remoteSignin = new RemoteSignin(
      systemRemoteSigninDeps({
        uid: options.uid,
        gid: options.gid,
        env: options.env,
        credPath: this.credPathFor("claude-code"),
        log: (event, detail) => this.log.info(event, detail ?? {}),
      }),
    );

    // Resource sampler for the Stats tab (docs/plans/stats-redesign-plan.md).
    this.metrics = new MetricsSampler(
      realSamplerDeps({
        homePath: "/home/dev",
        agentStatus: () => sessionStateFromDisk().status ?? null,
      }),
      { appPort: options.appPort ?? 3000 },
    );
    // Self-screenshot of the preview app for the cockpit's lightweight thumbnail (vs. a live iframe).
    this.previewShotter = new PreviewShotter({ port: options.appPort ?? 3000 });

    this.session.onData((data) => this.broadcast({ type: "output", data }));
    this.session.onExit((code) => {
      this.log.warn("pty_exit", { code, session: this.session.sessionName });
      this.broadcast({ type: "exit", code });
    });

    this.http = http.createServer((req, res) => {
      this.lastInterestAt = Date.now(); // someone is looking (cockpit, CLI): tick at full speed
      // An aborted in-flight client request makes Node emit `Error: aborted` on `req`; with no
      // listener it crashes the process (node:_http_server abortIncoming). Guard it — an aborted
      // request must never take down the pod-agent (confirmed via the e2e stack, 2026-09-08).
      req.on("error", () => {});
      res.on("error", () => {});
      if (req.url === "/relay") {
        // Live relay-egress capacity, so `podway relay check` can report "N of M streams in use"
        // and a workload can size its own concurrency to the cap instead of failing closed on it.
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            streamsInUse: this.tunnelMux.openCount,
            streamsMax: RELAY_LIMITS.maxPerPod,
            maxPerOwner: RELAY_LIMITS.maxPerOwner,
            ratePerDomainPerMin: RELAY_LIMITS.ratePerDomainPerMin,
          }),
        );
        return;
      }
      if (req.url === "/healthz") {
        const ok = this.session.isAlive;
        res.writeHead(ok ? 200 : 503, { "Content-Type": "application/json" });
        // idleMs = time since the last terminal output. This ticks during
        // remote-control / background work (which bypasses the gateway), so the
        // control-plane idle policy can avoid suspending a pod mid-work.
        // agentStatus is Claude's OWN state (busy|shell|idle|waiting) — the honest
        // "is it working?" signal for the idle sweep. idleMs (terminal output) is
        // kept for older CLIs / fallback, but it lies: see sessionStateFromDisk.
        const sess = sessionStateFromDisk();
        res.end(
          JSON.stringify({
            ready: ok,
            // The app bundle this pod-agent STARTED from (fast-ship-loop D4), fixed at process start.
            // null on an image without bundles. applyBundle waits for this to change after a restart.
            bundleId: this.startedBundleId,
            sessionName: this.session.sessionName,
            idleMs: this.session.idleMs(),
            // The HONEST "last active" signal: ms since the agent's newest transcript entry (message,
            // tool call, or tool result), the same source the Claude app shows. Unlike idleMs (which
            // is terminal-OUTPUT time and ticks on spinners), this reflects real turns/tool work.
            lastActivityMs: lastAgentActivityMs(),
            // Activation funnel: ms since the owner's FIRST own turn to the agent (null = none yet).
            firstOwnerTurnMs: ((t) => (t === null ? null : Math.max(0, Date.now() - t)))(this.firstOwnerTurn()),
            sessionUrl: this.lastSessionUrl ?? null,
            agentStatus: sess.status ?? null,
            // An IDLE Claude's running background tasks (status refined from "shell"); 0 otherwise.
            agentBackgroundTasks: sess.bgTasks ?? 0,
            // Codex has no live state file; this is derived from how recently it wrote to
            // its rollout log — `busy` (working) vs `idle` (quiet) vs null (no session yet).
            codexStatus: codexActivityFromDisk(),
            // The CLI's own "what am I blocked on" detail (e.g. "dialog open") —
            // lets the dashboard tell "needs an answer" apart from plain waiting.
            agentWaitingFor: reportedWaitingFor(sess.waitingFor, this.unstick.get(this.credential?.agent ?? "")?.screen),
            // Memory-pressure (kernel PSI "some" avg10, %): sustained high = the pod is thrashing
            // into swap (working set > RAM). Drives the dashboard "under memory pressure — size up"
            // badge. Cheap read of the sampler's latest tick.
            memPressurePct: this.metrics.latestPressurePct(),
            // CPU % + disk used/total for /home/dev and / from the sampler's newest tick — the admin pods
            // list reads them on the health sweep it already makes. null before the first sample.
            usage: this.metrics.latestUsage(),
            // How many secrets the pod has ASKED the owner for and not yet received. Reported here,
            // on a read the control plane already makes once per pod per poll, so the dashboard can
            // mark a pod that is blocked waiting on the owner WITHOUT a second per-pod call. The
            // detail (which keys, why) stays behind /secret-requests — a count is all a marker needs.
            secretRequests: (() => {
              try {
                return openRequests(
                  SECRET_REQUESTS_PATH,
                  process.env.PODWAY_SECRETS_ENV ?? "/etc/podway/secrets.env",
                ).length;
              } catch {
                return 0; // never let a marker's input break healthz
              }
            })(),
            // Is anything serving the preview port right now? The dashboard gates
            // its Preview button on this instead of offering a dead link.
            appListening: this.metrics.appListening().listening,
            codexRcActive: this.codexRcActive,
            deviceName: this.freshDisplayName(),
            agents: this.agentStates(),
            // Targets the watchdog gave up on — a pod that is broken in a way it
            // cannot fix itself must SAY so, not sit in a state that reads as
            // "still starting" forever.
            repairGaveUp: [...this.cappedTargets],
            startupMissingDir: this.startupMissingDirs(),
            repairs: [...this.recentRepairs],
            // OOM kills the pod-agent has observed — recorded as incidents by the plane.
            ooms: this.oomWatcher.list(),
            // What is WRONG with this pod, in the owner's terms. Empty when healthy.
            issues: this.issues(),
            // Age of the oldest held-back scheduled job (fleet health alerts); null = none overdue.
            jobsOverdueMs: jobsOverdueMs("/home/dev/.podway/ops-state.json"),
            // Update holds (update-hold): `podway hold` holds + running background jobs. While any is
            // listed the control plane's auto-updates skip this pod.
            updateHolds: (() => {
              try {
                return [...activeUpdateHolds(), ...runningJobHolds("/home/dev/.podway/ops-state.json")];
              } catch {
                return []; // never let a hold file break healthz
              }
            })(),
            // The env's own current first-boot deploy milestone (podway-progress marker), or
            // null once setup is done / when the env emits none. See
            // openspec/changes/add-deploy-progress — a generic convention, no app-specific
            // parsing here.
            setupProgress: setupProgressFromDisk(),
          }),
        );
        return;
      }
      if (req.url?.startsWith("/metrics")) {
        // ?windowMs= serves that window at ITS resolution (see rollup.ts tiers), so
        // a 30-day view costs hourly points rather than a month of minutes.
        const q = req.url.includes("?") ? new URLSearchParams(req.url.split("?")[1]) : null;
        const w = Number(q?.get("windowMs"));
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(this.metrics.snapshot(Number.isFinite(w) && w > 0 ? w : undefined)));
        return;
      }
      if (req.url?.startsWith("/preview-shot")) {
        // A PNG thumbnail of the pod's own preview app (localhost:3000), captured with the prebaked
        // headless Chromium. 204 when nothing is serving the port, so the cockpit shows its status
        // line instead of a stale/blank image. Cache-Control none — the freshness is managed by the
        // shotter's own cache + the cockpit's poll cadence.
        if (!this.metrics.appListening().listening) {
          res.writeHead(204);
          res.end();
          return;
        }
        this.previewShotter
          .get()
          .then((buf) => {
            if (!buf) {
              res.writeHead(204);
              res.end();
              return;
            }
            res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "no-store" });
            res.end(buf);
          })
          .catch(() => {
            res.writeHead(500);
            res.end();
          });
        return;
      }
      // Codex remote-control pairing: mint a short-lived code the cockpit shows so
      // the user can connect their Codex app to this pod. POST (it generates state).
      if (req.method === "POST" && req.url === "/codex/pair") {
        this.codexPairingCode()
          .then((r) => {
            res.writeHead("error" in r ? 503 : 200, { "Content-Type": "application/json" });
            res.end(JSON.stringify(r));
          })
          .catch((e: unknown) => {
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: e instanceof Error ? e.message : "pair failed" }));
          });
        return;
      }
      // Run the doctor. Transport ONLY — the checks and fixes live in the CLI, so
      // the pod's own agent, an operator in the terminal, and the cockpit all run
      // exactly the same thing rather than three drifting implementations.
      // Fetch-memory exchange, both directions, on the poll the control plane already
      // makes. GET drains what this pod learned; POST installs the fleet's plan.
      // Deliberately the same shape as every other pod fact: the control plane comes
      // to us, so there is no per-pod credential to mint or leak.
      if (req.url === "/fetch-memory") {
        void (async () => {
          try {
            const { readFileSync, writeFileSync, truncateSync } = await import("node:fs");
            const reports =
              process.env.PODWAY_FETCH_REPORTS ?? "/home/dev/.podway-fetch-reports.jsonl";
            const plan = process.env.PODWAY_FETCH_PLAN ?? "/etc/podway/fetch-memory.json";

            if (req.method === "GET") {
              let lines: string[] = [];
              try {
                lines = readFileSync(reports, "utf8").split("\n").filter(Boolean);
              } catch {
                /* nothing buffered yet is the normal case */
              }
              // Truncate only AFTER a successful read+parse: losing a pod's reports
              // because the drain half-failed is worse than sending one twice.
              const parsed = lines.flatMap((l) => {
                try {
                  return [JSON.parse(l)];
                } catch {
                  return [];
                }
              });
              try {
                if (parsed.length) truncateSync(reports, 0);
              } catch {
                /* best-effort */
              }
              res.writeHead(200, { "content-type": "application/json" });
              res.end(JSON.stringify({ reports: parsed }));
              return;
            }

            if (req.method === "POST") {
              const body = await readBounded(req);
              writeFileSync(plan, body || "{}");
              res.writeHead(200, { "content-type": "application/json" });
              res.end(JSON.stringify({ ok: true }));
              return;
            }
          } catch (e) {
            res.writeHead(500, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: String(e) }));
          }
        })();
        return;
      }

      // Run the fetch ladder for one URL: consult the fleet's memory, climb, verify
      // each result, record what happened. Lives here rather than in the CLI because
      // the verifier is already bundled with this process — and because a route can
      // enforce the ladder, where instructions in a skill can only advise it.
      if (req.method === "POST" && req.url === "/fetch") {
        void (async () => {
          try {
            const body = await readBounded(req);
            const { url, wanted } = JSON.parse(body || "{}") as { url?: string; wanted?: string[] };
            if (!url) {
              res.writeHead(400, { "content-type": "application/json" });
              res.end(JSON.stringify({ error: "url required" }));
              return;
            }
            const { runFetch } = await import("./fetch-runner.js");
            const out = await runFetch(url, wanted, {
              relayFetch: this.controlSend ? (u) => this.submitRelayFetch(u) : undefined,
            });
            // When the source refused this network and the owner has no relay up, hand
            // back a ready-to-run command instead of a dead end — the pod recognises it
            // cannot reach the site and offers the one fix that would.
            const relaySetup = await this.maybeRelaySetup(out);
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify(relaySetup ? { ...out, relaySetup } : out));
          } catch (e) {
            res.writeHead(500, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: String(e) }));
          }
        })();
        return;
      }

      // Bounded diagnostics for support. A separate route from /doctor because it
      // is a different KIND of thing: doctor answers "what is wrong", this answers
      // "what does this machine look like" — and the second one is what an
      // operator would otherwise open a shell to find out.
      if (req.method === "POST" && req.url === "/report") {
        execFile(
          "/usr/local/bin/podway-doctor",
          ["--report"],
          {
            uid: this.tmuxUid,
            gid: this.tmuxGid,
            timeout: 60_000,
            maxBuffer: 2_000_000,
            env: { ...process.env, HOME: "/home/dev" },
          },
          (err, stdout) => {
            if (err && !stdout) {
              res.writeHead(500, { "content-type": "application/json" });
              res.end(JSON.stringify({ error: String(err) }));
              return;
            }
            res.writeHead(200, { "content-type": "application/json" });
            res.end(stdout || '{"sections":[]}');
          },
        );
        return;
      }

      // `podway doctor --fix` runs as dev and has no sudo on egress-locked pods, so it asks us (root) to hand
      // ~/.podway back to the pod user. Only ever chowns TO the pod user, under its own home: idempotent.
      if (req.method === "POST" && req.url === "/podway-ownership") {
        const fixed = this.tmuxUid === undefined ? 0 : healOwnership("/home/dev/.podway", this.tmuxUid, this.tmuxGid ?? this.tmuxUid);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ fixed }));
        return;
      }

      if (req.method === "POST" && req.url === "/doctor") {
        void (async () => {
          try {
            const body = await readBounded(req);
            const mode = String(JSON.parse(body || "{}").mode ?? "check");
            const args = [
              "--json",
              ...(mode === "safe" ? ["--fix"] : mode === "invasive" ? ["--fix-invasive"] : []),
            ];
            execFile(
              "/usr/local/bin/podway-doctor",
              args,
              { uid: this.tmuxUid, gid: this.tmuxGid, timeout: 120_000, env: { ...process.env, HOME: "/home/dev" } },
              (err, stdout) => {
                if (err && !stdout) {
                  res.writeHead(500, { "Content-Type": "application/json" });
                  res.end(JSON.stringify({ error: String(err) }));
                  return;
                }
                this.log.info("doctor_run", { mode });
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(String(stdout || '{"checked":0,"issues":[]}'));
              },
            );
          } catch (e) {
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: e instanceof Error ? e.message : "doctor failed" }));
          }
        })();
        return;
      }
      // Codex remote-control on/off (the cockpit's toggle). OFF kills the daemon
      // and drops a sentinel on the home volume so boot/wake/login hooks don't
      // silently re-enable it; ON removes the sentinel and starts the daemon.
      if (req.method === "POST" && req.url === "/codex/rc") {
        void (async () => {
          try {
            const body = await readBounded(req);
            const on = Boolean(JSON.parse(body || "{}").on);
            if (!this.codexOnPod()) {
              res.writeHead(400, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ error: "Codex isn't on this pod" }));
              return;
            }
            if (on) {
              // A pre-multi-agent image never seeded the codex STANDALONE build (the daemon
              // hard-fails without it), so turning RC on would SILENTLY no-op. Fail loudly and tell
              // the owner to update, instead of leaving the toggle looking broken (velsa, 2026-08-14).
              if (!existsSync(CODEX_STANDALONE) && !codexStandaloneSeedable()) {
                res.writeHead(409, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ error: "This pod's image is too old for Codex remote control — update the pod (Settings → Update), then turn it on." }));
                return;
              }
              rmSync(CODEX_RC_OFF, { force: true });
              this.ensureCodexDaemon("toggle-on");
            } else {
              mkdirOwned("/home/dev/.podway", this.tmuxUid, this.tmuxGid);
              writeFileSync(CODEX_RC_OFF, `${new Date().toISOString()}\n`);
              await new Promise<void>((resolve) =>
                execFile("pkill", ["-f", "app-server --remote-control"], () => resolve()),
              );
              this.codexRcActive = false;
            }
            this.log.info("codex_rc_toggle", { on });
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true, on }));
          } catch (e) {
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: e instanceof Error ? e.message : "toggle failed" }));
          }
        })();
        return;
      }
      // Yield / resume ALL agent remote-control to an external harness (T3 Code).
      // `{ yield: true }` stops Podway driving BOTH Claude and Codex (writes the
      // two RC-off sentinels + kills the live Codex daemon) so the harness owns the
      // agents without a fight. `{ yield: false }` hands control back (clears the
      // sentinels + restarts Podway's own RC). Credentials are NEVER touched, so the
      // agents stay signed in across the hand-off in both directions.
      if (req.method === "POST" && req.url === "/agent/rc-yield") {
        void (async () => {
          try {
            const body = await readBounded(req);
            const doYield = Boolean(JSON.parse(body || "{}").yield);
            if (doYield) await this.yieldAgentControl();
            else this.resumeAgentControl();
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true, yielded: doYield }));
          } catch (e) {
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: e instanceof Error ? e.message : "rc-yield failed" }));
          }
        })();
        return;
      }
      // Send the sign-in code the user pasted in the cockpit to a SPECIFIC agent's
      // window. The cockpit previously typed it over the terminal WebSocket, which
      // follows the ACTIVE window — fine for a single-agent pod, wrong the moment a
      // pod has two. Targeted by window, so the code always lands on the right CLI.
      if (req.method === "POST" && req.url === "/agent/input") {
        void (async () => {
          try {
            const body = await readBounded(req);
            const { agent, text } = JSON.parse(body || "{}") as { agent?: string; text?: string };
            const signin = this.signins.get(agent ?? "");
            if (signin) signin.inputAt = Date.now(); // a code is on its way: tendSignins must not stop this login
            // Codex "Paste the link": the address of the page that did not load goes to the `codex login`
            // listener INSIDE this pod, never into a pane. Codex needs no typed input otherwise (its device
            // flow polls), so anything else is refused. The code and URL are never logged.
            if (agent === "codex") {
              const cb = typeof text === "string" ? parseCodexCallback(text) : null;
              const r = cb ? await forwardCodexCallback(cb) : ({ ok: false, error: "invalid" } as const);
              this.log.info("codex_callback_forwarded", { ok: r.ok, error: r.ok ? null : r.error });
              res.writeHead(r.ok ? 200 : 400, { "Content-Type": "application/json" });
              res.end(JSON.stringify(r));
              return;
            }
            // A sign-in code must go to the window that is ASKING for it.
            //
            // The login was moved into its own `signin` window so an autonomous agent could not type over
            // the owner's prompt — but this endpoint kept typing into the AGENT's window, so the code the
            // owner pasted went to a pane that was not asking, while the prompt waited in the other one.
            // The cockpit then sat on "Signing in…" forever (owner hit this on test:1, 2026-09-06, after
            // the link itself finally worked).
            //
            // Moving where a prompt LIVES means moving the input that answers it. Prefer the signin window
            // whenever one is open; fall back to the agent's own window for a first-boot login, which has
            // no separate window and never needed one.
            const signinW = this.windowIndexByName(AgentServer.SIGNIN_WINDOW);
            // The login idled out: its window is a plain shell now, and a code typed there runs as a command.
            if (agent && signinW == null && !this.agentHere(agent)) {
              res.writeHead(409, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ error: "that sign-in link expired. Get a new link" }));
              return;
            }
            const w = signinW ?? (agent ? this.windowForAgent(agent) : null);
            if (!agent || w == null || typeof text !== "string" || !text) {
              res.writeHead(400, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ error: "unknown agent or empty input" }));
              return;
            }
            const target = `${this.session.sessionName}:${w}`;
            const send = (args: string[]) =>
              new Promise<void>((resolve) =>
                execFile("tmux", args, { uid: this.tmuxUid, gid: this.tmuxGid }, () => resolve()),
              );
            await send(["send-keys", "-t", target, "-l", text]);
            await new Promise((r) => setTimeout(r, 500)); // let the TUI register the paste
            await send(["send-keys", "-t", target, "Enter"]);
            this.log.info("agent_input_sent", { agent, window: w, chars: text.length });
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true }));
          } catch (e) {
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: e instanceof Error ? e.message : "send failed" }));
          }
        })();
        return;
      }
      // Add a second agent to a LIVE pod (multi-agent slice 3). Spawns it in its
      // own tmux window so the already-running agent's session is untouched — the
      // whole point of adding rather than recreating.
      if (req.method === "POST" && req.url === "/agent/add") {
        void (async () => {
          try {
            const body = await readBounded(req);
            const agent = String(JSON.parse(body || "{}").agent ?? "");
            if (agent !== "claude-code" && agent !== "codex") {
              res.writeHead(400, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ error: "unknown agent" }));
              return;
            }
            // The added agent joins a worked-in pod, so it must NOT re-run the
            // env's first-run kickoff (which would re-greet and re-ask). The boot
            // command's --continue/resume path is the right entry.
            if (!this.agentCommandFor) {
              res.writeHead(503, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ error: "adding an agent is not supported on this pod" }));
              return;
            }
            // Adding an agent IS connecting it: a signed-out one goes straight to its login.
            const index = this.agentWanted(agent)
              ? await spawnAgentWindow(this.session.sessionName, agent, this.agentCommandFor(agent), {
                  uid: this.tmuxUid,
                  gid: this.tmuxGid,
                })
              : await this.startSignin(agent);
            if (index == null) {
              res.writeHead(500, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ error: "could not create window" }));
              return;
            }
            this.log.info("agent_added", { agent, window: index });
            await this.refreshWindows().catch(() => undefined);
            if (agent === "codex") this.ensureCodexDaemon("agent_added");
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true, agent, window: index }));
          } catch (e) {
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: e instanceof Error ? e.message : "add failed" }));
          }
        })();
        return;
      }
      // Relaunch a DEAD agent in its EXISTING window — the recovery path the PODWAY-AGENT-EXITED
      // message points at (`podway-agent-restart`), and the repair `podway doctor` applies for a
      // window whose agent process has exited to a bare shell. `respawn-pane -k` replaces the dead
      // pane with a fresh supervised launch; the boot command's --continue path resumes the
      // conversation (and now self-heals to fresh if the transcript won't resume). Optional `agent`
      // in the body; defaults to the pod's primary agent.
      if (req.method === "POST" && req.url === "/agent/restart") {
        void (async () => {
          try {
            const body = await readBounded(req);
            const parsedBody = JSON.parse(body || "{}") as { agent?: unknown; codexLogin?: unknown };
            const requested = String(parsedBody.agent ?? "");
            const codexLogin = parsedBody.codexLogin === "device" ? "device" : "browser";
            const agent = requested || this.declaredAgents[0] || "claude-code";
            const w = this.windowForAgent(agent);
            if (w == null || !this.agentCommandFor) {
              res.writeHead(w == null ? 404 : 503, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ error: w == null ? `no window for agent '${agent}'` : "restart not supported on this pod" }));
              return;
            }
            // Signed out on a pod that starts agents on Connect: someone asked for this agent, so start its login.
            if (!this.agentWanted(agent)) {
              const window = await this.startSignin(agent, codexLogin);
              res.writeHead(window == null ? 500 : 200, { "Content-Type": "application/json" });
              res.end(JSON.stringify(window == null ? { error: "could not start the sign-in" } : { ok: true, agent, window }));
              return;
            }
            const target = `${this.session.sessionName}:${w}`;
            this.loginAttempts.delete(agent); // a restart starts a NEW login — never serve the old attempt's value
            await new Promise<void>((resolve) =>
              execFile(
                "tmux",
                ["respawn-pane", "-k", "-t", target, this.agentCommandFor!(agent, codexLogin)],
                { uid: this.tmuxUid, gid: this.tmuxGid },
                () => resolve(),
              ),
            );
            if (agent === "codex") {
              this.ensureCodexDaemon("agent_restart");
            } else if (
              !existsSync(this.credPathFor(agent)) &&
              this.agentAuthMode() !== "setup-token" &&
              this.agentAuthMode() !== "api-key"
            ) {
              // Only a SUBSCRIPTION pod goes through /login on a missing credential. A setup-token /
              // api-key pod launches the agent directly on its token/key (no creds file, no /login) —
              // driving a "Select login method" menu at it would fight a session that is actually up
              // (test:2, 2026-08-30). Guard so the menu-driving stays subscription-only.
              // Reconnect wiped the dead credential, so this respawn took the `claude /login` branch
              // and is now sitting at the "Select login method" menu. DRIVE it (pick the subscription
              // method) so the sign-in URL actually prints and the cockpit captures it — otherwise
              // Reconnect hangs forever on "Getting Claude's sign-in link…" with the terminal stuck on
              // the menu (velsa, 2026-08-22). Clear the per-window guard so a repeat reconnect re-drives.
              // The wipe also killed the OLD remote-control session, so its URL is dead: clear it (so
              // rcActive stops falsely reading "on") and — for the PRIMARY claude — mark that we OWE an
              // RC restore once the re-login completes. The failStateWatchdog only sets pendingRcRestore
              // on a pane-detected auth failure, so a MANUAL reconnect would otherwise never restore RC
              // (owner: makore.app dev lost RC after re-login, 2026-08-26).
              this.lastSessionUrl = undefined;
              this.agentSessionUrls.delete(agent);
              if (agent === this.credential?.agent) {
                this.pendingRcRestore = true;
                this.rcRestore = { attempts: 0, lastAt: 0, surfaced: false };
              }
              this.loginDriven.delete(agent);
              this.loginAssistantStarted = false;
              void driveLoginMenu({
                sessionName: `${this.session.sessionName}:${w}`,
                uid: this.tmuxUid,
                gid: this.tmuxGid,
                logger: this.log,
              }).catch((e) => this.log.warn("reconnect_login_menu_failed", { agent, err: String(e) }));
            }
            this.log.info("agent_restarted", { agent, window: w });
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true, agent, window: w }));
          } catch (e) {
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: e instanceof Error ? e.message : "restart failed" }));
          }
        })();
        return;
      }

      // Renew a login WITHOUT killing the agent — the reconnect path that keeps the conversation.
      //
      // /agent/restart wipes the credential and respawns the pane into `claude /login`. That works,
      // but SIGKILLing claude ends its remote-control session, and claude.ai then shows the session
      // ARCHIVED — the owner had to un-archive it by hand after every reconnect (velsa, 2026-09-05).
      // The resume fix keeps the transcript, but nothing un-archives the session.
      //
      // `/login` is an IN-SESSION slash command: typed into the live pane it opens the method menu
      // and prints a fresh sign-in URL while the process keeps running. Verified on test:1 with a
      // deliberately corrupted (API-rejecting) token — the real OAuth URL printed and the pane's
      // conversation was still there above it. So the process never dies, the RC session is never
      // ended, and there is nothing to archive or resume.
      //
      // Honest failure is the point: every refusal below names a reason the CALLER can act on, so
      // control-plane falls back to the kill-and-respawn path rather than reporting a false ok.
      // `podway bug` (pod-bug-reports): file a platform bug with a scrubbed diagnostic bundle into the
      // reports outbox the control plane drains. Rate-limited with the automatic reports.
      if (req.method === "POST" && req.url === "/bug-report") {
        const reply = (code: number, body: Record<string, unknown>) => {
          res.writeHead(code, { "Content-Type": "application/json" });
          res.end(JSON.stringify(body));
        };
        void (async () => {
          try {
            const b = JSON.parse((await readBounded(req)) || "{}") as { summary?: string; area?: string; detail?: string };
            if (!b.summary?.trim()) return reply(400, { ok: false, reason: "summary required" });
            const r = await this.fileReport({ summary: b.summary, area: b.area ?? "other", detail: b.detail, source: "agent" });
            reply(r.ok ? 200 : 429, r);
          } catch (e) {
            reply(500, { ok: false, reason: String(e) });
          }
        })();
        return;
      }
      if (req.method === "POST" && req.url === "/agent/relogin") {
        void (async () => {
          const reply = (code: number, body: Record<string, unknown>) => {
            res.writeHead(code, { "Content-Type": "application/json" });
            res.end(JSON.stringify(body));
          };
          try {
            const body = await readBounded(req);
            const parsedBody = JSON.parse(body || "{}") as { agent?: unknown; codexLogin?: unknown };
            const requested = String(parsedBody.agent ?? "");
            const codexLogin = parsedBody.codexLogin === "device" ? "device" : "browser";
            const agent = requested || this.declaredAgents[0] || "claude-code";
            // THE start-on-Connect trigger: nobody is signed in, so there is no session to protect. The login
            // runs in the agent's own window. Answer at once; the link shows up on /healthz.
            if (this.agentCommandFor && !this.agentWanted(agent)) {
              if (!this.agentsOnPod().includes(agent)) return reply(200, { ok: false, reason: "no-window" });
              const window = await this.startSignin(agent, codexLogin);
              return reply(200, window == null ? { ok: false, reason: "no-window" } : { ok: true, agent, window });
            }
            // Codex authenticates through its own daemon, not a slash command in a pane.
            if (agent === "codex") {
              // Codex has no in-session /login: a fresh device-auth login in ITS OWN signin window mints a
              // new code (agent-auth-state D5). The old refusal left a timed-out Codex with no way to sign in.
              await this.closeSigninWindow(this.signinWindowFor("codex")); // a previous Codex attempt only
              // Not signed in yet: Codex's OWN window is already running `codex login` on 127.0.0.1:1455. A second
              // login in a signin window takes that port by cancelling the first ("Login cancelled"); the window's
              // supervisor then restarts ITS login, which cancels the owner's link in turn, and after two tries the
              // window is a bare shell that nothing restarts — "Codex stopped running" right after a good sign-in
              // (dedistock.com, 2026-12-01). So restart the login IN Codex's window: one login, and Codex starts
              // there the moment it lands (bootCommandForAgent).
              const aw = this.windowForAgent("codex");
              if (aw != null && this.agentCommandFor && !existsSync(this.credPathFor("codex"))) {
                const target = `${this.session.sessionName}:${aw}`;
                const run = (args: string[]) =>
                  new Promise<void>((resolve) => execFile("tmux", args, { uid: this.tmuxUid, gid: this.tmuxGid }, () => resolve()));
                await run(["respawn-pane", "-k", "-t", target, this.agentCommandFor("codex", codexLogin)]);
                await run(["clear-history", "-t", target]); // the old login's link must never be read as the new one
                this.reconnectInFlight.delete("codex");
                this.loginAttempts.set("codex", { value: null, issuedAt: null, expiresAt: null, running: true });
                this.log.info("codex_login_restarted", { codexLogin });
                return reply(200, { ok: true, agent: "codex", window: aw });
              }
              const cw = await spawnAgentWindow(this.session.sessionName, this.signinWindowFor("codex"), loginCommandFor("codex", codexLogin), {
                uid: this.tmuxUid,
                gid: this.tmuxGid,
              });
              if (cw == null) return reply(200, { ok: false, reason: "no-window" });
              const cs = credentialState("codex", this.credPathFor("codex"));
              this.reconnectInFlight.set("codex", { startedAt: Date.now(), baseExpiry: cs.expiresAt, baseHash: cs.hash });
              this.loginAttempts.set("codex", { value: null, issuedAt: null, expiresAt: null, running: true });
              await this.refreshWindows().catch(() => undefined);
              return reply(200, { ok: true, agent: "codex", window: cw });
            }
            // A setup-token / api-key pod launches the agent on its token and never goes through
            // /login at all — driving a login menu at it fights a session that is actually fine
            // (the test:2 lesson recorded on /agent/restart above).
            if (this.agentAuthMode() === "api-key" || this.agentAuthMode() === "setup-token") {
              return reply(200, { ok: false, reason: "rc-incapable" });
            }
            // Liveness is judged on the AGENT's pane, ALWAYS — even though the login runs elsewhere.
            // control-plane reads ok:false as "respawn this pod's agent", and a dead agent still needs
            // respawning no matter where the sign-in happened. Logging in beside a corpse and reporting
            // success would hide exactly the failure this endpoint exists to report honestly (caught by
            // the relogin test, which spawns a bare shell as the agent).
            const agentW = this.windowForAgent(agent);
            if (agentW == null) return reply(200, { ok: false, reason: "no-window" });
            const agentPane = stripAnsiText(
              await capturePane(`${this.session.sessionName}:${agentW}`, { uid: this.tmuxUid, gid: this.tmuxGid }),
            );
            if (classifyGate(agentPane) !== "login-menu") {
              if (agentGone(agentPane)) return reply(200, { ok: false, reason: "agent-not-live" });
              // A bare shell trips NO negative predicate, so ask POSITIVELY whether an agent TUI is there.
              // Without this a reconnect beside a dead agent reports success and control-plane, which reads
              // ok:false as "respawn", never does.
              if (!looksLikeAgentTui(agentPane)) {
                return reply(200, { ok: false, reason: "login-menu-absent" });
              }
              if (!paneAcceptsInput(agentPane)) return reply(200, { ok: false, reason: "blocked-gate" });
            }
            // Drive the login in its OWN window, never the agent's pane — see SIGNIN_WINDOW. The agent
            // keeps working; its output can no longer erase the prompt the owner is about to paste into.
            const signinIdx = await spawnAgentWindow(
              this.session.sessionName,
              AgentServer.SIGNIN_WINDOW,
              loginCommandFor("claude-code"),
              { uid: this.tmuxUid, gid: this.tmuxGid },
            );
            // Fall back to the agent's own window if tmux refused to open one: a racy login still beats
            // no login at all, and the caller is told nothing changed either way.
            const w = signinIdx ?? this.windowForAgent(agent);
            const usingSigninWindow = signinIdx != null;
            // Mark the reconnect IN FLIGHT so the health tick will publish the sign-in link even though a
            // (still valid) credentials file exists. Without this the tick deletes the captured URL every
            // pass and the cockpit waits forever — the exact symptom this endpoint exists to cure.
            //
            // It belongs HERE, in /agent/relogin. It was first written into /agent/restart by mistake,
            // because the anchor used to place it appears in both endpoints — so the reconnect path never
            // set it and the spinner survived every other fix (owner hit it on test:1, 2026-09-06).
            // Capture the OLD login's hard expiry NOW (before guardCredentialsThroughLogin touches the
            // file): the reconnect has "landed" only once a fresh login moves this forward — see
            // reconnectLanded, which fixes the sign-in window being retired on a mere token refresh.
            this.reconnectInFlight.set(agent, {
              startedAt: Date.now(),
              baseExpiry: credentialState(agent, this.credPathFor(agent)).expiresAt,
            });
            // A new login is starting: pending with no value yet — never a previous attempt's value.
            this.loginAttempts.set(agent, { value: null, issuedAt: null, expiresAt: null, running: true });
            if (w == null) return reply(200, { ok: false, reason: "no-window" });
            const target = `${this.session.sessionName}:${w}`;
            const pane = stripAnsiText(await capturePane(target, { uid: this.tmuxUid, gid: this.tmuxGid }));
            // Clear the per-window guard so a repeat reconnect re-drives the menu.
            this.loginDriven.delete(agent);
            this.loginAssistantStarted = false;
            // Drive the menu and REPORT WHAT IT DID. This await is the real liveness check, and it is
            // stronger than any pane sniffing: agentGone() only recognises the supervise loop's exit
            // marker, so a pane that is a bare shell for some other reason would slip past a
            // presence test and we would type "/login" at bash. Instead we type, then wait for the
            // "Select login method" menu to actually appear. If it never does — wrong pane, wedged
            // TUI, a claude build without the command — we answer ok:false and the caller respawns.
            // The timeout stays well inside control-plane's curl -m 30 so it gets a real answer
            // rather than a hang it has to interpret.
            // Snapshot the credentials BEFORE anything touches the login. A failed exchange deletes them
            // outright, and that is how a valid 27-day login was lost on test:1 (2026-09-06).
            this.guardCredentialsThroughLogin(agent);
            // In the dedicated window the command IS `claude /login`, so there is nothing to type and no
            // agent liveness to check — the checks below exist only for the fallback path, where we are
            // typing into a pane that belongs to a running agent.
            const alreadyAtMenu = usingSigninWindow || classifyGate(pane) === "login-menu";
            if (!alreadyAtMenu) {
              if (agentGone(pane)) return reply(200, { ok: false, reason: "agent-not-live" });
              // A modal (bypass/trust/api-key) EATS keystrokes — typing here is the 2026-07-24
              // outage. Let the caller respawn rather than fight a gate we did not open.
              if (!paneAcceptsInput(pane)) return reply(200, { ok: false, reason: "blocked-gate" });
              // Type it literally, then send Enter as its OWN key: a single send-keys burst leaves
              // the text as an unsubmitted draft (the Enter-as-newline bug documented in greeter.ts).
              const tmuxRun = (args: string[]) =>
                new Promise<void>((resolve) =>
                  execFile("tmux", args, { uid: this.tmuxUid, gid: this.tmuxGid }, () => resolve()),
                );
              await tmuxRun(["send-keys", "-t", target, "-l", "/login"]);
              await new Promise((r) => setTimeout(r, 400));
              await tmuxRun(["send-keys", "-t", target, "Enter"]);
            }
            // A freshly spawned window has not painted yet; the menu-walk polls, so this only avoids a
            // pointless first look at an empty pane.
            if (usingSigninWindow) await new Promise((r) => setTimeout(r, 800));
            const advanced = await driveLoginMenu({
              sessionName: target,
              uid: this.tmuxUid,
              gid: this.tmuxGid,
              logger: this.log,
              waitTimeoutMs: 15_000,
              confirmMs: 6_000,
            }).catch((e) => {
              this.log.warn("relogin_login_menu_failed", { agent, err: String(e) });
              return false;
            });
            this.log.info("agent_relogin", { agent, window: w, advanced, alreadyAtMenu });
            if (!advanced) return reply(200, { ok: false, reason: "login-menu-absent" });
            return reply(200, { ok: true, agent, window: w });
          } catch (e) {
            return reply(500, { error: e instanceof Error ? e.message : "relogin failed" });
          }
        })();
        return;
      }

      // Doctor's lost-RC repair: the primary Claude is signed in but its remote-control session is dead
      // (e.g. a manual reconnect that never restored it). Re-establish RC. reenableRemoteControl self-
      // guards (no-ops when yielded to T3 or logged out); reset the auto-restore budget so a prior
      // give-up doesn't block this manual fix.
      if (req.method === "POST" && req.url === "/agent/rc-restore") {
        // Check the CURRENT classification before touching any restore state: a login-required pod
        // can never be fixed by this call (only the owner's own /login clears it), so the caller
        // (doctor, or a future cockpit action) needs to be able to tell "this can't be fixed by
        // restoring" apart from "an attempt was made" rather than both reading as ok:true.
        const state = this.primaryRcState();
        if (!shouldAttemptRcRestore(state)) {
          this.log.info("rc_restore_skipped_login_required", { auto: false });
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, reason: "login-required" }));
          return;
        }
        // Authed, but the login itself can never drive RC (api-key/setup-token — see agentStates()'s
        // rcCapable comment): restoring would just spin forever waiting for a session URL that Claude
        // refuses to print. Tell the caller so it can offer the real fix (sign in with a subscription)
        // instead of reporting a false ok:true.
        if (this.agentAuthMode() === "api-key" || this.agentAuthMode() === "setup-token") {
          this.log.info("rc_restore_skipped_rc_incapable", { auto: false, agentAuth: this.agentAuthMode() });
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, reason: "rc-incapable" }));
          return;
        }
        // Claude read "Remote Control disabled by your organization's policy" when it STARTED; once an
        // Owner turns it on, typing /remote-control again only repeats the refusal. Restart Claude (it
        // resumes the conversation with --continue and re-reads the policy) — a new user's pod, 2026-10-17.
        const w = this.windowForAgent(this.credential?.agent ?? "claude-code");
        if (this.rcOrgDisabled && w != null && this.agentCommandFor) {
          this.rcOrgDisabled = false;
          execFile(
            "tmux",
            ["respawn-pane", "-k", "-t", `${this.session.sessionName}:${w}`, this.agentCommandFor(this.credential?.agent ?? "claude-code")],
            { uid: this.tmuxUid, gid: this.tmuxGid },
            () => {},
          );
          this.log.info("rc_restore_restart_for_org_policy", {});
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, rcState: "recovering", restarted: true }));
          return;
        }
        this.pendingRcRestore = true;
        this.rcRestore = { attempts: 0, lastAt: 0, surfaced: false };
        this.reenableRemoteControl(0);
        this.log.info("rc_restore_requested", {});
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, rcState: this.primaryRcState() }));
        return;
      }
      // The sanctioned dev-server lifecycle (`podway dev restart|stop|start`) — restart without
      // fighting the watchdog, and reload secrets in one command (a fresh login shell re-sources
      // them). The answer to the first10 supervisor fight.
      if (req.method === "POST" && req.url === "/dev") {
        void (async () => {
          try {
            const body = await readBounded(req, 8192);
            const action = String((JSON.parse(body || "{}") as { action?: string }).action ?? "");
            const result = await this.devControl(action);
            res.writeHead(result.ok ? 200 : 400, { "Content-Type": "application/json" });
            res.end(JSON.stringify(result));
          } catch (e) {
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: e instanceof Error ? e.message : "dev control failed" }));
          }
        })();
        return;
      }
      // Restart/stop/start one `podway startup` process by slug — the race-free reload the CLI
      // lacked (afisha-ops couldn't reload without a whole-pod restart). Same handler shape as /dev.
      if (req.method === "POST" && req.url === "/startup") {
        void (async () => {
          try {
            const body = await readBounded(req, 8192);
            const parsed = JSON.parse(body || "{}") as { action?: string; slug?: string };
            const result = await this.startupControl(String(parsed.slug ?? ""), String(parsed.action ?? ""));
            res.writeHead(result.ok ? 200 : 400, { "Content-Type": "application/json" });
            res.end(JSON.stringify(result));
          } catch (e) {
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: e instanceof Error ? e.message : "startup control failed" }));
          }
        })();
        return;
      }
      // Live supervised-dev-server state, so `podway dev`/`podway startup list` can SHOW that the
      // dev server is managed + its restart policy — the visibility first10 never had.
      if (req.method === "GET" && req.url === "/dev") {
        void (async () => {
          const state = await this.devState();
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(state));
        })();
        return;
      }
      // Secrets the agent has asked the owner for (names + reason only, never values),
      // so the pod dashboard can render them as inputs to fill.
      if (req.method === "GET" && req.url === "/secret-requests") {
        const path = SECRET_REQUESTS_PATH;
        const secretsEnv = process.env.PODWAY_SECRETS_ENV ?? "/etc/podway/secrets.env";
        // Hide a request the instant its secret is set, so filling it in the dashboard
        // makes the ask disappear with no explicit dismiss step.
        const requests = openRequests(path, secretsEnv);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ requests }));
        return;
      }
      if (req.method === "POST" && req.url === "/secret-request") {
        void (async () => {
          const path = SECRET_REQUESTS_PATH;
          try {
            const body = await readBounded(req, 8192);
            const { key, description } = JSON.parse(body || "{}") as { key?: unknown; description?: unknown };
            if (typeof key !== "string") {
              res.writeHead(400, { "Content-Type": "application/json" });
              return res.end(JSON.stringify({ ok: false, error: "key required" }));
            }
            const requests = addRequest(path, key, typeof description === "string" ? description : "", new Date().toISOString(), this.tmuxUid, this.tmuxGid);
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true, requests }));
          } catch (e) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: e instanceof Error ? e.message : "bad request" }));
          }
        })();
        return;
      }
      // Once a request is satisfied (or withdrawn), the web app drops it.
      if (req.method === "DELETE" && (req.url ?? "").startsWith("/secret-request/")) {
        const path = SECRET_REQUESTS_PATH;
        const key = decodeURIComponent((req.url ?? "").slice("/secret-request/".length));
        try {
          removeRequest(path, key, this.tmuxUid, this.tmuxGid);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
        } catch {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true })); // idempotent
        }
        return;
      }
      // GitHub connection for private-repo clones (gh-auth.ts). The web app runs
      // the OAuth device flow and POSTs only the final token here.
      if (req.url === "/gh/status") {
        githubStatus()
          .then((s) => {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify(s));
          })
          .catch(() => {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ connected: false, login: null }));
          });
        return;
      }
      if (req.method === "DELETE" && req.url === "/gh/token") {
        clearGithubToken()
          .then(() => {
            this.log.info("gh_disconnected");
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true }));
          })
          .catch((e: unknown) => {
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({ ok: false, error: e instanceof Error ? e.message : "gh logout failed" }),
            );
          });
        return;
      }
      if (req.method === "POST" && req.url === "/gh/token") {
        let body = "";
        req.on("data", (c) => {
          body += c;
          if (body.length > 8192) req.destroy(); // a token is small; cap the read
        });
        req.on("end", () => {
          let token: unknown;
          try {
            token = JSON.parse(body || "{}").token;
          } catch {
            res.writeHead(400, { "Content-Type": "application/json" });
            return res.end(JSON.stringify({ ok: false, error: "invalid body" }));
          }
          if (typeof token !== "string" || !token) {
            res.writeHead(400, { "Content-Type": "application/json" });
            return res.end(JSON.stringify({ ok: false, error: "missing token" }));
          }
          setGithubToken(token)
            .then(({ login }) => {
              this.log.info("gh_connected", { login });
              res.writeHead(200, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ ok: true, login }));
            })
            .catch((e: unknown) => {
              res.writeHead(500, { "Content-Type": "application/json" });
              res.end(
                JSON.stringify({ ok: false, error: e instanceof Error ? e.message : "gh login failed" }),
              );
            });
        });
        return;
      }
      // The authed user's repos, listed with the pod's OWN gh credentials — the token
      // never leaves the pod. Used by the cockpit's "add GitHub → choose repo" flow.
      if (req.url === "/gh/repos") {
        listRepos()
          .then((repos) => {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true, repos }));
          })
          .catch((e: unknown) => {
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({ ok: false, error: e instanceof Error ? e.message : "gh repo list failed" }),
            );
          });
        return;
      }
      // Clone a chosen repo into ~/work — only when empty (one pod = one repo).
      if (req.method === "POST" && req.url === "/gh/clone") {
        let body = "";
        req.on("data", (c) => {
          body += c;
          if (body.length > 8192) req.destroy();
        });
        req.on("end", () => {
          let repo: unknown;
          let force = false;
          try {
            const parsed = JSON.parse(body || "{}");
            repo = parsed.repo;
            force = parsed.force === true; // opt-in overwrite of a non-empty ~/work
          } catch {
            res.writeHead(400, { "Content-Type": "application/json" });
            return res.end(JSON.stringify({ ok: false, error: "invalid body" }));
          }
          if (typeof repo !== "string" || !repo) {
            res.writeHead(400, { "Content-Type": "application/json" });
            return res.end(JSON.stringify({ ok: false, error: "missing repo" }));
          }
          cloneRepo(repo, { force })
            .then((r) => {
              if (r.ok) {
                this.log.info("gh_repo_cloned", { repo, dest: r.dest, replaced: r.replaced });
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ ok: true, dest: r.dest }));
                void this.restartAgentForRepoSwitch(repo, r.replaced).catch((e) =>
                  this.log.warn("repo_switch_restart_failed", { repo, err: String(e) }),
                );
              } else {
                // 409 for a non-empty workspace: not an error, a refusal the UI explains.
                res.writeHead(r.reason === "not-empty" ? 409 : 400, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ ok: false, reason: r.reason }));
              }
            })
            .catch((e: unknown) => {
              res.writeHead(500, { "Content-Type": "application/json" });
              res.end(
                JSON.stringify({ ok: false, error: e instanceof Error ? e.message : "clone failed" }),
              );
            });
        });
        return;
      }
      // In-pod GitHub device login (self-host): the pod itself runs the OAuth device flow with
      // gh's own client, so no podway OAuth app is needed. start → returns the one-time code the
      // owner enters at github.com/login/device; poll → installs the token once authorized.
      if (req.method === "POST" && req.url === "/gh/login/start") {
        ghDeviceStart()
          .then((d) => {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true, ...d }));
          })
          .catch((e: unknown) => {
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: e instanceof Error ? e.message : "device start failed" }));
          });
        return;
      }
      if (req.method === "POST" && req.url === "/gh/login/poll") {
        let body = "";
        req.on("data", (c) => {
          body += c;
          if (body.length > 8192) req.destroy();
        });
        req.on("end", () => {
          let deviceCode: unknown;
          try {
            deviceCode = JSON.parse(body || "{}").deviceCode;
          } catch {
            res.writeHead(400, { "Content-Type": "application/json" });
            return res.end(JSON.stringify({ ok: false, error: "invalid body" }));
          }
          if (typeof deviceCode !== "string" || !deviceCode) {
            res.writeHead(400, { "Content-Type": "application/json" });
            return res.end(JSON.stringify({ ok: false, error: "missing deviceCode" }));
          }
          ghDevicePoll(deviceCode)
            .then((r) => {
              if (r.status === "connected") this.log.info("gh_connected", { login: r.login });
              res.writeHead(200, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ ok: true, ...r }));
            })
            .catch((e: unknown) => {
              res.writeHead(500, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ ok: false, error: e instanceof Error ? e.message : "device poll failed" }));
            });
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    // Cap inbound frames so a giant input.data can't exhaust memory / the PTY.
    this.wss = new WebSocketServer({ server: this.http, maxPayload: 1024 * 1024 });
    // Routed by path: /control is the GATEWAY's link (fetch memory, relay), anything
    // else is a terminal client. Same server, different conversations — and the
    // terminal path is untouched by this.
    this.wss.on("connection", (ws, req) => {
      if ((req.url ?? "").startsWith("/control")) this.onControlLink(ws);
      else if ((req.url ?? "").startsWith("/remote-signin")) this.onRemoteSignin(ws, req.url ?? "");
      else this.onConnection(ws);
    });
  }

  /**
   * A remote sign-in viewer (RFB over WebSocket, `/remote-signin?w=&h=&s=&tz=&lang=`; `?stop=1` ends it). Starts — or joins — the
   * on-demand pod browser and bridges this socket to its loopback VNC port. Claude only: Codex signs in
   * with a device code that already works from any network.
   */
  private onRemoteSignin(ws: WebSocket, url: string): void {
    if (!this.agentsOnPod().some((a) => a !== "codex")) return void ws.close(1008, "no claude agent");
    const q = new URL(url, "http://pod").searchParams;
    // The viewer's Close: end the pod browser now, not after the no-viewer grace period.
    if (q.get("stop") === "1") {
      this.remoteSignin.stop("closed-by-owner");
      return void ws.close(1000, "stopped");
    }
    this.remoteSignin.attach();
    let left = false;
    ws.once("close", () => {
      left = true;
      this.remoteSignin.detach();
    });
    this.remoteSignin
      .start(Number(q.get("w")), Number(q.get("h")), Number(q.get("s") ?? 1), { tz: q.get("tz"), lang: q.get("lang") })
      .then((port) => {
        if (!left) bridgeWsToTcp(ws, port);
      })
      .catch((e: unknown) => {
        this.log.warn("remote_signin_failed", { err: e instanceof Error ? e.message : String(e) });
        ws.close(1011, "pod browser did not start");
      });
  }

  /**
   * The gateway's control link. It dials US — the pod never initiates, so there is no
   * pod credential anywhere in this path. If a future change adds a token here, the
   * direction has been reversed by mistake.
   *
   * Buffered fetch outcomes are pushed on a short timer rather than on write, because
   * the CLI appends to a file directly and the server would otherwise have to watch
   * it. Cleared only after a successful send.
   */
  private onControlLink(ws: WebSocket): void {
    const planPath = process.env.PODWAY_FETCH_PLAN ?? "/etc/podway/fetch-memory.json";
    const statePath = process.env.PODWAY_RELAY_STATE ?? "/etc/podway/relay-state.json";
    const reportsPath =
      process.env.PODWAY_FETCH_REPORTS ?? "/home/dev/.podway-fetch-reports.jsonl";

    const deps: ControlDeps = {
      writePlan: (json) => writeFileSync(planPath, json),
      writeRelayState: (json) => writeFileSync(statePath, json),
      deliverRelayResult: (id, payload) => {
        const waiter = this.relayWaiters.get(id);
        if (!waiter) return false;
        this.relayWaiters.delete(id);
        waiter(payload);
        return true;
      },
      deliverPairCode: (id, payload) => {
        const waiter = this.pairWaiters.get(id);
        if (!waiter) return false;
        this.pairWaiters.delete(id);
        waiter(payload);
        return true;
      },
      deliverTunnelEvent: (id, event) => this.tunnelMux.handleEvent(id, event),
      send: (msg) => {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
      },
      log: (event, detail) => this.log.info(event, detail ?? {}),
    };
    // Expose this link's send for the relay rung; clear it when the socket goes.
    this.controlSend = (msg) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
    };

    // Announce this is a real control socket, FIRST thing. The gateway keeps the
    // connection only if it sees this — so a gateway that dials /control on an OLDER
    // pod-agent (which has no /control route and lands on the terminal handler) gets
    // no hello, backs off, and never mistakes a terminal for a control link.
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: "control-hello" }));

    ws.on("message", (data) => handleControlMessage(String(data), deps));

    const flush = () => {
      if (ws.readyState !== ws.OPEN) return;
      const reports = takeOutcomes(
        () => readFileSync(reportsPath, "utf8"),
        () => writeFileSync(reportsPath, ""),
      );
      if (reports.length > 0) ws.send(JSON.stringify({ type: "fetch-outcomes", reports }));
    };
    const timer = setInterval(flush, 5_000);
    flush();

    const onGone = () => {
      clearInterval(timer);
      if (this.controlSend) this.controlSend = null;
      // No control link → no tunnel. End every app connection now (fail closed) rather
      // than leaving sockets open against a relay that can no longer be reached.
      this.tunnelMux.reset();
    };
    ws.on("close", onGone);
    ws.on("error", onGone);
    this.log.info("control_link_open");
  }

  /** Current tmux windows as WindowInfo (docs/plans/multi-agent-plan.md, cheap-tabs).
   * The agent runs in the lowest-index window (the one the launcher created); tag it
   * with the agent id. Higher-index windows are user-opened shells (untagged). When we
   * add real per-agent slots, this becomes a window→agent registry lookup. */
  private async computeWindows(): Promise<WindowInfo[]> {
    const raw = await listWindows(this.session.sessionName, { uid: this.tmuxUid, gid: this.tmuxGid });
    if (raw.length === 0) return [];
    const agentIdx = raw[0].index; // lowest index = the PRIMARY agent's window
    this.agentWindowIndex = agentIdx; // cache for agentTarget()
    // Tag agent windows: the primary by position, ADDED agents by window NAME
    // (spawnAgentWindow names them after the agent id). Without the name check an
    // added agent's tab showed the raw id ("claude-code"), not its label.
    const isAgentName = (n: string): n is (typeof AGENT_IDS)[number] =>
      (AGENT_IDS as readonly string[]).includes(n);
    return raw.map((w) => ({
      index: w.index,
      name: w.name,
      active: w.active,
      ...(w.index === agentIdx && this.credential
        ? { agent: this.credential.agent }
        : isAgentName(w.name)
          ? { agent: w.name }
          : {}),
    }));
  }

  /** Every agent this pod SHOULD host: the spec's declaration, the primary, and
   * anything currently running. Spec-first on purpose — a declared agent whose
   * window has died must still appear here, or the watchdog can't see it missing
   * and the cockpit can't say "not running". */
  private agentsOnPod(): string[] {
    const ids = new Set<string>(this.declaredAgents);
    if (this.credential) ids.add(this.credential.agent);
    for (const w of this.lastWindows) if (w.agent) ids.add(w.agent);
    return [...ids];
  }

  private codexOnPod(): boolean {
    return this.agentsOnPod().includes("codex");
  }

  /**
   * The watchdog: compare what the pod IS running against what its spec says it
   * should, and repair the difference — capped, backed off, and always logged.
   *
   * Ordered deliberately. The session is checked first because every other repair
   * is meaningless without it, and an agent window can't be assessed while the
   * server that hosts it is gone.
   */
  private async watchdog(): Promise<void> {
    // 1. The session. Verified on a live pod (2026-07-29): when the tmux server
    //    dies the PTY child dies with it, the pod-agent PROCESS survives, so
    //    systemd's restart policy never fires and /healthz reports ready:false
    //    forever. Recovery is to re-run the BOOT path, which is the sequence
    //    measured to restore a pod completely (session + every agent from
    //    spec.agents) — so we exit and let the service manager do exactly that,
    //    rather than maintain a second, unproven in-process rebuild.
    if (!this.session.isAlive) {
      if (this.tryRepair("session", "session_dead")) {
        this.log.error("watchdog_session_restart", { session: this.session.sessionName });
        // Give the log a beat to flush, then let the supervisor restart us.
        this.exitTimer = setTimeout(() => this.exitForRestart(), 250);
      }
      return; // nothing else is assessable without a session
    }

    // 2. One window per declared agent. A missing window is the failure that
    //    started this work: an update dropped an added agent and nothing noticed.
    for (const id of this.agentsOnPod()) {
      if (this.windowForAgent(id) != null) continue;
      if (!this.agentCommandFor) continue;
      if (!this.agentWanted(id)) {
        // Nobody connected it: its closed window is no fault. Put the plain shell back, without a repair record.
        this.signins.delete(id);
        this.loginAttempts.delete(id);
        void spawnAgentWindow(this.session.sessionName, id, this.agentCommandFor(id), { uid: this.tmuxUid, gid: this.tmuxGid }).catch(() => undefined);
        continue;
      }
      // Attribute the respawn to out-of-memory if a kill was seen just before the agent
      // vanished — the reliable OOM signal, vs matching the kill's pid.
      const cause = this.oomWatcher.sawOomSince(90_000) ? "oom" : undefined;
      if (!this.tryRepair(id, "window_missing", cause)) continue;
      this.log.warn("watchdog_respawn_window", { agent: id, cause });
      void spawnAgentWindow(this.session.sessionName, id, this.agentCommandFor(id), {
        uid: this.tmuxUid,
        gid: this.tmuxGid,
      })
        .then((w) => this.log.info("watchdog_respawned", { agent: id, window: w }))
        .catch((e) => this.log.warn("watchdog_respawn_failed", { agent: id, err: String(e) }));
    }

    // 3. The pod's long-running non-agent processes (dev server + `podway startup`
    //    commands). init.sh nohup-launches them at boot only, so an OOM kill mid-run
    //    left them dead until the next reboot — the "detected but not recovered" gap.
    //    Same repair policy, same OOM attribution; the repair reaches the owner as a
    //    pod_repaired event with target `startup:<slug>`.
    await this.superviseStartupProcesses();
  }

  /** Watchdog step 3: restart what DIED among the declared long-running processes.
   * Never starts what never ran (boot owns first launch — pidfile absent = not ours),
   * never resurrects removed/disabled entries (the declaration is re-read each pass). */
  private async superviseStartupProcesses(): Promise<void> {
    const home = "/home/dev";
    const work = "/home/dev/work";
    const procs = [devServerProcess(home, work), ...declaredStartupProcesses(home, work)].filter(
      (p): p is StartupProcess => p != null,
    );
    const now = Date.now();
    for (const p of procs) {
      if (pidfileState(p.pidfile) !== "dead") {
        // It's running again — if it had been marked capped/gave-up, it RECOVERED (via a spaced
        // recovery respawn, a `podway startup restart`, or coming back on its own). Clear the flags
        // so healthz/doctor stop reporting a dead proc that is actually alive. A portless proc has
        // no serve-check to do this otherwise, which is how a recovered afisha-ops would still show
        // as [critical] "gave up" forever.
        const alive = `startup:${p.slug}`;
        this.finishedTargets.delete(alive);
        this.failingEpisodes.alive(alive, now);
        if (this.cappedTargets.delete(alive)) {
          this.repairs.delete(alive);
          this.failedServes.delete(alive);
          this.appendStartupLog(p, `[podway] ${p.slug} is running again ✓`);
        }
        continue;
      }
      // TRUCE: an intentional restart/stop (`podway dev …`) holds a pause sentinel — never race
      // to respawn what the agent deliberately killed. This is the fix for the supervisor↔agent
      // fight that drove first10 into hard-kills that corrupted `.next` (2026-08-11).
      if (isSupervisionPaused(pausePath(p.slug), now)) continue;
      // The dev server may be running by hand (a tmux `pnpm dev`) without our pidfile —
      // binding :3000 twice would break the working copy, so probe before respawning.
      if (p.probePort && (await this.portAnswers(p.probePort))) continue;

      const target = `startup:${p.slug}`;
      if (finishedCleanly(p, this.lastExit.get(target))) {
        if (!this.finishedTargets.has(target)) {
          this.finishedTargets.add(target);
          this.failingEpisodes.forget(target);
          this.cappedTargets.delete(target);
          this.repairs.delete(target);
          this.appendStartupLog(p, `[podway] ${p.slug} finished (exit 0) — not restarted. Start it again with 'podway startup restart ${p.slug}'.`);
          this.log.info("startup_finished", { slug: p.slug });
        }
        continue;
      }
      const history = pruneHistory(this.repairs.get(target) ?? [], now);
      const cause = this.oomWatcher.sawOomSince(90_000) ? "oom" : undefined;
      this.failingEpisodes.dead(target);

      // Capped: back off the tight loop, but NEVER give up permanently — EVERY supervised target
      // (not just the dev server) gets a spaced-out recovery attempt so an unattended pod heals
      // itself instead of staying dead until a reboot. (Before: recovery was gated to `dev-server`,
      // so a crash-looped `startup` proc like afisha-ops was marked "gave up" forever — the pod
      // couldn't revive itself and `doctor --fix` could only say "restart the pod".)
      let recovery = false;
      if (isCapped(history, now)) {
        if (recoveryDue(history, now)) {
          recovery = true;
          history.push({ at: now, ok: false }); // advance the cooldown so we retry ~every 10m, not every tick
          this.repairs.set(target, history);
        } else {
          // Surface the backing-off state ONCE (it's still capped this cooldown window), but it is
          // NOT terminal — a recovery attempt fires once recoveryDue() passes.
          if (!this.cappedTargets.has(target)) {
            this.cappedTargets.add(target);
            this.log.error("watchdog_gave_up", { target, reason: "process_dead" });
            this.appendStartupLog(p, `[podway] ${p.slug} kept failing — backing off; podway retries it automatically. Force it now with 'podway startup restart ${p.slug}'.`);
            this.failingEpisodes.failed(target, now);
            // An agent-added job is the agent's bug, not podway's: no platform bug report (the agent is
            // told by one pod message instead — control-plane agent-job-notice). The dev server still reports.
            if (reportsStartupFailure(p.slug))
              void this.autoReport(`startup:${p.slug}`, "startup", `startup entry '${p.slug}' keeps failing`, "");
          }
          continue;
        }
      } else if (!this.tryRepair(target, "process_dead", cause)) {
        continue; // backing off
      }

      // On a recovery attempt the tight crash-loop is often EADDRINUSE from an incompletely-killed
      // survivor still holding the port. Free it BEFORE respawning so the fresh instance can bind —
      // otherwise the recovery just re-crashes and re-caps (the afisha-ops failure mode).
      if (recovery) this.killCommandOrphans(p);

      // Corrupted-.next recovery: a Next dev server that came up but never served is almost always
      // a poisoned build cache (a hard kill mid-build). Wipe it before respawning. Recovery
      // attempts of the dev server always clean, since by then the cache is the prime suspect.
      const failed = this.failedServes.get(target) ?? 0;
      if (shouldCleanNextCache(p, failed, recovery)) this.cleanNextCache(p);

      // A line the AGENT can actually see (first10 saw ZERO signal a supervisor existed).
      this.appendStartupLog(
        p,
        `[podway] ${p.slug} not running — restarting${recovery ? " (recovery)" : ""}${cause ? ` [${cause}]` : ""}${failed ? ` (${failed} prior failed-to-serve)` : ""}`,
      );
      this.log.warn("watchdog_respawn_startup", { slug: p.slug, cause, recovery });
      try {
        const pid = respawnStartupProcess(p, { uid: this.tmuxUid, gid: this.tmuxGid, home, onExit: this.recordExit(p.slug) });
        this.log.info("watchdog_respawned_startup", { slug: p.slug, pid, recovery });
        // Outcome-based cap: verify it actually SERVES. A serve clears the slate; a came-up-but-
        // -dead respawn counts as a failed serve (feeding .next recovery + the cap).
        if (p.probePort) this.scheduleServeCheck(target, p);
      } catch (e) {
        this.log.warn("watchdog_respawn_startup_failed", { slug: p.slug, err: String(e) });
      }
    }
  }

  /** After a respawn, confirm the process actually answers on its probe port. Serving clears the
   * repair slate (a healthy restart never accrues toward the cap); not serving counts as a failed
   * serve, which drives `.next` recovery and, once the cap is hit, self-heal. */
  private scheduleServeCheck(target: string, p: StartupProcess): void {
    if (!p.probePort || this.serveCheckPending.has(target)) return;
    this.serveCheckPending.add(target);
    const timer = setTimeout(() => {
      void (async () => {
        this.serveCheckPending.delete(target);
        const serving = await this.portAnswers(p.probePort!);
        if (serving) {
          this.repairs.delete(target);
          this.cappedTargets.delete(target);
          this.failedServes.delete(target);
          this.appendStartupLog(p, `[podway] ${p.slug} is serving again ✓`);
        } else {
          const n = (this.failedServes.get(target) ?? 0) + 1;
          this.failedServes.set(target, n);
          this.appendStartupLog(p, `[podway] ${p.slug} came up but isn't serving yet (${n})`);
        }
      })();
    }, 12_000);
    if (typeof timer.unref === "function") timer.unref();
  }

  /** Wipe a Next.js build cache that a hard kill mid-build likely corrupted. Best-effort and
   * dev-server-scoped; never touches anything outside the workspace's `.next`. */
  private cleanNextCache(p: StartupProcess): void {
    const dir = nextCacheDir(p.cwd);
    try {
      rmSync(dir, { recursive: true, force: true });
      this.appendStartupLog(p, `[podway] wiped ${dir} (recovering a corrupted build cache)`);
      this.log.info("watchdog_next_cache_wiped", { slug: p.slug });
    } catch (e) {
      this.log.warn("watchdog_next_cache_wipe_failed", { slug: p.slug, err: String(e) });
    }
  }

  /** Append one human-readable line to a supervised process's own logfile, so the agent tailing
   * it sees what the supervisor did — the visibility first10 was missing. Best-effort. */
  private appendStartupLog(p: StartupProcess, line: string): void {
    try {
      // Timestamped: without it a boot-time start was indistinguishable from a stale line (makore.app).
      appendFileSync(p.logfile, `${new Date().toISOString()} ${line}\n`);
    } catch {
      /* logfile not writable yet — non-fatal */
    }
  }

  /** Hold a target paused so the watchdog won't respawn it during an intentional op. TTL-bounded
   * so a crash mid-op can never disable recovery forever (see isSupervisionPaused). */
  private pauseSupervision(pausefile: string, ttlMs: number): void {
    try {
      mkdirOwned(SUPERVISE_PAUSE_DIR, this.tmuxUid, this.tmuxGid);
      writeFileSync(pausefile, String(Date.now() + ttlMs));
    } catch {
      /* best-effort — a missed pause just means the loop's own guards apply */
    }
  }

  private resumeSupervision(pausefile: string): void {
    try {
      rmSync(pausefile, { force: true });
    } catch {
      /* it'll expire on its own */
    }
  }

  /** Kill ORPHAN survivors of a supervised process before a (re)spawn — the fix for the EADDRINUSE
   * crash-loop. When a prior generation was killed incompletely (a missed pid) or the pod-agent
   * lost the pidfile, an old instance can keep holding the port; every respawn then dies EADDRINUSE
   * and eventually trips the cap. We find any process still running THIS proc's exact command
   * (`pgrep -f <command>`) and SIGKILL its group so the fresh spawn can bind. Scoped to the proc's
   * specific command string and called only on an intentional restart or a recovery respawn, so a
   * healthy unrelated process is never touched. Best-effort. */
  private killCommandOrphans(p: StartupProcess): number {
    let killed = 0;
    try {
      const out = execFileSync("pgrep", ["-f", "--", p.command], {
        encoding: "utf8",
        timeout: 4000,
      }).trim();
      const self = process.pid;
      for (const line of out.split("\n")) {
        const pid = Number.parseInt(line.trim(), 10);
        if (!Number.isFinite(pid) || pid <= 1 || pid === self) continue;
        try {
          process.kill(-pid, "SIGKILL");
        } catch {
          try {
            process.kill(pid, "SIGKILL");
          } catch {
            /* already gone */
          }
        }
        killed++;
      }
      if (killed)
        this.appendStartupLog(p, `[podway] cleared ${killed} stale '${p.slug}' process(es) holding the port before restart`);
    } catch {
      /* pgrep exit 1 (no match) or unavailable — nothing to clear */
    }
    // Port-anchored mop-up: pgrep matches the COMMAND string, but the real server is often a
    // grandchild whose cmdline (`node …`) doesn't contain it. If a port is declared, SIGKILL whatever
    // still listens on it so the fresh spawn can bind. Best-effort/immediate here; stopProcess owns
    // the graceful TERM-then-wait path for a restart.
    if (p.probePort) {
      for (const pid of this.listeningPids(p.probePort)) {
        try {
          process.kill(-pid, "SIGKILL");
        } catch {
          try {
            process.kill(pid, "SIGKILL");
          } catch {
            /* already gone */
          }
        }
        killed++;
      }
    }
    return killed;
  }

  /** Stop a supervised process gracefully (dev server OR a `podway startup` proc — same pidfile
   * contract). respawnStartupProcess launches DETACHED (a new process-group leader), so signalling
   * the GROUP (`-pid`) takes down the command AND its children together; fall back to the bare pid
   * for a process not started as a leader. SIGTERM, then SIGKILL if it won't go within ~5s. */
  /** Every descendant pid of `root` (children, grandchildren, …), by walking `pgrep -P`. Captured so a
   * stop can reap a whole process TREE — the port-binding leaf is often a grandchild that escaped the
   * tracked pid's process group, which a group-kill alone would miss. */
  private descendantPids(root: number): number[] {
    return collectDescendants(root, (pid) => {
      try {
        const out = execFileSync("pgrep", ["-P", String(pid)], { encoding: "utf8", timeout: 4000 }).trim();
        if (!out) return [];
        return out
          .split("\n")
          .map((l) => Number.parseInt(l.trim(), 10))
          .filter((n) => Number.isFinite(n) && n !== process.pid);
      } catch {
        return []; // pgrep exit 1 = no children of this pid
      }
    });
  }

  private async stopProcess(p: StartupProcess): Promise<void> {
    let pid = 0;
    try {
      pid = Number.parseInt(readFileSync(p.pidfile, "utf8").trim(), 10);
    } catch {
      pid = 0;
    }
    if (Number.isFinite(pid) && pid > 1) {
      // Capture the descendant TREE while the parent is still alive — once it dies its children
      // reparent to init and the parent→child link is lost. The process that actually binds the port
      // is often a grandchild that ESCAPED the tracked pid's process group (a wrapper or `next start`
      // that starts its own session), so a group-kill alone misses it and leaves an EADDRINUSE orphan
      // (afisha-crawler restart racing on :3000, 2026-08-26). Reaping the whole tree frees the port
      // even with no `--port` declared. SIGTERM the lot, wait ~5s, SIGKILL survivors.
      const all = [pid, ...this.descendantPids(pid)];
      const alive1 = (x: number): boolean => {
        try {
          process.kill(x, 0);
          return true;
        } catch {
          return false;
        }
      };
      const anyAlive = (): boolean => all.some(alive1);
      const sig = (x: number, s: NodeJS.Signals): void => {
        // Signal the group (reaps same-group children) AND the bare pid (reaps an escaped leaf).
        try {
          process.kill(-x, s);
        } catch {
          /* not a group leader */
        }
        try {
          process.kill(x, s);
        } catch {
          /* already gone */
        }
      };
      for (const x of all) sig(x, "SIGTERM");
      for (let i = 0; i < 25 && anyAlive(); i++) await new Promise((r) => setTimeout(r, 200));
      if (anyAlive()) for (const x of all) sig(x, "SIGKILL");
    }
    // Belt-and-suspenders when the port is declared: kill whatever STILL holds it and WAIT for it to
    // free (a holder the tree walk couldn't reach — e.g. a fully daemonized double-fork).
    if (p.probePort) await this.killPortHolders(p.probePort);
  }

  /** Pids currently LISTENING on a local TCP port (via `ss`), excluding ourselves. Empty when `ss`
   * is unavailable or nothing is bound. */
  private listeningPids(port: number): number[] {
    try {
      const out = execFileSync("ss", ["-H", "-ltnp", `sport = :${port}`], {
        encoding: "utf8",
        timeout: 3000,
      });
      // Only the pod user's processes: never a root-owned holder such as Docker's docker-proxy.
      return parseListeningPids(out).filter((pid) => pid !== process.pid && isPodUserPid(pid));
    } catch {
      return [];
    }
  }

  /** Free a TCP port: SIGTERM whoever listens on it (group + bare), wait ~5s, then SIGKILL any
   * survivor, and wait briefly for the socket to release. Returns how many holders we signalled.
   * Anchored to the PORT, not a pid — so it reaches an orphan the pidfile/command tracking lost. */
  private async killPortHolders(port: number): Promise<number> {
    const holders = this.listeningPids(port);
    if (holders.length === 0) return 0;
    const signalAll = (pids: number[], sig: NodeJS.Signals): void => {
      for (const pid of pids) {
        try {
          process.kill(-pid, sig);
        } catch {
          try {
            process.kill(pid, sig);
          } catch {
            /* already gone */
          }
        }
      }
    };
    signalAll(holders, "SIGTERM");
    for (let i = 0; i < 25 && this.listeningPids(port).length > 0; i++) {
      await new Promise((r) => setTimeout(r, 200));
    }
    const survivors = this.listeningPids(port);
    if (survivors.length > 0) {
      signalAll(survivors, "SIGKILL");
      for (let i = 0; i < 10 && this.listeningPids(port).length > 0; i++) {
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    return holders.length;
  }

  /**
   * Agent-facing dev-server lifecycle — the sanctioned alternative to hand-killing. `restart`
   * stops cleanly and relaunches through a fresh login shell, which RE-SOURCES the pod's secrets:
   * the one-command fix for "the gate is open because a secret was added after the server booted".
   * Every action pauses supervision for the swap, so the watchdog never races the restart, and
   * resets the repair cap so a healthy restart starts clean.
   */
  async devControl(action: string): Promise<{ ok: boolean; action: string; message: string }> {
    const home = "/home/dev";
    const work = "/home/dev/work";
    const p = devServerProcess(home, work);
    if (!p) return { ok: false, action, message: "this workspace has no `dev` script — nothing to manage" };
    const target = `startup:${p.slug}`;
    const pause = pausePath(p.slug);
    const clearState = (): void => {
      this.repairs.delete(target);
      this.cappedTargets.delete(target);
      this.failedServes.delete(target);
    };
    // Spawn AFTER clearing any survivor of this command — the fix for "my kill missed a pid, the
    // old instance still holds the port, the new one crashes EADDRINUSE". The group-stop takes the
    // tracked pid; killCommandOrphans mops up any earlier generation that leaked.
    const spawn = (): number => {
      this.killCommandOrphans(p);
      return respawnStartupProcess(p, { uid: this.tmuxUid, gid: this.tmuxGid, home, onExit: this.recordExit(p.slug) });
    };
    switch (action) {
      case "stop": {
        this.pauseSupervision(pause, 60_000);
        await this.stopProcess(p);
        try {
          rmSync(p.pidfile, { force: true }); // removed pidfile = intentionally stopped; the watchdog won't restart it
        } catch {
          /* nothing to remove */
        }
        clearState();
        this.resumeSupervision(pause);
        this.appendStartupLog(p, "[podway] dev server stopped by 'podway dev stop'");
        return { ok: true, action, message: "dev server stopped — it won't be restarted until you run `podway dev start`" };
      }
      case "start": {
        if (await this.portAnswers(p.probePort ?? 3000)) {
          return { ok: true, action, message: "already serving on :3000 (nothing to do)" };
        }
        this.pauseSupervision(pause, 60_000);
        const pid = spawn();
        clearState();
        this.resumeSupervision(pause);
        this.scheduleServeCheck(target, p);
        this.appendStartupLog(p, `[podway] dev server started by 'podway dev start' (pid ${pid})`);
        return { ok: true, action, message: `dev server starting (pid ${pid}) — it re-sources secrets on launch. Tail ~/.podway-dev.log.` };
      }
      case "restart": {
        this.pauseSupervision(pause, 60_000);
        await this.stopProcess(p);
        const pid = spawn();
        clearState();
        this.resumeSupervision(pause);
        this.scheduleServeCheck(target, p);
        this.appendStartupLog(p, `[podway] dev server restarted by 'podway dev restart' (pid ${pid})`);
        return { ok: true, action, message: `dev server restarting (pid ${pid}) — secrets reloaded from the pod env. Tail ~/.podway-dev.log.` };
      }
      default:
        return { ok: false, action, message: "unknown action — use restart | stop | start" };
    }
  }

  /**
   * Agent-facing lifecycle for a `podway startup` process (afisha-ops, a worker, …) — the sanctioned
   * alternative to hand-killing one, which races the watchdog. Same pause→swap→resume contract as
   * devControl: `restart` stops it cleanly and relaunches via a fresh login shell (respawnStartupProcess
   * → `bash -lc`), so it picks up NEW CODE and re-sourced secrets. `stop` is session-only (the entry
   * stays registered; the next boot relaunches it — use `podway startup remove` to unregister). `start`
   * launches a registered proc that isn't running yet (e.g. right after `startup add`).
   */
  /**
   * Forget give-up state for startup commands that are no longer DECLARED.
   *
   * `podway startup remove <slug>` edits `startup.json` directly and never tells this process, so a
   * slug the watchdog had capped stayed in `cappedTargets` forever — and the cockpit kept showing
   * "'<slug>' keeps failing to start" for a command that no longer exists, with fix advice
   * (`startup restart`, `doctor --fix`) that cannot work because there is nothing left to restart.
   * Observed on podway `dev` 2026-08-29: `dashboard-concepts` removed, error still displayed.
   *
   * Same shape as the orphaned RC-off marker: durable state outliving the thing it describes, with
   * nothing reconciling the two. Reconcile from the declaration, which is the source of truth.
   */
  /** `startup:<slug>` → the absolute directory its command `cd`s into that no longer exists. Lets
   * health say "its folder is gone" (with a fix that works) instead of "it keeps failing" (with two
   * that cannot). Only reports a directory it is SURE about — see `leadingCdPath`. */
  private startupMissingDirs(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const p of declaredStartupProcesses("/home/dev", "/home/dev/work")) {
      const dir = leadingCdPath(p.command);
      if (dir && !existsSync(dir)) out[`startup:${p.slug}`] = dir;
    }
    return out;
  }

  private pruneUndeclaredStartupTargets(): void {
    const declared = new Set(
      declaredStartupProcesses("/home/dev", "/home/dev/work").map((p) => `startup:${p.slug}`),
    );
    for (const target of [...this.cappedTargets]) {
      // dev-server is supervised WITHOUT a startup.json entry — it is never "undeclared".
      if (!target.startsWith("startup:") || target === "startup:dev-server") continue;
      if (declared.has(target)) continue;
      this.cappedTargets.delete(target);
      this.repairs.delete(target);
      this.failedServes.delete(target);
      this.failingEpisodes.forget(target);
      this.log.info("startup_target_undeclared_cleared", { target });
    }
    for (const target of Object.keys(this.failingEpisodes.snapshot()))
      if (target !== "startup:dev-server" && !declared.has(target)) this.failingEpisodes.forget(target);
  }

  async startupControl(
    slug: string,
    action: string,
  ): Promise<{ ok: boolean; action: string; slug: string; message: string }> {
    // Serialize commands per slug: an overlapping stop/start/restart is what let ~6 competing procs
    // spawn and crash-loop on the port (afisha-crawler, 2026-08-26). Refuse the second rather than race.
    if (this.startupInFlight.has(slug))
      return { ok: false, action, slug, message: `another '${slug}' startup command is still running — wait for it, then retry` };
    this.startupInFlight.add(slug);
    try {
    const home = "/home/dev";
    const work = "/home/dev/work";
    const procs = declaredStartupProcesses(home, work);
    const p = procs.find((x) => x.slug === slug);
    if (!p)
      return { ok: false, action, slug, message: `no startup command '${slug}' (see: podway startup list)` };
    const target = `startup:${p.slug}`;
    const pause = pausePath(p.slug);
    const logHint = `Tail ~/.podway/startup/${slug}.log`;
    const clearState = (): void => {
      this.repairs.delete(target);
      this.cappedTargets.delete(target);
      this.failedServes.delete(target);
    };
    // Spawn AFTER clearing any survivor of this command — the fix for "my kill missed a pid, the
    // old instance still holds the port, the new one crashes EADDRINUSE". The group-stop takes the
    // tracked pid; killCommandOrphans mops up any earlier generation that leaked.
    const spawn = (): number => {
      this.killCommandOrphans(p);
      return respawnStartupProcess(p, { uid: this.tmuxUid, gid: this.tmuxGid, home, onExit: this.recordExit(p.slug) });
    };
    switch (action) {
      case "stop": {
        this.pauseSupervision(pause, 60_000);
        await this.stopProcess(p);
        try {
          rmSync(p.pidfile, { force: true }); // removed pidfile = intentionally stopped; the watchdog won't respawn it
        } catch {
          /* nothing to remove */
        }
        clearState();
        this.resumeSupervision(pause);
        this.appendStartupLog(p, `[podway] '${slug}' stopped by 'podway startup stop'`);
        return {
          ok: true,
          action,
          slug,
          message: `stopped '${slug}' — it stays registered (the next boot relaunches it; 'podway startup start ${slug}' to run it now, 'podway startup remove ${slug}' to unregister)`,
        };
      }
      case "start": {
        if (pidfileState(p.pidfile) === "alive")
          return { ok: true, action, slug, message: `'${slug}' is already running (nothing to do)` };
        this.pauseSupervision(pause, 60_000);
        // A dead pidfile can still leave an orphan holding the declared port — free it (with the
        // graceful wait) before spawning so the new instance can bind.
        if (p.probePort) await this.killPortHolders(p.probePort);
        const pid = spawn();
        clearState();
        this.resumeSupervision(pause);
        this.appendStartupLog(p, `[podway] '${slug}' started by 'podway startup start' (pid ${pid})`);
        return { ok: true, action, slug, message: `'${slug}' starting (pid ${pid}) — fresh code + re-sourced secrets. ${logHint}` };
      }
      case "restart": {
        this.pauseSupervision(pause, 60_000);
        await this.stopProcess(p); // stops the tracked pid AND frees the declared port (waits for it)
        const pid = spawn();
        clearState();
        this.resumeSupervision(pause);
        this.appendStartupLog(p, `[podway] '${slug}' restarted by 'podway startup restart' (pid ${pid})`);
        return { ok: true, action, slug, message: `'${slug}' restarting (pid ${pid}) — fresh code + re-sourced secrets. ${logHint}` };
      }
      default:
        return { ok: false, action, slug, message: "unknown action — use restart | stop | start" };
    }
    } finally {
      this.startupInFlight.delete(slug);
    }
  }

  /** Live supervised-dev-server state for `podway dev` / `podway startup list`. */
  async devState(): Promise<{
    present: boolean;
    serving: boolean;
    pid: number | null;
    capped: boolean;
    paused: boolean;
    failedServes: number;
    attempts: number;
  }> {
    const home = "/home/dev";
    const work = "/home/dev/work";
    const p = devServerProcess(home, work);
    if (!p) return { present: false, serving: false, pid: null, capped: false, paused: false, failedServes: 0, attempts: 0 };
    const now = Date.now();
    const target = `startup:${p.slug}`;
    const history = pruneHistory(this.repairs.get(target) ?? [], now);
    let pid: number | null = null;
    try {
      const n = Number.parseInt(readFileSync(p.pidfile, "utf8").trim(), 10);
      if (Number.isFinite(n) && n > 1) pid = n;
    } catch {
      /* no pidfile */
    }
    return {
      present: true,
      serving: await this.portAnswers(p.probePort ?? 3000),
      pid,
      capped: isCapped(history, now),
      paused: isSupervisionPaused(pausePath(p.slug), now),
      failedServes: this.failedServes.get(target) ?? 0,
      attempts: history.length,
    };
  }

  private async portAnswers(port: number): Promise<boolean> {
    try {
      const ctl = AbortSignal.timeout(1_000);
      await fetch(`http://127.0.0.1:${port}/`, { signal: ctl });
      return true; // any HTTP answer (even 500) means something is bound
    } catch {
      return false;
    }
  }

  /**
   * Record an attempt and say whether it may proceed. Returns false when the
   * target is backing off (temporary) or capped (final, and reported once).
   */
  private tryRepair(target: string, reason: string, cause?: string): boolean {
    const now = Date.now();
    const history = pruneHistory(this.repairs.get(target) ?? [], now);
    const decision = shouldRepair(history, now);
    if (!decision.allow) {
      if (decision.reason === "capped" && !this.cappedTargets.has(target)) {
        this.cappedTargets.add(target);
        this.log.error("watchdog_gave_up", { target, reason });
      }
      this.repairs.set(target, history);
      return false;
    }
    history.push({ at: now, ok: true });
    this.repairs.set(target, history);
    this.cappedTargets.delete(target);
    this.recentRepairs.push({ target, reason, at: new Date(now).toISOString(), ...(cause ? { cause } : {}) });
    if (this.recentRepairs.length > 20) this.recentRepairs.shift();
    this.log.info("watchdog_repair", { target, reason, remaining: decision.remaining - 1 });
    return true;
  }

  /** Classify the CURRENT `rcState` for the primary Claude agent — the SAME input assembly
   * `agentStates()` builds for its `isPrimaryClaude` branch (live gate/auth-failure/recovery-budget
   * signals cached from `failStateWatchdog`'s last tick), extracted so `reenableRemoteControl` and the
   * `/agent/rc-restore` handler can gate on the identical classification `/healthz` reports, rather
   * than a second hand-assembled opinion drifting from it. Returns `"unknown"` when there is no
   * primary credential or the primary is codex (codex's RC never goes through this pane-based
   * classifier — see agentStates()'s own comment on that split) since those callers only ever care
   * about the greeter-driven Claude RC path this classification exists for. */
  /** The pod's display name, read FRESH from the on-pod spec on each call. A dashboard rename writes
   * the new name into /etc/podway/pod-spec.json (patchPodSpec), but this.displayName is captured at
   * boot — so without re-reading, a rename never reaches the Codex device name (or the healthz
   * deviceName) until the pod-agent restarts (velsa: test:1 paired as the stale "podbay-dev-test1"
   * while renamed to "test:1", 2026-08-31). Falls back to the boot-time name, then the hostname. */
  private freshDisplayName(): string {
    try {
      const n = podNameFromSpec(readFileSync("/etc/podway/pod-spec.json", "utf8"));
      if (n) return n;
    } catch {
      // spec unreadable (early boot / odd fs) — fall back to the boot-time value below
    }
    return this.displayName || hostname();
  }

  private primaryRcState(): RcState {
    if (!this.credential || this.credential.agent === "codex") return "unknown";
    const id = this.credential.agent;
    const cred = credentialState(id, this.credPathFor(id));
    const hasSessionUrl = Boolean(this.agentSessionUrls.get(id) ?? this.lastSessionUrl);
    return classifyRcState({
      authed: cred.authed,
      loginExpired: cred.expired,
      liveAuthFailure: this.primaryNeedsReauth,
      gate: this.primaryGate,
      hasSessionUrl,
      recovering: this.pendingRcRestore && !this.rcRestore.surfaced && this.rcRestore.attempts < 3,
      recoveryGaveUp: this.rcRestore.surfaced,
      rcYielded: existsSync(CLAUDE_RC_OFF),
    });
  }

  /** Per-agent truth for /healthz — what the cockpit's agent cards render from.
   * authed = that CLI's credentials file exists; rcActive = codex daemon up /
   * Claude session URL captured. No guessing from pod-level singletons. */
  private agentStates(): {
    id: string;
    window: number | null;
    authed: boolean;
    loginExpired: boolean;
    needsReauth: boolean;
    expiresAt: number | null;
    rcState: RcState;
    rcActive: boolean;
    authUrl: string | null;
    sessionUrl: string | null;
    rcCapable: boolean;
    authState: AgentAuthState;
    exited: boolean;
    connected?: boolean;
  }[] {
    return this.agentsOnPod().map((id) => {
      // authed is now TOKEN-AWARE (false when the login has hard-expired), not mere file-presence —
      // the blind spot that hid a dead claude login for weeks (2026-08-22). loginExpired distinguishes
      // "was signed in, token died → reconnect" from "never signed in → first-time login".
      const cred = credentialState(id, this.credPathFor(id));
      // Live auth-failure/gate/bounded-restore tracking (failStateWatchdog) is PRIMARY-CLAUDE ONLY —
      // sessionStateFromDisk/the bridge signal is per-pid and codex has its own daemon self-heal (see
      // failStateWatchdog's own doc comment). An added (non-primary) Claude degrades to the file-only
      // signals below, same limitation `needsReauth` already had before this change.
      const isPrimaryClaude = id === this.credential?.agent && id !== "codex";
      const hasSessionUrl = Boolean(this.agentSessionUrls.get(id) ?? this.lastSessionUrl);
      // Codex has no TUI to pane-classify — its RC is a headless daemon (refreshCodexRc's own
      // comment) — so it does NOT go through the pane-based classifyRcState below. A pgrep-confirmed
      // "the daemon isn't running" is a CONFIRMED-NEGATIVE signal, not merely absent evidence, so a
      // non-active authed Codex reads as `down` directly — classifyRcState's generic `unknown`
      // fallback models "we genuinely can't tell" (Claude's captured-URL-or-not ambiguity), which
      // isn't Codex's situation. This is the documented, task-brief-flagged deviation for the one
      // agent that lacks pane-classification signals.
      // The primary Claude's classification is delegated to primaryRcState() — the SAME assembly
      // this branch used to inline, now shared with reenableRemoteControl/rc-restore's gating (task
      // 3.3) so there is exactly one place that wires the live signals together. A non-primary
      // (added) Claude agent has no live signals of its own (failStateWatchdog is primary-only) and
      // keeps the prior degraded inline assembly unchanged.
      // Codex RC is a separate headless daemon, unaffected by the CLI's login mode — always
      // capable. Claude's CLI refuses Remote Control on anything short of a full-scope
      // subscription OAuth login ("Remote Control requires a full-scope login token"); an
      // api-key/setup-token pod boots Claude on an inference-only token, so RC can never come
      // up no matter how long we wait. Default to capable (true) when agentAuth is unknown
      // (e.g. an older greeter/pod-image that never set it) so a normal pod is never mis-flagged.
      const rcCapable =
        id === "codex" ? true : this.agentAuthMode() !== "api-key" && this.agentAuthMode() !== "setup-token";
      const rcState: RcState =
        id === "codex"
          ? !cred.authed || cred.expired
            ? "login-required"
            : this.codexRcActive
              ? "active"
              : "down"
          : isPrimaryClaude
            ? this.primaryRcState()
            : classifyRcState({
                authed: cred.authed,
                loginExpired: cred.expired,
                liveAuthFailure: false,
                gate: null,
                hasSessionUrl,
                recovering: false,
                recoveryGaveUp: false,
                // CLAUDE_RC_OFF is not agent-scoped, but only Claude RC is ever yielded to T3 (Codex
                // has its own pairing/daemon model) — applying it pod-wide to every non-codex agent is
                // the conservative, no-worse-than-before choice.
                rcYielded: existsSync(CLAUDE_RC_OFF),
              });
      if (isPrimaryClaude && rcState === "active") this.rcOrgDisabled = false; // RC is up — the refusal is history
      return {
      // Live auth-failure (the primary claude): a mid-session logout the FILE misses. Only the primary
      // has the live signal (failStateWatchdog); others fall back to the file-expiry via loginExpired.
      needsReauth: isPrimaryClaude ? this.primaryNeedsReauth : false,
      id,
      window: this.windowForAgent(id),
      authed: cred.authed,
      loginExpired: cred.expired,
      expiresAt: cred.expiresAt,
      rcState,
      // rcActive is the backward-compatible projection of rcState: true if and only if active.
      // `recovering`/`down`/`login-required`/`unknown` must never be promoted to true. This REPLACES
      // the prior ad-hoc boolean expression (Boolean(url) && !primaryNeedsReauth for Claude,
      // codexRcActive alone for Codex) — see the task's commit message for the one behavior change
      // this introduces (an unauthenticated Codex now reads inactive even if a stale codexRcActive
      // flag were still true, which the pgrep tick keeps in sync in practice anyway).
      rcActive: rcState === "active",
      rcStateSince: this.rcStateSince(id, rcState),
      sessionUrl: this.agentSessionUrls.get(id) ?? this.lastSessionUrl ?? null,
      // Claude: its sign-in URL. Codex: its one-time device CODE. Both scraped
      // from THAT agent's own window, so an added agent gets the cockpit's
      // link-and-paste sign-in instead of being sent to the terminal.
      authUrl: this.servableLoginValue(id),
      authState: this.authStateFor(id, cred, isPrimaryClaude),
      rcCapable,
      plan: id === "codex" ? null : credentialPlan(this.credPathFor(id)),
      rcOrgDisabled: isPrimaryClaude && rcState !== "active" && this.rcOrgDisabled,
      // Its window is a bare shell (PODWAY-AGENT-EXITED): signed in is not "started" (the cockpit showed
      // Start ✓ over a dead Codex, dedistock.com 2026-12-01).
      exited: this.exitedAgents.has(id),
      ...(this.onConnect() ? { connected: this.agentWanted(id) } : {}),
      };
    });
  }

  private rcStateSince(id: string, state: string): number {
    const prev = this.rcSince.get(id);
    if (prev && prev.state === state) return prev.at;
    const at = Date.now();
    this.rcSince.set(id, { state, at });
    return at;
  }

  /** tmux window index hosting an agent (primary by position, added by name). */
  /** Index of a window by NAME, or null. Used to find the dedicated signin window, which
   *  belongs to no agent and so is invisible to windowForAgent(). */
  /** Retire the dedicated sign-in window once its login has landed. Best-effort by contract. */
  /** The ONE sign-in state the cockpit renders (agent-auth-state D1) — every raw signal goes through
   * the shared classifier here instead of being re-derived in the web app. */
  private authStateFor(id: string, cred: { authed: boolean; expired: boolean }, isPrimaryClaude: boolean): AgentAuthState {
    const mode = id === "codex" ? null : (this.agentAuthMode() ?? null);
    const tokenKey = mode === "api-key" ? RESERVED_ANTHROPIC_KEY : RESERVED_CLAUDE_OAUTH_TOKEN;
    const secrets = process.env.PODWAY_SECRETS_ENV ?? "/etc/podway/secrets.env";
    return classifyAgentAuth({
      agent: id,
      mode,
      t3Control: this.t3StartupRegistered(),
      reporting: true,
      credentials: cred.authed ? "valid" : cred.expired ? "expired" : "absent",
      tokenPresent: mode === "setup-token" || mode === "api-key" ? setKeysIn(secrets).has(tokenKey) : false,
      needsReauth: isPrimaryClaude ? this.primaryNeedsReauth : false,
      login: this.loginAttempts.get(id) ?? null,
      now: Date.now(),
    });
  }

  /** Each agent logs in in its OWN signin window, so one agent's relogin can never kill the other's. */
  private signinWindowFor(agent: string): string {
    return agent === "codex" ? "signin-codex" : AgentServer.SIGNIN_WINDOW;
  }

  private async closeSigninWindow(name: string = AgentServer.SIGNIN_WINDOW): Promise<void> {
    const idx = this.windowIndexByName(name);
    if (idx == null) return;
    const target = `${this.session.sessionName}:${idx}`;
    const run = (args: string[]) =>
      new Promise<void>((resolve) =>
        execFile("tmux", args, { uid: this.tmuxUid, gid: this.tmuxGid }, () => resolve()),
      );
    // Let claude exit cleanly on its own prompt before the window goes.
    await run(["send-keys", "-t", target, "Enter"]);
    await new Promise((r) => setTimeout(r, 1500));
    await run(["kill-window", "-t", target]);
    this.log.info("signin_window_closed", { target });
    await this.refreshWindows().catch(() => undefined);
  }

  /**
   * Where THIS server believes an agent's credentials live.
   *
   * credentialsPathForAgent() returns a hard-coded /home/dev path. On a real pod that is right,
   * which is why nobody noticed the server was ignoring its own configured `credential.path` —
   * the two always agreed. They do not agree under test, and a test that silently reads the
   * developer's REAL credential file is both non-hermetic and alarming.
   *
   * Prefer the configured path for the configured agent; fall back for every other agent.
   *
   * EVERY credential path in this file goes through here. SEVEN call sites used to reach past
   * it to the absolute path; they agreed on a pod and diverged only under test, so nothing ever
   * failed loudly enough to find them.
   */
  private credPathFor(id: string): string {
    return id === this.credential?.agent && this.credential?.path
      ? this.credential.path
      : credentialsPathForAgent(id);
  }

  /** Does an agent process belong here now (boot.ts agentConnected)? Always yes on a pod that starts agents at boot. */
  private agentWanted(id: string): boolean {
    return !this.onConnect() || agentConnected(id, this.agentAuthMode() ?? "subscription", this.credPathFor(id));
  }

  /** …or is its login running because someone asked? If not, its window is the owner's plain shell: no watchdog
   * may read it as an agent or type into it. */
  private agentHere(id: string): boolean {
    return this.agentWanted(id) || this.signins.has(id);
  }

  /** The agents whose windows the watchdogs may read and type into. */
  private agentsHere(): string[] {
    return this.agentsOnPod().filter((id) => this.agentHere(id));
  }

  /** Was this agent ever signed in here? Its login being gone is then worth telling the owner; an agent nobody
   * connected yet is not a problem. */
  private everSignedIn(id: string): boolean {
    if (id === "codex") return existsSync(`${this.credPathFor(id)}.bak`) || existsSync(`${pathDirname(this.credPathFor(id))}/sessions`);
    if (id !== this.credential?.agent) return existsSync(`/home/dev/.podway-greeted-${id}`);
    return existsSync(this.greeter?.greetedMarkerPath ?? "/home/dev/.podway-greeted");
  }

  /** Start (or restart) a signed-out agent's login in its own window. Returns that window, or null. */
  private async startSignin(agent: string, codexLogin: CodexLogin = "browser"): Promise<number | null> {
    if (!this.agentCommandFor) return null;
    const exec = { uid: this.tmuxUid, gid: this.tmuxGid };
    const running = this.signins.get(agent);
    const attempt = this.loginAttempts.get(agent);
    let w = this.windowForAgent(agent);
    if (
      w != null && running && running.codexLogin === codexLogin && Date.now() - running.startedAt < SIGNIN_JOIN_MS &&
      attempt?.running && !attempt.value
    )
      return w;
    const now = Date.now();
    // Before any await, so a second request joins this one.
    this.signins.set(agent, { startedAt: now, inputAt: 0, codexLogin });
    this.loginAttempts.set(agent, { value: null, issuedAt: null, expiresAt: null, running: true });
    const cmd = this.agentCommandFor(agent, codexLogin, true);
    if (w == null) {
      w = await spawnAgentWindow(this.session.sessionName, agent, cmd, exec);
      if (w == null) {
        this.signins.delete(agent);
        this.loginAttempts.delete(agent);
        return null;
      }
      await this.refreshWindows().catch(() => undefined);
    } else {
      await this.respawnWindow(w, cmd);
    }
    const target = `${this.session.sessionName}:${w}`;
    this.log.info("signin_started", { agent, window: w, codexLogin });
    if (agent !== "codex") {
      // As on /agent/restart: an older session's link is dead, and its remote control is owed again after this login.
      this.lastSessionUrl = undefined;
      this.agentSessionUrls.delete(agent);
      if (agent === this.credential?.agent && this.greeterStarted) {
        this.pendingRcRestore = true;
        this.rcRestore = { attempts: 0, lastAt: 0, surfaced: false };
      }
      this.loginDriven.add(agent); // driven here, not by driveAddedAgentLogins
      void driveLoginMenu({ sessionName: target, ...exec, logger: this.log, pollMs: 250, stop: () => this.signins.get(agent)?.startedAt !== now }).catch((e) =>
        this.log.warn("signin_menu_failed", { agent, err: String(e) }),
      );
    }
    void this.watchForLink(agent, now);
    return w;
  }

  /** The owner is looking at a spinner: read the login's screen twice a second until its link is there, instead
   * of on the 3 s tick. */
  private async watchForLink(agent: string, startedAt: number): Promise<void> {
    while (Date.now() - startedAt < 60_000 && this.signins.get(agent)?.startedAt === startedAt) {
      await new Promise((r) => setTimeout(r, 500));
      await this.refreshAgentAuthValues().catch(() => undefined);
      if (!this.servableLoginValue(agent)) continue;
      this.log.info("signin_link_ready", { agent, ms: Date.now() - startedAt });
      return;
    }
  }

  private async respawnWindow(w: number, command: string): Promise<void> {
    const target = `${this.session.sessionName}:${w}`;
    const run = (args: string[]) =>
      new Promise<void>((resolve) => execFile("tmux", args, { uid: this.tmuxUid, gid: this.tmuxGid }, () => resolve()));
    await run(["respawn-pane", "-k", "-t", target, command]);
    await run(["clear-history", "-t", target]); // an old login's link must never be read as the new one
  }

  /** Every tick: end a login the owner opened and left (SIGNIN_IDLE_MS), and give Codex its window once it is
   * signed in some other way (`codex login` typed in a shell). */
  private async tendSignins(now = Date.now()): Promise<void> {
    for (const id of this.agentsOnPod()) {
      const w = this.windowForAgent(id);
      const signin = this.signins.get(id);
      if (this.agentWanted(id)) {
        this.signins.delete(id);
        // Claude has its own login→respawn paths (maybeRespawnAuthed, advanceAddedAgents); so does a primary Codex.
        if (this.notConnected.delete(id) && !signin && id === "codex" && id !== this.credential?.agent && w != null && this.agentCommandFor)
          await this.respawnWindow(w, this.agentCommandFor(id));
        continue;
      }
      this.notConnected.add(id);
      if (!signin || w == null || !this.agentCommandFor) continue;
      if (now - Math.max(signin.startedAt, this.loginAttempts.get(id)?.issuedAt ?? 0) < SIGNIN_IDLE_MS) continue;
      if (now - signin.inputAt < SIGNIN_INPUT_GRACE_MS || (id !== "codex" && this.remoteSignin.running)) continue;
      this.signins.delete(id);
      this.loginAttempts.delete(id); // reads "not connected" again, not "sign-in failed"
      this.menuStuck.delete(id);
      this.menuGateState.delete(id);
      this.unstick.delete(id);
      if (id === this.credential?.agent) this.primaryGate = null;
      await this.respawnWindow(w, this.agentCommandFor(id)); // a plain shell — or the agent, if the login landed just now
      this.log.info("signin_idle_stopped", { agent: id, afterMs: now - signin.startedAt });
    }
  }

  private windowIndexByName(name: string): number | null {
    return this.lastWindows.find((w) => w.name === name)?.index ?? null;
  }

  private windowForAgent(id: string): number | null {
    if (id === this.credential?.agent) return this.agentWindowIndex;
    return this.lastWindows.find((w) => w.agent === id)?.index ?? null;
  }

  /** Per-agent sign-in value, sticky once captured (it scrolls away). Claude → the
   * OAuth URL; Codex → the device code. Scraped per WINDOW because the pod-level
   * capture only ever watched the primary agent's. */
  /** The sign-in value the dashboard may show: only from a login that is RUNNING and not expired. */
  private servableLoginValue(id: string): string | null {
    const a = this.loginAttempts.get(id);
    return a?.running && a.value && a.expiresAt != null && a.expiresAt > Date.now() ? a.value : null;
  }

  private async refreshAgentAuthValues(): Promise<void> {
    const exec = { uid: this.tmuxUid, gid: this.tmuxGid };
    for (const id of this.agentsHere()) {
      const w = this.windowForAgent(id);
      if (w == null) continue;
      // A reconnect drives its login in the DEDICATED signin window, so that is where the sign-in
      // URL is printed — reading the agent's own pane would find nothing and the cockpit would wait
      // forever, which is the bug this whole path exists to fix. Falls back to the agent's window
      // when no signin window is open (a first-boot login, or tmux refused to create one).
      const signinW = this.windowIndexByName(this.signinWindowFor(id));
      // Signed in → the sign-in value is spent. Drop it so a stale OAuth link can
      // never be shown as if the agent still needed it.
      // Is the OWNER mid-reconnect on this agent? Then a credentials file existing means nothing:
      // that is the NORMAL state for renewing a login that is valid but expiring, and precisely
      // when the sign-in link must be surfaced. Window-limited so an abandoned attempt goes quiet.
      const inflight = this.reconnectInFlight.get(id);
      const startedAt = inflight?.startedAt;
      let reconnecting =
        startedAt != null && Date.now() - startedAt < AgentServer.RECONNECT_WINDOW_MS;
      if (startedAt != null && !reconnecting) this.reconnectInFlight.delete(id);
      // The reconnect's own signin window is GONE (the login was cancelled, timed out or killed): that login
      // is over. Without this the dead link stayed "login-pending" for 15 min over a valid login, and the
      // agent read as mid-sign-in (test:2, 2026-11-11). The grace covers the window's first seconds.
      const windowGone =
        reconnecting && signinW == null && startedAt != null && Date.now() - startedAt > AgentServer.SIGNIN_WINDOW_GRACE_MS;
      const cs0 = windowGone ? credentialState(id, this.credPathFor(id)) : null;
      // …unless it LANDED (same proof as below): then the landed path closes it as usual.
      const landedFirst =
        cs0 != null &&
        (reconnectLanded(inflight?.baseExpiry ?? null, cs0.expiresAt) ||
          (id === "codex" && cs0.authed && inflight?.baseHash !== undefined && cs0.hash !== inflight.baseHash));
      if (windowGone && !landedFirst) {
        this.reconnectInFlight.delete(id);
        const attempt = this.loginAttempts.get(id);
        if (attempt?.running) this.loginAttempts.set(id, { ...attempt, running: false });
        reconnecting = false;
      }
      // Read the signin window ONLY for the agent that is mid-relogin: a leftover signin window used to
      // be read for EVERY agent, hiding Codex's real code behind Claude's (agent-auth-state D4).
      const readW = reconnecting && signinW != null ? signinW : w;
      const target = `${this.session.sessionName}:${readW}`;
      // A reconnect has LANDED only when the credential's HARD expiry moved forward — a fresh login
      // resets the ~30-day clock. This used to key on the credential file's MTIME, but a still-valid
      // login refreshes its access token every few minutes, rewriting the file and bumping mtime
      // WITHOUT moving the hard expiry — so the sign-in window was retired ~2s in, before the owner
      // pasted the code, and the code then fell back to the AGENT's own pane: it leaked into the running
      // session and the login never completed (velsa, podway dev, 2026-09-13). Compare the expiry.
      if (reconnecting && inflight) {
        const cs = credentialState(id, this.credPathFor(id));
        const landed =
          reconnectLanded(inflight.baseExpiry, cs.expiresAt) ||
          // Codex's auth.json carries no expiry — a NEW credential shows up as a changed file.
          (id === "codex" && cs.authed && inflight.baseHash !== undefined && cs.hash !== inflight.baseHash);
        if (landed) {
          this.reconnectInFlight.delete(id);
          // …and CLOSE the sign-in window. claude ends a successful login on
          // "Login successful. Press Enter to continue…" and waits for a keypress nobody is going to
          // send, so the window sits there forever and the owner is left with a stray `signin` tab in
          // their pod terminal (seen after Flow B on test:1, 2026-09-06).
          //
          // Send the Enter it is waiting for, then kill the window: it exists only to host a login, and
          // that login is done. Best-effort — a window that will not close must never affect the
          // reconnect, which has already succeeded by the time we get here.
          void this.closeSigninWindow(this.signinWindowFor(id));
          this.loginAttempts.delete(id);
          // The agent's own pane still shows the OLD "Login expired" text, and the pane watchdog would
          // keep reading it as a live failure — which blocks the very respawn that clears it (t3tt,
          // 2026-09-24: renewed, still "Sign-in expired"). The new credential is proof: clear the flag
          // and let maybeRespawnAuthed restart the agent onto it now.
          if (id === this.credential?.agent && (this.primaryNeedsReauth || this.credsWentBad)) {
            this.primaryAuthFailTicks = 0;
            this.primaryNeedsReauth = false;
            this.credsWentBad = true;
            this.respawned = false;
            this.badCredsHash = null; // a LANDED renewal is never a false alarm
            this.maybeRespawnAuthed();
          }
        }
      }
      if (existsSync(this.credPathFor(id)) && !reconnecting) this.loginAttempts.delete(id);
      // AUTHED claude: capture its own RC session URL (the hand-off link).
      if (id !== "codex" && existsSync(this.credPathFor(id)) && !reconnecting) {
        if (!this.agentSessionUrls.has(id)) {
          try {
            const urls = await extractLinks(target, exec);
            const rc = urls.find((u) => SESSION_URL_RE.test(u));
            if (rc) this.agentSessionUrls.set(id, rc);
          } catch {
            // best-effort
          }
        }
        continue;
      }
      // "Already signed in" is NOT a reason to skip when the owner is deliberately reconnecting.
      if (existsSync(this.credPathFor(id)) && !reconnecting) continue;
      // Scrape EVERY tick (agent-auth-state D4). The attempt keeps its value across scroll-away but
      // stops running when the login exits, and carries issuedAt/expiresAt so an expired value is never served.
      try {
        const pane = stripAnsiText(await capturePane(target, exec));
        const urls =
          id === "codex"
            ? (await extractLinks(target, exec)).filter((u) => CODEX_AUTHORIZE_RE.test(u))
            : (await extractLinks(target, exec)).filter(
                (u) => AUTH_URL_RE.test(u) && !SESSION_URL_RE.test(u) && isCompleteAuthUrl(u),
              );
        const next = nextLoginAttempt(this.loginAttempts.get(id) ?? null, parseLoginPane(id, pane, urls), Date.now());
        if (next) this.loginAttempts.set(id, next);
        else this.loginAttempts.delete(id);
      } catch {
        // best-effort; a capture hiccup must not break the tick
      }
    }
  }

  /** onExit for a respawned startup process: remember its exit code for the crash-loop finding. */
  private recordExit(slug: string): (code: number | null, signal: string | null) => void {
    return (code, signal) => this.lastExit.set(`startup:${slug}`, code ?? (signal ? 128 : null));
  }

  private cockpitUrl(): string | null {
    try {
      const u = (JSON.parse(readFileSync("/etc/podway/pod-spec.json", "utf8")) as { cockpitUrl?: unknown }).cockpitUrl;
      return typeof u === "string" && /^https:\/\//.test(u) ? u : null;
    } catch {
      return null;
    }
  }

  /** Exit code + last log lines of each backed-off startup target, scrubbed of secret values. */
  private startupEvidence(): Record<string, { exitCode: number | null; tail: string[] }> {
    const out: Record<string, { exitCode: number | null; tail: string[] }> = {};
    const targets = [...this.cappedTargets].filter((t) => t.startsWith("startup:"));
    if (!targets.length) return out;
    let secrets: string[] = [];
    try {
      secrets = secretValuesFrom(readFileSync(process.env.PODWAY_SECRETS_ENV ?? "/etc/podway/secrets.env", "utf8"));
    } catch {
      /* no secrets file */
    }
    const procs = [devServerProcess("/home/dev", "/home/dev/work"), ...declaredStartupProcesses("/home/dev", "/home/dev/work")];
    for (const t of targets) {
      const p = procs.find((x) => x && `startup:${x.slug}` === t);
      if (!p) continue;
      let text = "";
      try {
        const st = statSync(p.logfile);
        const buf = readFileSync(p.logfile);
        text = buf.subarray(Math.max(0, st.size - 16_384)).toString("utf8"); // the tail only
      } catch {
        /* no log yet */
      }
      out[t] = { exitCode: this.lastExit.get(t) ?? null, tail: tailLines(scrub(text, secrets)) };
    }
    return out;
  }

  /**
   * Every ~30 s: the probes doctor ran that /healthz lacked (doctor-gaps, 2026-11-05) — an agent exited
   * to a bare shell — plus the secrets-change restart and the after-update check. Cached for the synchronous issues().
   */
  private async healthProbes(): Promise<void> {
    const exec = { uid: this.tmuxUid, gid: this.tmuxGid };
    const exited = new Set<string>();
    for (const id of this.agentsOnPod()) {
      if (!this.agentWanted(id)) continue; // nobody connected it: a shell is right
      const w = this.windowForAgent(id);
      if (w == null) continue;
      const pane = await capturePane(`${this.session.sessionName}:${w}`, exec).catch(() => "");
      if (pane && agentGone(pane)) exited.add(id);
    }
    this.exitedAgents = exited;

    // "Dev server not serving" stays the preview card's alone (one home per finding, 2026-07-29).
    const dev = await this.devState().catch(() => null);

    await this.restartOnSecretsChange(dev);
    this.advancePostSwitch();
  }

  /**
   * A secret the owner sets after the app started is NOT in its environment until a restart — and an
   * auth gate reading a missing key fails OPEN. Restart the dev server when secrets.env changes. Not on
   * the first push after boot when the app was already waiting for it (withSecretsWait loads it).
   */
  private async restartOnSecretsChange(dev: { present: boolean; pid: number | null } | null): Promise<void> {
    const path = process.env.PODWAY_SECRETS_ENV ?? "/etc/podway/secrets.env";
    let print: string | null = null;
    try {
      const raw = readFileSync(path);
      print = raw.length ? createHash("sha256").update(raw).digest("hex") : null;
    } catch {
      /* no file */
    }
    const prev = this.secretsPrint;
    this.secretsPrint = print;
    if (!restartForSecrets(prev, print, { keysFileExists: existsSync("/home/dev/.podway/secrets-keys"), devRunning: Boolean(dev?.present && dev.pid != null) })) return;
    this.log.info("secrets_changed_restart_dev", {}); // never the values
    await this.devControl("restart").catch(() => undefined);
  }

  /** The after-update check: see post-switch.ts. */
  private advancePostSwitch(): void {
    if (this.postSwitch.stage === "idle") return;
    const down = this.agentStates()
      .filter(
        (a) =>
          a.authState?.state === "signed-in" &&
          (a.window == null ||
            this.exitedAgents.has(a.id) ||
            (a.rcCapable && a.id !== "codex" && !existsSync(CLAUDE_RC_OFF) && a.rcState !== "active" && a.rcState !== "recovering")),
      )
      .map((a) => a.id);
    const { next, restore } = postSwitchStep(this.postSwitch, Date.now(), down);
    this.postSwitch = next;
    for (const id of restore) {
      this.log.warn("post_update_restore", { agent: id });
      const w = this.windowForAgent(id);
      if ((w == null || this.exitedAgents.has(id)) && this.agentCommandFor) {
        if (w == null) {
          void spawnAgentWindow(this.session.sessionName, id, this.agentCommandFor(id), { uid: this.tmuxUid, gid: this.tmuxGid }).catch(() => undefined);
        } else {
          execFile("tmux", ["respawn-pane", "-k", "-t", `${this.session.sessionName}:${w}`, this.agentCommandFor(id)], { uid: this.tmuxUid, gid: this.tmuxGid }, () => undefined);
        }
      } else if (id !== "codex") {
        this.rcRestore = { attempts: 0, lastAt: 0, surfaced: false };
        this.reenableRemoteControl(0);
      }
    }
  }

  /** Current problems, computed from the signals we already collect. */
  private issues() {
    const m = this.metrics.snapshot();
    // Read memory fresh (issues() runs on /healthz; a current read is cheap). Unreadable → no issue.
    // Same source as the samples (cgroup limit on a limited self-host pod, else /proc) — a self-host
    // container without LXCFS sees the HOST's /proc/meminfo, which would never raise an alert.
    const mem = this.metrics.currentMem();
    const memory = mem && mem.totalMb > 0 ? { availableMb: Math.max(0, mem.totalMb - mem.usedMb), totalMb: mem.totalMb } : undefined;
    return computeIssues({
      sessionAlive: this.session.isAlive,
      agents: this.agentStates().map((a) => ({ id: a.id, window: a.window, authed: a.authed, loginExpired: a.loginExpired, needsReauth: a.needsReauth, expiresAt: a.expiresAt, stuckGate: this.menuStuck.get(a.id), stuckAlert: this.unstick.get(a.id)?.alert ?? undefined, contextReset: this.contextReset.has(a.id), authState: a.authState, exited: this.exitedAgents.has(a.id), connected: a.connected, neverConnected: a.connected === false && !this.everSignedIn(a.id) })),
      cockpitUrl: this.cockpitUrl(),
      onboarded: existsSync("/home/dev/.podway-setup-done") || setupFailedOnDisk() !== null,
      setupFailed: setupFailedOnDisk(),
      startupEvidence: this.startupEvidence(),
      rootDisk: (() => {
        const u = this.metrics.latestUsage();
        return u && u.rootTotalMb ? { usedMb: u.rootUsedMb ?? 0, totalMb: u.rootTotalMb } : undefined;
      })(),
      postUpdateDown: this.postSwitch.stage === "done" ? this.postSwitch.down : [],
      repairGaveUp: [...this.cappedTargets],
      startupMissingDir: this.startupMissingDirs(),
      startupFailingSince: this.failingEpisodes.snapshot(),
      disk: { usedMb: m.disk.usedMb, totalMb: m.disk.totalMb },
      memory,
      app: m.app.port != null ? { port: m.app.port, listening: m.app.listening } : null,
      codexRuntimeMissing:
        this.codexOnPod() &&
        existsSync(this.credPathFor("codex")) &&
        !existsSync(CODEX_STANDALONE) &&
        !this.codexSeeding,
      // With no agent connected nothing is late: the notice waits for an agent, like a parked chat job.
      ...(this.agentWanted(this.credential?.agent ?? "claude-code")
        ? { jobAlertHeldMs: jobAlertHeldMs("/home/dev/.podway/ops-state.json"), jobHeld: jobHeld("/home/dev/.podway/ops-state.json") }
        : {}),
    });
  }

  /** tmux target for the AGENT's window — what greeter/RC/kickoff-respawn/paneChars
   * must use so they reach the agent, not whatever window the user switched to
   * (the Exp-1 finding: `-t main` follows the ACTIVE window). Until the first window
   * scan caches the index, falls back to the bare session (correct with one window). */
  private agentTarget(): string {
    return this.agentWindowIndex == null
      ? this.session.sessionName
      : `${this.session.sessionName}:${this.agentWindowIndex}`;
  }

  private onConnection(ws: WebSocket): void {
    this.clients.add(ws);
    this.lastInterestAt = Date.now();
    this.log.info("client_attached", { clients: this.clients.size });
    // Immediately report status so a fresh client can render chips/idle.
    this.sendStatus(ws);
    if (this.lastLinks.length) this.send(ws, { type: "links", urls: this.lastLinks });
    if (this.lastWindows.length) this.send(ws, { type: "windows", windows: this.lastWindows });
    // An older web app opens its Connect step and waits for a link the pod used to print at boot. It does not
    // say hello, so start the login for it. The current one asks (/agent/relogin).
    const primary = this.credential?.agent;
    const legacy =
      primary && !this.agentHere(primary)
        ? setTimeout(() => {
            if (this.clients.has(ws) && !this.agentHere(primary)) void this.startSignin(primary);
          }, HELLO_WAIT_MS)
        : undefined;

    ws.on("message", (raw) => {
      const msg = parseClientMessage(raw.toString());
      if (!msg) return;
      if (msg.type === "hello") clearTimeout(legacy);
      else if (msg.type === "input") this.writeInput(msg.data);
      else if (msg.type === "scroll") this.scroll(msg.lines);
      else if (msg.type === "resize") this.session.resize(msg.cols, msg.rows);
      else if (msg.type === "ping") this.send(ws, { type: "pong" });
      else if (msg.type === "select-window") {
        // Switch the active window, then push the refreshed tab state immediately
        // (don't wait for the next tick) so the click feels responsive.
        void selectWindow(this.session.sessionName, msg.index, {
          uid: this.tmuxUid,
          gid: this.tmuxGid,
        }).then(() => this.refreshWindows());
      } else if (msg.type === "new-window") {
        // The tab strip's "+" — open a shell window and push the new tab set.
        void newWindow(this.session.sessionName, {
          uid: this.tmuxUid,
          gid: this.tmuxGid,
        }).then(() => this.refreshWindows());
      }
    });
    const detach = (why: string) => () => {
      if (this.clients.delete(ws)) this.log.info("client_detached", { clients: this.clients.size, why });
    };
    ws.on("close", detach("close"));
    ws.on("error", detach("error"));
  }

  /** The pane is scrolled back into tmux history (copy mode). */
  private scrolled = false;
  private scrollExit: ReturnType<typeof setTimeout> | null = null;
  /** Serializes scroll + input so a keystroke never lands in copy mode (it would be eaten there). */
  private paneQueue: Promise<void> = Promise.resolve();

  private scroll(lines: number): void {
    this.paneQueue = this.paneQueue.then(async () => {
      const active = await scrollPane(this.session.sessionName, lines, { uid: this.tmuxUid, gid: this.tmuxGid });
      this.setScrolled(active);
    });
  }

  private setScrolled(active: boolean): void {
    if (this.scrollExit) clearTimeout(this.scrollExit);
    this.scrollExit = null;
    // Our own injections (scheduled jobs, pod messages) type into the pane too — never leave it
    // parked in copy mode, where they would be eaten. Back to live after 2 min without a scroll.
    if (active) this.scrollExit = setTimeout(() => this.scroll(0), 120_000);
    if (active !== this.scrolled) {
      this.scrolled = active;
      this.broadcast({ type: "scrolled", active });
    }
  }

  /** Typing returns to live first (copy mode would swallow the keys), then reaches the agent. */
  private writeInput(data: string): void {
    for (const s of this.signins.values()) s.inputAt = Date.now(); // maybe the code, pasted in the terminal
    if (!this.scrolled) {
      this.paneQueue = this.paneQueue.then(() => this.session.write(data));
      return;
    }
    this.scroll(0);
    this.paneQueue = this.paneQueue.then(() => this.session.write(data));
  }

  private broadcast(msg: AgentMessage): void {
    const frame = JSON.stringify(msg);
    for (const ws of this.clients) {
      if (ws.readyState === WebSocket.OPEN) ws.send(frame);
    }
  }

  private send(ws: WebSocket, msg: AgentMessage): void {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }

  private cred() {
    return this.credential
      ? credentialState(this.credential.agent, this.credential.path)
      : undefined;
  }

  private sendStatus(ws: WebSocket): void {
    const s = idleStatus(this.session.idleMs(), this.opts.idleThresholdMs, this.session.isAlive);
    const cred = this.cred();
    void paneCharCount(this.agentTarget(), { uid: this.tmuxUid, gid: this.tmuxGid }).then(
      (paneChars) => this.send(ws, { type: "status", ...s, paneChars, cred, codeRejections: this.codeRejections }),
    );
  }

  /** Recompute the window list and broadcast only when it changed (same discipline
   * as links). Cheap enough to run every tick and after a select. */
  private async refreshWindows(): Promise<void> {
    if (this.refreshingWindows) return; // called from onTick, select/create, AND the 1s poll — don't race
    this.refreshingWindows = true;
    try {
      const windows = await this.computeWindows();
      const key = (ws: WindowInfo[]) => JSON.stringify(ws);
      if (key(windows) !== key(this.lastWindows)) {
        this.lastWindows = windows;
        this.broadcast({ type: "windows", windows });
      }
    } finally {
      this.refreshingWindows = false;
    }
  }

  private async onTick(): Promise<void> {
    const exec = { uid: this.tmuxUid, gid: this.tmuxGid };
    this.oomWatcher.scan(); // cheap: reads dmesg, records any new OOM kills
    this.pruneUndeclaredStartupTargets(); // a removed startup command must stop being reported
    this.maybeRespawnAuthed();
    if (this.codexOnPod()) this.refreshCodexRc(); // primary OR added codex
    await this.refreshWindows(); // caches agentWindowIndex before agentTarget() below
    await this.tendSignins();
    this.driveAddedAgentLogins();
    this.advanceAddedAgents();
    await this.refreshAgentAuthValues();
    // Refresh links (the RC session URL lives in the AGENT's window); broadcast on change.
    const urls = await extractLinks(this.agentTarget(), exec);
    if (urls.join("\n") !== this.lastLinks.join("\n")) {
      this.lastLinks = urls;
      this.broadcast({ type: "links", urls });
    }
    // Remember the RC session URL the first time it's available (sticky), so
    // /healthz can report it. PRIMARY source: Claude Code writes the bridge
    // session id to ~/.claude/sessions/<pid>.json — reliable, unlike scraping the
    // terminal where the URL wraps across Claude's TUI box padding and the regex
    // misses it (a live false-negative: RC active, but "hand-off unavailable").
    // Fallback: the pane links, for older CLIs that don't write the session file.
    if (!this.lastSessionUrl) {
      this.lastSessionUrl =
        sessionStateFromDisk().url ?? urls.find((u) => SESSION_URL_RE.test(u)) ?? undefined;
    }
    const s = idleStatus(this.session.idleMs(), this.opts.idleThresholdMs, this.session.isAlive);
    const pane = await capturePane(this.session.sessionName, exec);
    this.recordPane(pane);
    const paneChars = (pane.match(/\S/g) ?? []).length;
    this.broadcast({ type: "status", ...s, paneChars, cred: this.cred(), codeRejections: this.codeRejections });

    // Watchdog LAST: it must judge the pod's shape after refreshWindows and
    // advanceAddedAgents have run this tick, or it would "repair" a window that
    // is mid-spawn and fight its own boot sequence.
    await this.watchdog();
    // Menu watchdog: catch an agent window wedged at a known menu that no one-shot
    // driver is clearing (any respawn site — reconnect, resume, update, window-repair)
    // and drive/surface it. Same "after advanceAddedAgents" rationale.
    await this.menuWatchdog();
    // Unstick watchdog: close the Remote Control menu left open, restart a frozen turn, and raise an
    // owner alert (emailed by the gateway) for what it can't fix — see agent-unstick.ts.
    await this.unstickWatchdog();
    // doctor-gaps: the probes doctor ran and /healthz lacked, plus the after-update check.
    if (this.probeTick++ % 10 === 0) await this.healthProbes();
    // Context watchdog: catch an agent wedged at the context limit (screenshot-heavy overflow) —
    // alive but unable to take a turn, with no menu up, so menuWatchdog never sees it. Trim + recover.
    await this.contextWatchdog();
    // Fail-state watchdog: detect a live auth failure (that the credential FILE misses) and
    // auto-restore remote control once the login recovers — the two gaps behind the 2026-08-23
    // mid-session-logout incident.
    await this.failStateWatchdog();
  }

  /** Primary-agent fail-state tracking. `authFailTicks` debounces the live auth-failure signal;
   * `needsReauth` is the surfaced state; `pendingRcRestore` remembers that we owe an RC restore once
   * the login recovers; `rcRestore` bounds the restore attempts with backoff. Primary claude only —
   * `sessionStateFromDisk`/the bridge signal is per-pid, and codex has its own daemon self-heal. */
  private primaryAuthFailTicks = 0;
  private primaryNeedsReauth = false;
  private pendingRcRestore = false;
  /** The owed restore is for a silent drop: disconnect first, judge success by a "connected" line after the teardown. */
  private rcRestoreCycle = false;
  private rcRestore = { attempts: 0, lastAt: 0, surfaced: false };
  /** Last-classified gate for the primary agent's pane, cached from failStateWatchdog's async tick
   * so the synchronous agentStates()/rcState computation can read it without its own pane capture
   * (agentStates() is called from /healthz and must stay sync — see its own doc comment). Same
   * pattern as primaryNeedsReauth: an async watchdog tick feeds a field a sync reader consumes. */
  private primaryGate: GateKind | null = null;

  /**
   * Detect a LIVE agent auth failure and auto-restore remote control after the login recovers.
   *
   * The credential FILE only flips `expired` at hard-expiry; a mid-session refresh FAILURE (the CLI
   * prints "Login expired · Please run /login") happens while the file's expiry is still in the
   * future — so file-based health reports the pod fine while the owner is locked out (velsa,
   * 2026-08-23). We read the live pane instead. And because the remote-control worker dies with that
   * login but the pod can't see the server-side bridge state directly, we key the auto-restore on the
   * reliable observable TRANSITION: auth-failure seen → login valid again → RC is stale → re-run it.
   * Bounded (cap + backoff), and surfaced if it can't recover — never silent, never infinite.
   */
  private async failStateWatchdog(): Promise<void> {
    if (!this.credential || this.credential.agent === "codex" || !this.agentHere(this.credential.agent)) return;
    const w = this.windowForAgent(this.credential.agent);
    if (w == null) return;
    const target = `${this.session.sessionName}:${w}`;
    const pane = await capturePane(target, { uid: this.tmuxUid, gid: this.tmuxGid }).catch(() => "");
    if (!pane) return;
    // At a menu the menu-watchdog is in charge — never touch auth/RC mid-menu (e.g. the /login menu
    // after a reconnect is progress, not a failure). "oauth-retry" is the one gate that IS a failure
    // (a rejected sign-in code, not progress toward one) — it must still reach the check below so
    // needsReauth gets set instead of silently waiting on the menu-watchdog, which only surfaces a
    // human-readable label and never flips the cockpit's Reconnect state (test:1, 2026-08-26/27).
    const gate = classifyGate(pane);
    this.primaryGate = gate; // cache for agentStates()'s sync rcState computation, see the field's doc
    if (gate != null && gate !== "oauth-retry") return;

    // 1. Live auth-failure, debounced so a 1-tick transient isn't flagged.
    const authBad = authFailureInPane(pane);
    this.primaryAuthFailTicks = authBad ? this.primaryAuthFailTicks + 1 : 0;
    const needs = this.primaryAuthFailTicks >= 2;
    if (needs && !this.primaryNeedsReauth) {
      this.log.warn("agent_auth_failure_detected", { agent: this.credential.agent });
      // Remember WHICH credential looked bad, at the moment it is flagged. If the file never changes,
      // the "recovery" was a false alarm — respawning would kill a working session for nothing. (Taken
      // here, not lazily in maybeRespawnAuthed: a renewal landing within one tick got recorded as bad.)
      if (!this.credsWentBad) this.badCredsHash = credentialState(this.credential.agent, this.credential.path).hash || null;
    }
    if (needs) this.pendingRcRestore = true; // we now owe an RC restore once the login recovers
    this.primaryNeedsReauth = needs;
    if (needs) return; // logged out — nothing to restore until the owner re-logs-in (surfaced on healthz)

    // 1b. Silent drop (anthropics/claude-code#34255): claude logged the bridge as torn down / failed and never
    // reconnected. The URL stays on disk, so only its log can tell; the restore disconnects first.
    if (
      !this.pendingRcRestore &&
      !existsSync(CLAUDE_RC_OFF) &&
      rcBridgeDead(bridgeDeadSinceMs(), Date.now())
    ) {
      this.log.warn("rc_silent_drop_detected", { agent: this.credential.agent });
      this.pendingRcRestore = true;
      this.rcRestoreCycle = true;
    }

    // 2. Recovery transition: we saw an auth failure, and the login is valid again → the RC bridge is
    // stale, re-establish it (this is the manual `/remote-control` velsa had to run).
    if (!this.pendingRcRestore) return;
    if (existsSync(CLAUDE_RC_OFF)) return; // yielded to T3 — its job, not ours
    if (!credentialState(this.credential.agent, this.credential.path).authed) return; // not recovered yet
    // The only remaining way to reach here still login-blocked: gate === "oauth-retry" is the one
    // gate the early check above (line ~2245) lets fall through (every other blocking gate already
    // returned before pendingRcRestore is even checked, and a live auth-failure already returned at
    // "if (needs) return"). Check BEFORE the attempts counter below so a live blocking OAuth-retry
    // dialog never burns a slot from the bounded restore budget — the exact gap this task closes.
    if (!shouldAttemptRcRestore(this.primaryRcState())) {
      this.log.info("rc_restore_skipped_login_required", { auto: true });
      return;
    }
    if (this.rcRestoreCycle ? bridgeDeadSinceMs() == null : sessionStateFromDisk().url) {
      // RC is back (connected after the teardown / a fresh bridge session id appeared) → done, reset the budget.
      this.log.info("rc_autorestore_ok", { attempts: this.rcRestore.attempts, silentDrop: this.rcRestoreCycle });
      if (this.rcRestoreCycle) this.lastSessionUrl = undefined; // the cycle links a NEW session; re-capture it
      this.pendingRcRestore = false;
      this.rcRestoreCycle = false;
      this.rcRestore = { attempts: 0, lastAt: 0, surfaced: false };
      return;
    }
    if (this.rcRestore.attempts >= 3) {
      if (!this.rcRestore.surfaced) {
        this.log.warn("rc_autorestore_gave_up", { agent: this.credential.agent });
        this.rcRestore.surfaced = true; // surfaced on healthz (rcActive stays false)
      }
      return;
    }
    if (Date.now() - this.rcRestore.lastAt < 30_000) return; // backoff — a greeter run takes time
    if (this.rcRestoreCycle) {
      // Its Up/Up/Enter must hit the RC menu, never a running turn's input or history: wait for idle.
      const st = sessionStateFromDisk();
      if (st.status === "busy" || st.status === "shell" || st.status === "waiting" || st.waitingFor) return;
    }
    this.rcRestore.attempts += 1;
    this.rcRestore.lastAt = Date.now();
    this.log.warn("rc_autorestore", { agent: this.credential.agent, attempt: this.rcRestore.attempts });
    this.reenableRemoteControl(0, this.rcRestoreCycle); // RC-only greeter; its own guards skip a logged-out/yielded agent
  }

  /** Per-window state for the menu watchdog: the last pane hash, how many ticks it has
   * been static, how many times we've driven this gate, and whether we've surfaced it. */
  private readonly menuGateState = new Map<
    string,
    { hash: string; staticTicks: number; drives: number; surfaced: boolean }
  >();
  /** 3b: an agent stuck at a gate the watchdog can't safely auto-answer (the owner-decision "proceed",
   * or a gate that survived the drive cap) → surfaced to the cockpit as a health issue, cleared when
   * the gate clears. 3c: a static selection-menu the classifier doesn't recognize → the early-warning
   * (logged once per pane) that the CLI changed its menu wording, the way tonight's reconnect hang
   * rode a version bump. Both read from the pane already captured in menuWatchdog. */
  private readonly menuStuck = new Map<string, string>();
  /** The primary Claude's screen shows "Remote Control is disabled by your organization's policy". */
  private rcOrgDisabled = false;
  /** When the pod-agent pressed Enter on a rejected first-sign-in code, per agent (oauthRetryAllowed). */
  private readonly oauthRetries = new Map<string, number[]>();
  /** Sign-in codes the CLI rejected (oauth-retry gate seen), sent in every status frame for the cockpit. */
  private codeRejections = 0;
  private readonly menuUnknown = new Map<string, { hash: string; ticks: number; warned: boolean }>();

  /**
   * Context-overflow recovery state (see context-recovery.ts + the agent-context-overflow-guard change).
   * `contextLimitTicks` debounces the `atContextLimit` signal across consecutive ticks (a transient
   * "prompt is too long" that self-retries must not trigger a restart); `recoveryState` holds the
   * per-agent cooldown that `recoverContextOverflow` uses to guarantee it can never loop;
   * `contextRecovering` guards against a second run while one is in flight — the ladder sleeps for
   * minutes (restart + resume + compact), out of band from the ~3s tick, so it MUST NOT re-enter;
   * `contextReset` records that a recovery fell back to a fresh session, surfaced as an owner health
   * note (task 4.3). All in-memory: they reset on a pod restart, which is correct — a restart is a
   * clean slate for this bookkeeping. */
  private readonly contextLimitTicks = new Map<string, number>();
  private readonly recoveryState = new Map<string, RecoveryState>();
  private readonly contextRecovering = new Set<string>();
  /** agentId → epoch ms of the last fresh-session reset. Drives the owner-visible "conversation was
   * reset" notice; cleared once the agent has been healthy (not at the context limit) past
   * {@link CONTEXT_RESET_NOTICE_TTL_MS}, so a one-time notice can't linger for days on a 24/7 pod that
   * never overflows again (velsa, makore.app dev, 2026-09-13). */
  private readonly contextReset = new Map<string, number>();

  /**
   * Self-healing backstop for stuck menus. Every tick, for each Claude window, if it shows a KNOWN
   * blocking gate that has been byte-static for a couple ticks (a one-shot driver actively clearing it
   * would change the pane, so static ⇒ genuinely wedged with no driver acting), drive the safe answer
   * or surface the owner-decision ones. Bounded per gate; past the cap it becomes a "needs you" state
   * rather than looping. Codex is excluded — its TUI can't be reliably pane-scraped (signals.ts).
   */
  private async menuWatchdog(): Promise<void> {
    const STATIC_TICKS = 2; // ~6s at the default 3s tick — long enough that a live driver has moved on
    const MAX_DRIVES = 3;
    for (const id of this.agentsHere()) {
      if (id === "codex") continue;
      const w = this.windowForAgent(id);
      if (w == null) continue;
      const target = `${this.session.sessionName}:${w}`;
      const pane = await capturePane(target, { uid: this.tmuxUid, gid: this.tmuxGid }).catch(() => "");
      const gate = pane ? classifyGate(pane) : null;
      // Sticky: the refusal scrolls away while the owner keeps chatting; it clears when RC comes up or on a restart.
      if (id === this.credential?.agent && rcDisabledByOrg(pane)) this.rcOrgDisabled = true;
      const prev = this.menuGateState.get(id) ?? { hash: "", staticTicks: 0, drives: 0, surfaced: false };
      if (gate === "rc-menu") {
        this.menuStuck.delete(id); // unstickWatchdog's: it closes this menu after a minute
        continue;
      }
      if (!gate) {
        this.menuStuck.delete(id); // no known gate up → not stuck on our account
        // 3c tripwire: a numbered selection menu (❯ 1.) the classifier does NOT recognize, sitting
        // static → warn once. This is the "the CLI changed its menu and we didn't notice" alarm.
        const looksMenu = pane ? /❯\s*\d/.test(pane) && !agentGone(pane) : false;
        if (looksMenu) {
          const uh = paneHash(pane);
          const u = this.menuUnknown.get(id);
          const uticks = u && u.hash === uh ? u.ticks + 1 : 0;
          const warned = u?.warned === true && u.hash === uh;
          if (uticks >= 5 && !warned) {
            this.log.warn("menu_watchdog_unknown_gate", { agent: id, window: w, sample: pane.slice(-160) });
            this.menuUnknown.set(id, { hash: uh, ticks: uticks, warned: true });
            this.menuStuck.set(id, "an unrecognized prompt"); // surface — better than a silent hang
          } else {
            this.menuUnknown.set(id, { hash: uh, ticks: uticks, warned });
          }
        } else {
          this.menuUnknown.delete(id);
        }
        // Cleared — reset so a future gate starts fresh.
        if (prev.hash || prev.drives || prev.surfaced) this.menuGateState.set(id, { hash: "", staticTicks: 0, drives: 0, surfaced: false });
        continue;
      }
      this.menuUnknown.delete(id); // a known gate → not "unknown"
      const h = paneHash(pane);
      const staticTicks = h === prev.hash ? prev.staticTicks + 1 : 0;
      const drives = h === prev.hash ? prev.drives : 0; // a changed pane = progress; reset the drive count
      const st = { hash: h, staticTicks, drives, surfaced: prev.surfaced && h === prev.hash };
      if (staticTicks < STATIC_TICKS) {
        this.menuGateState.set(id, st);
        continue;
      }
      // "Do you want to proceed" is an owner decision we must NOT answer — surface it straight away
      // instead of burning the drive budget on a no-op. A rejected OAuth code past the auto-retry above
      // (an authed agent's re-login, or the cap) gets the same immediate surface. On claude 2.1.296 Enter
      // returns to "Paste code here" with the SAME link (scratch pod, 2026-10-15); the cockpit flags the
      // rejected code by its 20 s timeout. A rejected code during the FIRST sign-in: press Enter ourselves —
      // bounded. An authed agent's re-login stays the owner's call (below).
      if (gate === "oauth-retry") {
        const now = Date.now();
        const times = this.oauthRetries.get(id) ?? [];
        if (oauthRetryAllowed(times, now, existsSync(this.credPathFor(id)))) {
          this.oauthRetries.set(id, [...times.filter((t) => now - t < 10 * 60_000), now]);
          this.menuGateState.set(id, { ...st, drives: 0 });
          this.codeRejections++;
          this.log.warn("login_oauth_retry_auto", { agent: id, window: w, attempt: times.length + 1 });
          execFile("tmux", ["send-keys", "-t", target, "Enter"], { uid: this.tmuxUid, gid: this.tmuxGid }, () => {});
          continue;
        }
      }
      if (gate === "proceed" || gate === "oauth-retry") {
        if (gate === "oauth-retry" && !st.surfaced) this.codeRejections++;
        if (!st.surfaced) this.log.warn("menu_watchdog_needs_owner", { agent: id, gate, window: w });
        this.menuStuck.set(id, gateLabel(gate));
        this.menuGateState.set(id, { ...st, surfaced: true });
        continue;
      }
      if (st.drives >= MAX_DRIVES) {
        // Gave up driving — surface it as a "needs you" (health issue) rather than looping forever.
        if (!st.surfaced) {
          this.log.warn("menu_watchdog_gave_up", { agent: id, gate, window: w });
          st.surfaced = true;
        }
        this.menuStuck.set(id, gateLabel(gate));
        this.menuGateState.set(id, st);
        continue;
      }
      this.menuStuck.delete(id); // we're actively driving it — not stuck
      st.drives += 1;
      this.menuGateState.set(id, st);
      this.log.warn("menu_watchdog_drove", { agent: id, gate, drive: st.drives, window: w });
      void this.driveGate(gate, target, id);
    }
  }

  /** Per Claude agent: the unstick state machine (agent-unstick.ts). In memory — a pod-agent restart
   * starts the clocks over, which only delays a fix by a minute (or 15 for a frozen turn). */
  private readonly unstick = new Map<string, UnstickState>();

  private async unstickWatchdog(): Promise<void> {
    const now = Date.now();
    const disk = sessionStateFromDisk(now);
    for (const id of this.agentsHere()) {
      if (id === "codex") continue;
      const w = this.windowForAgent(id);
      if (w == null) continue;
      const target = `${this.session.sessionName}:${w}`;
      const pane = await capturePane(target, { uid: this.tmuxUid, gid: this.tmuxGid }).catch(() => "");
      if (!pane) continue;
      // The session file is the primary Claude's; an added Claude's own state isn't separable from it.
      const primary = id === this.credential?.agent;
      const prev = this.unstick.get(id) ?? freshUnstick(now);
      const busy = primary && disk.rawStatus === "busy" && /esc to interrupt/i.test(pane);
      // Walking every transcript is not free: only once the turn has been busy long enough to matter.
      const activityAgeMs = busy && prev.busySince !== null && now - prev.busySince >= STALL_MS ? lastAgentActivityMs(now) : null;
      const { action, state } = stepUnstick(prev, {
        now,
        screen: readScreen(pane, primary ? disk.waitingFor : undefined),
        hash: paneHash(pane),
        busy,
        activityAgeMs,
      });
      if (state.alert && state.alert !== prev.alert) this.log.warn("agent_stuck_needs_owner", { agent: id, issue: state.alert.issue });
      this.unstick.set(id, state);
      if (action === "dismiss") void this.dismissRcMenu(id, target);
      if (action === "restart" && primary) void this.restartStalledAgent(id, target);
    }
  }

  /** Esc on the Remote Control menu = "Continue" whatever the cursor is on. Re-check the screen right
   * before the key (Esc on a running turn would interrupt it), then confirm it closed. */
  private async dismissRcMenu(id: string, target: string): Promise<void> {
    const tmuxOpts = { uid: this.tmuxUid, gid: this.tmuxGid };
    if (classifyGate(await capturePane(target, tmuxOpts).catch(() => "")) !== "rc-menu") return;
    await new Promise<void>((r) => execFile("tmux", ["send-keys", "-t", target, "Escape"], tmuxOpts, () => r()));
    await new Promise((r) => setTimeout(r, 1500));
    const closed = classifyGate(await capturePane(target, tmuxOpts).catch(() => "")) !== "rc-menu";
    this.log.warn("agent_unstuck", { agent: id, screen: "rc-menu", key: "Escape", closed });
    if (closed) this.noteSelfFix(id, "unstuck:rc-menu");
  }

  /** A turn frozen 15 min: the /agent/restart respawn (resumes with --continue), then the greeter
   * re-links remote control and gives the agent a turn to pick up where it stopped. */
  private async restartStalledAgent(id: string, target: string): Promise<void> {
    if (!this.agentCommandFor) return;
    this.log.warn("agent_stalled_restart", { agent: id });
    this.noteSelfFix(id, "restarted:stalled");
    await new Promise<void>((r) =>
      execFile("tmux", ["respawn-pane", "-k", "-t", target, this.agentCommandFor!(id)], { uid: this.tmuxUid, gid: this.tmuxGid }, () => r()),
    );
    if (!this.greeter || existsSync(CLAUDE_RC_OFF) || this.primaryLoginExpired()) return;
    await runGreeter({
      ...this.greeter,
      kickoffTrigger: undefined,
      resumeTrigger:
        "Podway restarted you: your last turn showed thinking for 15 minutes without any progress. " +
        "Pick up where you stopped. If the owner sent a message you have not answered, answer it now.",
      sessionName: target,
      uid: this.tmuxUid,
      gid: this.tmuxGid,
      logger: this.log,
      traceFile: "/home/dev/.podway-greeter.log",
      respawnCommand: this.authedRespawn?.command,
    }).catch((e) => this.log.error("agent_stalled_greeter_failed", { err: e }));
  }

  /** A self-fix the owner should see in the pod's timeline: rides /healthz `repairs` → a pod_repaired event. */
  private noteSelfFix(target: string, reason: string): void {
    this.recentRepairs.push({ target, reason, at: new Date().toISOString() });
    if (this.recentRepairs.length > 20) this.recentRepairs.shift();
  }

  /** Drive one classified gate in a specific window. Reuses the proven login-menu driver; sends the
   * exact keystrokes the greeter uses for the others; deliberately does NOT auto-answer `proceed`
   * (owner decision — the surfaced "needs you" via menuWatchdog is the handling). */
  private async driveGate(gate: GateKind, target: string, agentId: string): Promise<void> {
    const send = (args: string[]) =>
      new Promise<void>((resolve) =>
        execFile("tmux", args, { uid: this.tmuxUid, gid: this.tmuxGid }, () => resolve()),
      );
    try {
      if (gate === "login-menu" || gate === "api-key") {
        // driveLoginMenu handles BOTH: it dismisses the api-key prompt then accepts the subscription
        // method. Re-arm the one-shot guards so a re-spawned primary is drivable again.
        this.loginDriven.delete(agentId);
        if (agentId === this.credential?.agent) this.loginAssistantStarted = false;
        await driveLoginMenu({ sessionName: target, uid: this.tmuxUid, gid: this.tmuxGid, logger: this.log });
      } else if (gate === "bypass") {
        // The bypass-permissions gate: answer "2" (Yes, accept) then Enter — same as the greeter.
        await send(["send-keys", "-t", target, "-l", "2"]);
        await send(["send-keys", "-t", target, "Enter"]);
      } else if (gate === "trust") {
        // Folder-trust prompt for the owner's own ~/work — accept (Enter takes the default).
        await send(["send-keys", "-t", target, "Enter"]);
      } else if (gate === "login-continue") {
        // "Login successful. Press Enter to continue…" — a dismiss-with-Enter confirmation, so the agent
        // reaches its prompt instead of sitting at a dialog the card reads as "Needs you".
        await send(["send-keys", "-t", target, "Enter"]);
      }
      // gate === "proceed": intentionally not answered — surfaced as "needs you" instead.
    } catch (e) {
      this.log.warn("menu_watchdog_drive_failed", { agent: agentId, gate, err: String(e) });
    }
  }

  /**
   * Context-overflow watchdog. A screenshot-heavy 24/7 session fills the context with un-compactable
   * base64 image tool-results and every turn then dies with "prompt is too long" — the agent is alive
   * but can't take a turn, and no menu is up, so menuWatchdog never sees it (makore.app dev, 2026-09-10,
   * recovered by hand). This detects that dead-end (`atContextLimit`), debounces it so a transient
   * retry doesn't trip it, and — once — runs the same recovery a human ran: trim the image blobs from
   * the transcript, restart so the agent re-reads it, `/compact`, and surface a note if it had to reset
   * fresh. Codex excluded (its TUI isn't reliably pane-scrapeable, per signals.ts). */
  private async contextWatchdog(): Promise<void> {
    const CONTEXT_STATIC_TICKS = 3; // ~9s at a 3s tick — long enough that a self-retrying transient clears first
    for (const id of this.agentsHere()) {
      if (id === "codex") continue;
      const w = this.windowForAgent(id);
      if (w == null) continue;
      const target = `${this.session.sessionName}:${w}`;
      const pane = await capturePane(target, { uid: this.tmuxUid, gid: this.tmuxGid }).catch(() => "");
      if (!pane || !atContextLimit(pane)) {
        this.contextLimitTicks.delete(id);
        // Retire the "conversation was reset" notice once the agent has been healthy past a grace window
        // after the reset. The flag is otherwise cleared only by a LATER trimmable overflow or a pod
        // restart, so on a healthy 24/7 pod the one-time notice lingered for days (velsa, 2026-09-13).
        const resetAt = this.contextReset.get(id);
        if (resetAt !== undefined && Date.now() - resetAt > CONTEXT_RESET_NOTICE_TTL_MS) this.contextReset.delete(id);
        continue;
      }
      const ticks = (this.contextLimitTicks.get(id) ?? 0) + 1;
      this.contextLimitTicks.set(id, ticks);
      if (ticks < CONTEXT_STATIC_TICKS) continue;
      if (this.contextRecovering.has(id)) continue; // a run is already in flight — never re-enter (it sleeps for minutes)
      this.contextRecovering.add(id);
      this.log.warn("agent_context_limit_detected", { agent: id, window: w });
      void this.runContextRecovery(id, target, w).finally(() => this.contextRecovering.delete(id));
    }
  }

  /** A clone replaced ~/work: respawn the primary agent the way /agent/restart does (`respawn-pane -k`
   * with the boot command), then have the greeter re-link remote control (so the Claude app shows the
   * NEW repo) and type the repo-switch note as its resume turn. The greeter drives Claude only. */
  private async restartAgentForRepoSwitch(repo: string, replaced: boolean): Promise<void> {
    const agent = this.declaredAgents[0] || "claude-code";
    const w = this.windowForAgent(agent);
    if (w == null || !this.agentCommandFor || !this.agentWanted(agent)) return; // no agent to restart or tell
    const target = `${this.session.sessionName}:${w}`;
    await onRepoCloned(repo, replaced, {
      restartAgent: () =>
        new Promise<void>((resolve) =>
          execFile("tmux", ["respawn-pane", "-k", "-t", target, this.agentCommandFor!(agent)], { uid: this.tmuxUid, gid: this.tmuxGid }, () => resolve()),
        ),
      typeNote: async (note) => {
        if (agent === "codex") return this.ensureCodexDaemon("repo_switch");
        if (!this.greeter || existsSync(CLAUDE_RC_OFF) || this.primaryLoginExpired()) return;
        await runGreeter({
          ...this.greeter,
          kickoffTrigger: undefined,
          resumeTrigger: note,
          sessionName: target,
          uid: this.tmuxUid,
          gid: this.tmuxGid,
          logger: this.log,
          traceFile: "/home/dev/.podway-greeter.log",
          respawnCommand: this.authedRespawn?.command,
        });
      },
    });
    this.log.info("repo_switch_agent_restarted", { repo, agent, window: w });
  }

  /** Run the recovery ladder for one agent, out of band from the tick (it sleeps minutes). Wires the
   * pure orchestrator (context-recovery.ts) to this pod's real tmux/transcript; the orchestrator owns
   * the cooldown + the ladder order. On a fresh-session fallback, records the owner-visible note. */
  private async runContextRecovery(agentId: string, target: string, window: number): Promise<void> {
    this.contextLimitTicks.set(agentId, 0); // the ladder now owns it; let a fresh detection re-arm afterwards
    const state = this.recoveryState.get(agentId) ?? { lastRecoveryAt: 0 };
    this.recoveryState.set(agentId, state);
    const tmux = (args: string[]) =>
      new Promise<void>((resolve) =>
        execFile("tmux", args, { uid: this.tmuxUid, gid: this.tmuxGid }, () => resolve()),
      );
    const outcome = await recoverContextOverflow(
      {
        // The stuck session's transcript: newest .jsonl for the agent's cwd (~/work). The trim targets
        // the active session precisely rather than a fleet-wide guess.
        findTranscript: async () => newestClaudeTranscript("/home/dev/work"),
        // Same respawn the /agent/restart endpoint uses — resumes via the boot command's `--continue`,
        // so the agent re-reads the now-trimmed transcript. A context-overflowed session is authed
        // (it was working), so no /login drive is needed here.
        restartAgent: async () => {
          if (!this.agentCommandFor) return;
          await tmux(["respawn-pane", "-k", "-t", target, this.agentCommandFor(agentId)]);
        },
        sendCompact: async () => {
          await tmux(["send-keys", "-t", target, "-l", "/compact"]);
          await tmux(["send-keys", "-t", target, "Enter"]);
        },
        readPane: async () =>
          stripAnsiText(await capturePane(target, { uid: this.tmuxUid, gid: this.tmuxGid }).catch(() => "")),
        log: (event, data) => this.log.warn(event, { agent: agentId, window, ...data }),
        now: Date.now,
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      },
      state,
    ).catch((e) => {
      this.log.warn("agent_context_recover_failed", { agent: agentId, err: String(e) });
      return "cooldown" as const;
    });
    if (outcome === "reset-fresh") this.contextReset.set(agentId, Date.now());
    else if (outcome === "recovered") this.contextReset.delete(agentId);
  }

  /** Append a timestamped snapshot whenever the terminal screen changes, capped so
   * it can't grow unbounded. Best-effort — recording must never break the tick. */
  private recordPane(pane: string): void {
    const hash = paneHash(pane);
    if (hash === this.lastPaneHash) return;
    this.lastPaneHash = hash;
    this.lastPaneChangeAt = Date.now();
    try {
      appendFileSync(TERMINAL_LOG, `\n=== ${new Date().toISOString()} ===\n${pane}\n`);
      if (statSync(TERMINAL_LOG).size > TERMINAL_LOG_CAP) {
        const buf = readFileSync(TERMINAL_LOG);
        writeFileSync(TERMINAL_LOG, buf.subarray(buf.length - Math.floor(TERMINAL_LOG_CAP / 2)));
      }
    } catch {
      // best-effort; disk hiccup or race must not break the status tick
    }
  }

  /** Login→kickoff handoff: respawn the window once credentials appear, then
   * greet the fresh authed session. */
  private maybeRespawnAuthed(): void {
    const r = this.authedRespawn;
    const credsPath = r?.credsPath ?? this.credential?.path;
    if (!credsPath) return;

    // A login that dies MID-LIFE counts too, not just a pod that booted unauthenticated.
    // `bootedUnauthed` is evaluated once at construction, so before this the resume could only fire
    // on a cold unauthed boot — never on the common case of a login dying weeks in.
    //
    // The trigger is `credsWentBad`, which is set from the PANE watchdog (primaryNeedsReauth), NOT
    // from the credential file. The file is not trustworthy here: when claude fails to refresh it
    // REWRITES the credential without an `expiresAt`, and credentialState computes
    // `expired = expiresAt != null && expiresAt < now`, so a DEAD login reads back as
    // `expired:false, authed:true`. Watching the file therefore never sees the failure at all
    // (observed on test:1, 2026-09-05: pane said "Login expired · Please run /login" while the file
    // read healthy). The pane is where the truth is, and the watchdog already computes it.
    const cs = existsSync(credsPath) ? credentialState(this.credential?.agent ?? "claude", credsPath) : null;
    const usable = cs?.authed === true;
    if (!usable || this.primaryNeedsReauth) {
      // Login is dead right now — by the file OR by what the pane says. Remember it and RE-ARM:
      // `respawned` alone is once-per-process, and a pod is renewed many times over its life.
      this.credsWentBad = true;
      this.respawned = false;
      return;
    }
    // A relogin in flight owns the login: respawning now would kill the agent mid-renewal. The landing
    // check in refreshAgentAuthValues calls back here once the new credential is in.
    if (this.reconnectInFlight.has(this.credential?.agent ?? "claude-code")) return;
    if (!this.bootedUnauthed && !this.credsWentBad) return; // authed all along — nothing to resume
    if (this.respawned) return;
    if (this.credsWentBad && this.badCredsHash != null && cs!.hash === this.badCredsHash) {
      // Same credential as when it "went bad": nothing was renewed, so there is nothing to resume onto.
      this.log.warn("respawn_skipped_same_credential", { session: this.session.sessionName });
      this.credsWentBad = false;
      this.badCredsHash = null;
      return;
    }
    this.respawned = true;
    this.credsWentBad = false;
    this.badCredsHash = null;
    // No kickoff to respawn into (OSS/bare pod): the CLI is already running in the now-authed
    // window, so DON'T respawn it — just greet it to enable remote control (RC = claude↔claude.ai,
    // not gateway-dependent, so it works for a local pod too). Without this a signed-in
    // kickoff-less pod sat forever at "Enabling remote control…".
    if (!r) {
      const id = this.credential?.agent;
      if (id && this.onConnect() && !this.signins.has(id) && this.agentWindowIndex != null && this.agentCommandFor) {
        // Signed in from a shell, not through Connect: the agent's window is a plain shell, so start the agent there.
        void this.respawnWindow(this.agentWindowIndex, this.agentCommandFor(id)).then(() => {
          this.startGreeter();
          this.ensureCodexDaemon("post-login");
        });
        return;
      }
      this.log.info("post_login_greet", { session: this.session.sessionName, kickoff: false });
      this.startGreeter(); // no-ops for codex
      this.ensureCodexDaemon("post-login");
      return;
    }
    this.log.info("kickoff_respawn", { session: this.session.sessionName });
    execFile(
      "tmux",
      ["respawn-window", "-k", "-t", this.agentTarget(), r.command],
      { uid: this.tmuxUid, gid: this.tmuxGid },
      (err) => {
        if (err) this.log.error("kickoff_respawn_failed", { err });
        else {
          this.startGreeter(); // no-ops for codex
          this.ensureCodexDaemon("post-login"); // auth.json just appeared → start the daemon
        }
      },
    );
  }

  /** Drive the `claude /login` method menu once (unauthed boot) so the sign-in
   * URL prints — for the web terminal AND the launch wizard. Fire-and-forget. */
  private startLoginAssistant(): void {
    if (this.loginAssistantStarted) return;
    this.loginAssistantStarted = true;
    void driveLoginMenu({
      sessionName: this.agentTarget(),
      uid: this.tmuxUid,
      gid: this.tmuxGid,
      logger: this.log,
    }).catch((e) => this.log.error("login_assistant_failed", { err: e }));
  }

  /** Drive the `claude /login` method menu in an ADDED agent's own window, so its
   * sign-in URL actually prints — the pod-level login assistant only ever ran
   * against the primary. Without this the cockpit had nothing to link to and the
   * user was pushed into the terminal (regression caught 2026-07-29). Once per
   * agent per process; no-ops for an already-signed-in agent. */
  private driveAddedAgentLogins(): void {
    for (const id of this.agentsOnPod()) {
      if (id === this.credential?.agent || id === "codex") continue; // primary has its own path; codex self-prints
      if (this.loginDriven.has(id)) continue;
      if (existsSync(this.credPathFor(id)) || !this.agentWanted(id)) continue; // startSignin drives its own
      const w = this.windowForAgent(id);
      if (w == null) continue;
      this.loginDriven.add(id);
      this.log.info("added_agent_login_menu", { agent: id, window: w });
      void driveLoginMenu({
        sessionName: `${this.session.sessionName}:${w}`,
        uid: this.tmuxUid,
        gid: this.tmuxGid,
        logger: this.log,
      }).catch((e) => this.log.warn("added_agent_login_menu_failed", { agent: id, err: String(e) }));
    }
  }

  /**
   * Bring an ADDED Claude all the way from "signed in" to "remote control on",
   * using the SAME machinery the primary agent has had since the login flow was
   * hardened — not a thinner parallel copy (which is exactly how a fixed bug came
   * back: the added agent sat at "Login successful. Press Enter to continue…"
   * because nothing respawned its login process; found live 2026-07-29).
   *
   * Three steps, in order, once per agent:
   *  1. respawn its window (kills the `claude /login` process, starts the CLI);
   *  2. run the FULL greeter against that window — same waiting, bypass-gate
   *     answering, dead-agent restart and RC verification the primary gets;
   *  3. its RC session URL is then captured per-agent (refreshAgentAuthValues).
   */
  private advanceAddedAgents(): void {
    if (!this.agentCommandFor) return;
    for (const id of this.agentsOnPod()) {
      if (id === this.credential?.agent || id === "codex") continue;
      if (!existsSync(this.credPathFor(id))) continue; // still signing in
      const w = this.windowForAgent(id);
      if (w == null) continue;
      const target = `${this.session.sessionName}:${w}`;
      const command = this.agentCommandFor(id);

      // 1. Kill the login process and restart the CLI in that window.
      if (!this.loginRespawned.has(id)) {
        this.loginRespawned.add(id);
        this.log.info("added_agent_login_respawn", { agent: id, window: w });
        execFile(
          "tmux",
          ["respawn-window", "-k", "-t", target, command],
          { uid: this.tmuxUid, gid: this.tmuxGid },
          (err) => {
            if (err) {
              this.log.error("added_agent_login_respawn_failed", { agent: id, err: String(err) });
              this.loginRespawned.delete(id); // let the next tick retry
              return;
            }
            this.startAddedAgentGreeter(id, target, command);
          },
        );
        continue;
      }
      // Boot-time case: already authed, window already running the CLI — greet it.
      this.startAddedAgentGreeter(id, target, command);
    }
  }

  /** Step 2: the full greeter (RC + verification + safety), once per agent. */
  private startAddedAgentGreeter(id: string, target: string, respawnCommand: string): void {
    if (this.rcEnabled.has(id)) return;
    this.rcEnabled.add(id);
    this.log.info("added_agent_rc_enable", { agent: id, target });
    void runGreeter({
      rcTitle: sanitizeSessionName(this.displayName),
      // An added agent in api-key mode also boots on the key → same accept-the-prompt.
      agentAuth: this.agentAuthMode(),
      sessionName: target,
      uid: this.tmuxUid,
      gid: this.tmuxGid,
      logger: this.log,
      traceFile: "/home/dev/.podway-greeter.log",
      // No kickoff/resume trigger: an added agent joins a worked-in pod — RC only.
      // respawnCommand lets the greeter restart a DEAD agent instead of typing at
      // the bash prompt its corpse left behind (same protection as the primary).
      respawnCommand,
      greetedMarkerPath: `/home/dev/.podway-greeted-${id}`,
      // Per-agent RC-session-identity state: an added agent runs on its own tmux window
      // with its own RC session, so it must not share the primary's hash file (that would
      // make each agent's rename decision leak into the other's).
      rcSessionHashPath: `/home/dev/.podway-rc-session-hash-${id}`,
    }).catch((e) => {
      this.rcEnabled.delete(id); // allow a retry on a later tick
      this.log.warn("added_agent_rc_failed", { agent: id, err: String(e) });
    });
  }

  /** Run the greeter once per process against an authed session (fire-and-forget;
   * it does its own waiting, verification, and give-up logging). */
  /** The primary agent's login has hit its HARD expiry (refresh token dead). Driving `/remote-control`
   * into a logged-out agent can never succeed — it's refused — so the greeter would burn its bounded
   * 3×/30s retry budget and re-arm on every resume (the afisha loop). Skip it; the cockpit's
   * loginExpired detection + Reconnect own recovery. Fail OPEN (unreadable creds → not expired) so a
   * transient read error never silently disables RC for a healthy login. */
  /** One RC title sync pass — skipped while RC is yielded to T3 or the login is expired. Never throws. */
  private async syncRcTitle(): Promise<void> {
    if (this.rcTitleBusy || !this.greeter || !this.credential) return;
    if (existsSync(CLAUDE_RC_OFF) || this.primaryLoginExpired()) return;
    this.rcTitleBusy = true;
    try {
      await syncRcTitles({
        sessions: liveBridgeSessions(),
        podTitle: this.greeter.rcTitle,
        token: readAccessToken(this.credential.path),
        log: (event, detail) => this.log.info(event, detail),
        failed: this.rcTitleFailed,
      });
    } catch {
      /* syncRcTitles never throws; belt and braces for a timer callback */
    } finally {
      this.rcTitleBusy = false;
    }
  }

  private primaryLoginExpired(): boolean {
    if (!this.credential) return false;
    try {
      return credentialState(this.credential.agent, this.credential.path).expired;
    } catch {
      return false;
    }
  }

  /** Is the `t3-code` startup command registered? That declaration is what makes a T3 handover
   * durable across restarts, so it — not a live process — is the honest witness for "an external
   * harness owns Claude here". Unreadable/malformed file ⇒ treat as NOT registered only when the
   * file is genuinely absent; a read error means we cannot prove the orphan, so we assume it IS
   * registered and leave the marker alone (never clear on ambiguity). */
  private t3StartupRegistered(): boolean {
    try {
      const raw = readFileSync(PODWAY_STARTUP_JSON, "utf8");
      return /"slug"\s*:\s*"t3-code"/.test(raw);
    } catch (e) {
      // ENOENT is a real answer: `startup add` creates the file, so no file ⇒ nothing registered.
      return (e as NodeJS.ErrnoException)?.code !== "ENOENT";
    }
  }

  /** Clear an RC-off sentinel that no external harness justifies (see `isOrphanedRcYield`). Runs at
   * boot, BEFORE the greeter reads the marker, so a pod stranded by a failed T3 enable heals itself
   * on its next restart instead of silently never greeting again. */
  private healOrphanedRcYield(): void {
    if (!isOrphanedRcYield({
      markerExists: existsSync(CLAUDE_RC_OFF),
      t3StartupRegistered: this.t3StartupRegistered(),
    })) return;
    try {
      rmSync(CLAUDE_RC_OFF, { force: true });
      this.log.info("rc_yield_orphan_cleared", { marker: CLAUDE_RC_OFF });
    } catch (e) {
      this.log.error("rc_yield_orphan_clear_failed", { err: e });
    }
  }

  private startGreeter(): void {
    if (!this.greeter || this.greeterStarted) return;
    if (existsSync(CLAUDE_RC_OFF)) return; // control yielded to an external harness — don't drive Claude RC
    if (this.primaryLoginExpired()) {
      this.log.info("greeter_skip_login_expired", {});
      return; // logged-out agent — don't loop /remote-control into a refusal
    }
    this.greeterStarted = true;
    void runGreeter({
      ...this.greeter,
      sessionName: this.agentTarget(),
      uid: this.tmuxUid,
      gid: this.tmuxGid,
      logger: this.log,
      traceFile: "/home/dev/.podway-greeter.log",
      // Lets the greeter restart a DEAD agent instead of typing into the bash
      // prompt its corpse left behind (see AGENT_EXITED_MARKER in boot.ts).
      respawnCommand: this.authedRespawn?.command,
      // No coldStart flag: whether /rename runs is now decided by RC session identity
      // (rc-session-identity.ts), not by "did the pod-agent process restart" — see runGreeter's
      // rename block. A genuinely fresh/replacement RC session (first boot, image update, crash)
      // still gets renamed; a pod-agent-only restart whose RC session survived does not.
    }).catch((e) => this.log.error("greeter_failed", { err: e }));
  }

  /** Re-enable remote control after a suspend/resume: the process survives the
   * suspend, but RC's upstream connection dies, so the Claude app can't
   * reconnect until `/remote-control` runs again. RC only — never the kickoff. */
  private reenableRemoteControl(gapMs: number, disconnectFirst = false): void {
    if (!this.greeter || !this.credential || !existsSync(this.credential.path)) return;
    if (existsSync(CLAUDE_RC_OFF)) return; // control yielded to an external harness — don't re-drive Claude RC
    if (this.primaryLoginExpired()) {
      this.log.info("rc_reenable_skip_login_expired", { gapMs });
      return; // logged-out agent — don't re-arm the RC loop on every resume
    }
    // Broader than the file-based hard-expiry check above: also catches a LIVE blocking gate
    // (login-menu/oauth-retry) or a live auth failure the credential file hasn't caught up to yet —
    // the exact gap this task closes (a manual /agent/rc-restore or an automatic retry landing while
    // the pane shows a blocking OAuth-retry dialog). The greeter's own pane-safety checks would likely
    // no-op safely anyway, but skipping here means the call is diagnosable as "this is a login
    // problem, not RC-down" instead of a silently-wasted attempt (and every caller of
    // reenableRemoteControl gets this for free through the one choke point).
    if (!shouldAttemptRcRestore(this.primaryRcState())) {
      this.log.info("rc_restore_skipped_login_required", { gapMs });
      return;
    }
    this.log.info("resume_detected_reenabling_rc", { gapMs });
    void runGreeter({
      ...this.greeter,
      // RC only. This fires from startResumeWatch's wall-clock-jump detector, which only
      // observes a gap on a provider whose "suspend" genuinely freezes THIS process in place
      // (Fly's Machines suspend) — the conversation is still on screen and the agent is
      // exactly where it was, so neither the kickoff nor the resume nudge belongs here (that's
      // for a COLD restart, where claude relaunched into a fresh/--continue'd session). Incus's
      // "suspend" is a plain VM stop/start (see incus/provider.ts sleep()) — a full cold boot
      // where this process doesn't survive, so the wall-clock detector never fires there; an
      // Incus wake instead goes through the normal boot()/startGreeter() path like any other
      // cold restart, and the RC-session-identity comparison (rc-session-identity.ts) decides
      // /rename correctly either way from what it actually observes, not from an assumption
      // about which provider preserves the process.
      kickoffTrigger: undefined,
      resumeTrigger: undefined,
      // No explicit rcSessionHashPath: this targets the SAME agentTarget() (and therefore
      // the same RC session) as startGreeter, so it must compare against the SAME identity
      // state — both fall through to the shared DEFAULT_RC_SESSION_HASH_PATH. Suspend/resume
      // thaws the same session, so this naturally reads as "same id" and skips /rename —
      // one mechanism (rc-session-identity.ts) now covers this call site too, rather than a
      // separate coldStart:false special case.
      sessionName: this.agentTarget(),
      uid: this.tmuxUid,
      gid: this.tmuxGid,
      logger: this.log,
      traceFile: "/home/dev/.podway-greeter.log",
      // Lets the greeter restart a DEAD agent instead of typing into the bash
      // prompt its corpse left behind (see AGENT_EXITED_MARKER in boot.ts).
      respawnCommand: this.authedRespawn?.command,
      rcDisconnectFirst: disconnectFirst,
    }).catch((e) => this.log.error("rc_reenable_failed", { err: e }));
  }

  /** Yield BOTH agents' remote-control to an external harness (T3 Code): drop the
   * two RC-off sentinels so boot/resume hooks stop re-driving Claude + Codex, and
   * kill the live Codex daemon. Credentials are untouched — the agents stay signed
   * in and the harness drives them with the same on-disk logins. Durable across
   * restart/resume (the sentinels live on the home volume). */
  private async yieldAgentControl(): Promise<void> {
    mkdirOwned("/home/dev/.podway", this.tmuxUid, this.tmuxGid);
    const stamp = `${new Date().toISOString()}\n`;
    writeFileSync(CLAUDE_RC_OFF, stamp);
    writeFileSync(CODEX_RC_OFF, stamp);
    // Codex RC is a detached daemon — stop it so it isn't fighting the harness.
    // Claude RC is a slash-command state inside the TUI (no separate process to
    // kill); the sentinel stops us RE-establishing it on the next boot/resume.
    await new Promise<void>((resolve) =>
      execFile("pkill", ["-f", "app-server --remote-control"], () => resolve()),
    );
    this.codexRcActive = false;
    this.log.info("agent_rc_yielded", {});
  }

  /** Hand control back from the external harness: clear the sentinels and restart
   * Podway's own remote-control for both agents. Idempotent — safe if control was
   * never yielded. */
  private resumeAgentControl(): void {
    rmSync(CLAUDE_RC_OFF, { force: true });
    rmSync(CODEX_RC_OFF, { force: true });
    // Re-drive Claude RC (the greeter's one-shot may have already run this process,
    // so use the resume path, which re-runs RC-only) and restart the Codex daemon.
    this.reenableRemoteControl(0);
    this.ensureCodexDaemon("rc-resume");
    this.log.info("agent_rc_resumed", {});
  }

  /** Codex's remote-control analog of the greeter: start the app-server DAEMON so
   * the pod is pairable from the Codex app. Unlike Claude's RC (a slash-command
   * typed into the TUI), this is a detached process — no tmux. Requirements: a
   * Codex pod, logged in, and the STANDALONE build present (the npm codex can't
   * daemonize). We start ONLY when it isn't already running: `remote-control start`
   * invalidates outstanding pairing codes, so re-running it while the daemon is up
   * would break a code the user is mid-entry on. After a suspend/resume wake the
   * process is gone (the socket file may linger, stale), so we check the PROCESS,
   * not the socket. Fire-and-forget + idempotent, safe to call on boot, post-login,
   * and every wake. */
  private ensureCodexDaemon(reason: string): void {
    // Codex may be the primary OR an added agent — key off presence + its own
    // creds, not `credential.agent` (which is the primary only; that guard left
    // codex-added-to-a-Claude-pod with no RC daemon, ever).
    if (!this.codexOnPod() || !existsSync(this.credPathFor("codex"))) return;
    if (existsSync(CODEX_RC_OFF)) return; // the owner switched RC off — stay off
    // Codex login hit its hard expiry — the daemon would spawn into a logged-out account and fail on
    // every boot/resume/toggle. Skip; loginExpired detection + Reconnect own recovery. Fail open on an
    // unreadable/absent expiry field (credentialExpired only flags a KNOWN expiry in the past).
    try {
      if (credentialState("codex", this.credPathFor("codex")).expired) {
        this.log.info("codex_rc_skip_login_expired", { reason });
        return;
      }
    } catch {
      /* unreadable → treat as not-expired (fail open) */
    }
    // Mid-copy, `current/codex` already exists but is half-written and not yet the pod user's (EACCES, test:2).
    if (this.codexSeeding) return;
    if (!existsSync(CODEX_STANDALONE)) {
      // Codex added after boot: copy the build in now, then start (init.sh only does it at boot).
      if (!this.codexSeedFailed && codexStandaloneSeedable()) return this.seedCodexStandalone(reason);
      // Once per missing spell, not every 3 s tick (it filled podway ops' journal); /healthz carries
      // codex-runtime-missing to the cockpit meanwhile.
      if (!this.codexNoStandaloneLogged) this.log.warn("codex_rc_no_standalone", { reason, path: CODEX_STANDALONE });
      this.codexNoStandaloneLogged = true;
      return;
    }
    this.codexNoStandaloneLogged = false;
    try {
      if (repairEmptyJsonFile(CODEX_DAEMON_SETTINGS, '{\n  "remoteControlEnabled": true\n}\n', this.tmuxUid, this.tmuxGid))
        this.log.warn("codex_daemon_settings_repaired", { path: CODEX_DAEMON_SETTINGS });
    } catch (e) {
      this.log.warn("codex_daemon_settings_repair_failed", { err: String(e) });
    }
    execFile("pgrep", ["-f", "app-server --remote-control"], (running) => {
      if (!running) return; // exit 0 → a daemon process already exists; leave it (+ its codes)
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        HOME: "/home/dev",
        CODEX_HOME: "/home/dev/.codex",
        PATH: `/home/dev/.local/bin:${process.env.PATH ?? ""}`,
      };
      // Strip the app's OpenAI key so the daemon uses the user's ChatGPT login
      // (auth.json), not usage-based billing — same rationale as boot.ts's CODEX.
      delete env.OPENAI_API_KEY;
      delete env.OPENAI_BASE_URL;
      this.log.info("codex_rc_start", { reason });
      execFile(
        CODEX_STANDALONE,
        // Permissions come from init.sh's persisted Codex defaults. The managed
        // daemon in Codex 0.155.1 drops -c overrides; TUI bypass flags don't reach it.
        ["remote-control", "start"],
        // Run it in the project, not / or /root: sessions the app opens without a folder start here,
        // and the app's "Source folder" kept defaulting to /home/dev (codex-first-class 3.4).
        { env, uid: this.tmuxUid, gid: this.tmuxGid, cwd: "/home/dev/work" },
        (err, stdout) => {
          if (err) {
            this.log.warn("codex_rc_start_failed", { err: String(err) });
            if (++this.codexRcFailStreak === 10)
              void this.autoReport("rc-start", "rc", "Codex remote control keeps failing to start", String(err));
          } else {
            this.codexRcFailStreak = 0;
            this.log.info("codex_rc_started", { out: String(stdout).trim().slice(0, 200) });
          }
        },
      );
    });
  }

  /** Copy the bundle's Codex standalone build onto the volume (once at a time; a failure is not retried
   * until the pod-agent restarts, whose init.sh seeds it again), then start the daemon. */
  private seedCodexStandalone(reason: string): void {
    if (this.codexSeeding) return;
    this.codexSeeding = true;
    this.log.info("codex_standalone_seed", { reason });
    execFile("bash", ["-c", codexStandaloneSeedCommand(undefined, undefined, `${this.tmuxUid ?? 1000}:${this.tmuxGid ?? 1000}`)], { timeout: 300_000 }, (err) => {
      this.codexSeeding = false;
      if (err) {
        this.codexSeedFailed = true;
        this.log.warn("codex_standalone_seed_failed", { err: String(err).slice(0, 300) });
        return;
      }
      this.log.info("codex_standalone_seeded", {});
      this.ensureCodexDaemon(`${reason}-seeded`);
    });
  }

  /** Mint a fresh Codex pairing code the cockpit can show. Ensures the daemon is up
   * (pairing hits its control socket), then runs `remote-control pair --json`. Codes
   * are short-lived (~10 min); the daemon may still be starting, so one retry. The
   * device appears in the Codex app named by hostname (= the pod slug). */
  async codexPairingCode(): Promise<
    | { manualPairingCode: string; pairingCode: string; expiresAt: number; deviceName: string }
    | { error: string }
  > {
    if (!this.codexOnPod() || !existsSync(this.credPathFor("codex")))
      return { error: "Codex isn't signed in on this pod" };
    if (!existsSync(CODEX_STANDALONE)) return { error: "codex standalone build missing" };
    this.ensureCodexDaemon("pair-request"); // no-op if already running
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: "/home/dev",
      CODEX_HOME: "/home/dev/.codex",
      PATH: `/home/dev/.local/bin:${process.env.PATH ?? ""}`,
    };
    delete env.OPENAI_API_KEY;
    delete env.OPENAI_BASE_URL;
    const run = (): Promise<string> =>
      new Promise((resolve, reject) => {
        execFile(
          CODEX_STANDALONE,
          ["remote-control", "pair", "--json"],
          { env, uid: this.tmuxUid, gid: this.tmuxGid, timeout: 20_000 },
          (err, stdout) => (err ? reject(err) : resolve(String(stdout))),
        );
      });
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const j = JSON.parse((await run()).trim());
        if (typeof j.manualPairingCode === "string")
          return {
            manualPairingCode: j.manualPairingCode,
            // The long code the QR wraps: the Codex app scans a URL of the form
            // https://chatgpt.com/codex/pair?pairing_code=<pairingCode> (confirmed
            // by decoding a real desktop-app pairing QR).
            pairingCode: String(j.pairingCode ?? ""),
            expiresAt: Number(j.expiresAt) || 0,
            deviceName: this.freshDisplayName(),
          };
        throw new Error("no manualPairingCode in output");
      } catch (e) {
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 2500)); // daemon may still be coming up
          continue;
        }
        this.log.warn("codex_pair_failed", { err: String(e) });
        return { error: e instanceof Error ? e.message : "pair failed" };
      }
    }
    return { error: "pair failed" };
  }

  /** Is the Codex RC daemon up? pgrep is the honest, version-independent check —
   * the daemon's own state DB does NOT record pairings (see codex-pair-panel.tsx),
   * so this deliberately reports availability, not "an app is paired". */
  private refreshCodexRc(): void {
    execFile("pgrep", ["-f", "app-server --remote-control"], (err) => {
      this.codexRcActive = !err;
      // Auto-heal when down-but-should-be-up: covers an ADDED codex whose
      // device-code login completed later (the login→respawn hook is
      // primary-agent-only). ensureCodexDaemon's guards (creds present, owner
      // hasn't switched RC off) make this a no-op otherwise, and it never
      // touches a RUNNING daemon — so no pairing-code invalidation.
      if (err) this.ensureCodexDaemon("tick-revive");
    });
  }

  /**
   * Bring up the pod-local SOCKS5 relay proxy that apps point `PODWAY_RELAY_PROXY` at.
   *
   * The port is FIXED (not OS-assigned) so the env var can be exported statically at
   * boot, before the agent starts — an app must never have to discover a moving port.
   * Binding is 127.0.0.1 only: this is a pod-local endpoint, never reachable off-pod.
   * With no relay connected every CONNECT is refused cleanly (fail closed), so starting
   * it unconditionally is safe and the variable is simply inert until an owner runs
   * `relay start`.
   */
  private async startRelayProxy(): Promise<void> {
    const port = Number(process.env.PODWAY_RELAY_PROXY_PORT ?? 1080);
    if (!Number.isFinite(port) || port <= 0) return;
    const proxy = new RelayProxy({
      port,
      dial: (host, p) => this.tunnelMux.dial(host, p),
      log: (event, detail) => this.log.info(event, detail ?? {}),
    });
    try {
      await proxy.listen();
      this.relayProxy = proxy;
      this.log.info("relay_proxy_listening", { port });
    } catch (e) {
      // A busy port must not take the pod-agent down — the tunnel is optional.
      this.log.warn("relay_proxy_start_failed", { port, err: String(e) });
    }
  }

  async listen(): Promise<{ host: string; port: number }> {
    // Requests aborted during header parse never reach the handler; destroy the socket rather than
    // let the error surface as an uncaughtException that would crash the agent.
    this.http.on("clientError", (_e, socket) => {
      try { (socket as { destroy?: () => void }).destroy?.(); } catch { /* already gone */ }
    });
    await new Promise<void>((resolve) => this.http.listen(this.opts.port, this.opts.host, resolve));
    this.metrics.start();
    await this.startRelayProxy();
    this.tick = setInterval(() => {
      const now = Date.now();
      const r = idleTickDue({ clients: this.clients.size, sinceActiveMs: now - Math.max(this.lastInterestAt, this.lastPaneChangeAt), skips: this.idleSkips });
      this.idleSkips = r.skips;
      if (r.run) void this.onTick();
    }, this.opts.tickMs);
    // Fast tab-close reflection — only someone watching the tab strip needs it (a tmux spawn per second).
    this.windowTick = setInterval(() => {
      if (this.clients.size > 0) void this.refreshWindows();
    }, 1_000);
    // Cache the agent's window index before the first greet, so agentTarget()
    // resolves to the agent window (not the bare session) from the very start.
    await this.refreshWindows();
    // Before ANY RC path reads the marker: drop it if no harness justifies it. A failed T3 enable
    // can strand it on disk, and every RC path (greeter included) then returns early forever.
    this.healOrphanedRcYield();
    // Already authed at boot (login lives on the pod's volume) → the session
    // starts straight into the agent; greet it. Otherwise the boot ran
    // `claude /login`: drive the method menu so the sign-in URL actually prints
    // (the greeter runs later, after the login→kickoff respawn).
    //
    // A setup-token / api-key pod has NO creds file yet still boots straight into the running agent
    // (the token/key IS the auth — no /login) — so it takes the greet path, not the login-assistant
    // path, or the pod would drive a "Select login method" menu at a session that never shows one
    // (test:2 sat at /login forever, 2026-08-30). The greeter self-guards when RC is yielded to T3.
    const tokenMode =
      this.agentAuthMode() === "setup-token" || this.agentAuthMode() === "api-key";
    if (this.credential && (existsSync(this.credential.path) || tokenMode)) this.startGreeter();
    else if (this.greeter && this.credential && this.agentWanted(this.credential.agent)) this.startLoginAssistant();
    // Codex has no greeter/tmux RC — start its app-server daemon so the pod is
    // pairable from the Codex app. No-ops unless codex + authed + standalone present;
    // when unauthed at boot it starts after login (maybeRespawnAfterLogin).
    this.ensureCodexDaemon("boot");
    // Claude only (the greeter exists only for a Claude primary): keep the app's RC title = Claude's own.
    if (this.greeter && this.credential && this.credential.agent !== "codex" && process.env.PODWAY_RC_TITLE_SYNC !== "0") {
      this.rcTitleTick = setInterval(() => void this.syncRcTitle(), 60_000);
      this.rcTitleTick.unref?.();
    }
    // Watch for suspend/resume so remote control comes back on every wake — for
    // Claude re-run the greeter's /remote-control, for Codex restart the daemon.
    if (this.greeter || this.credential?.agent === "codex") {
      this.stopResumeWatch = startResumeWatch((gap) => {
        this.reenableRemoteControl(gap); // no-ops without a greeter
        this.ensureCodexDaemon(`resume gap=${gap}ms`); // no-ops unless codex
      });
    }
    const addr = this.http.address();
    const port = typeof addr === "object" && addr ? addr.port : this.opts.port;
    return { host: this.opts.host, port };
  }

  /** Current idle in ms (for the control plane / tests). */
  idleMs(): number {
    return this.session.idleMs();
  }

  /** Collect + scrub + append one report to the outbox (pod-bug-reports). Best-effort collectors. */
  private async fileReport(input: ReportInput): Promise<{ ok: boolean; reason?: string }> {
    if (!this.reportLimiter.allow()) return { ok: false, reason: "rate-limited (5 per hour)" };
    // `asDev`: the owner-facing CLI (doctor, startup) runs as the pod user, as an agent would. The system
    // journal is root-only (a real pod: dev got "No entries"), so logs run as the pod-agent itself.
    const run = (cmd: string, asDev = true) =>
      new Promise<string>((resolve) =>
        execFile(
          "bash",
          ["-lc", cmd],
          { ...(asDev ? { uid: this.tmuxUid, gid: this.tmuxGid } : {}), timeout: 20_000, env: { ...process.env, HOME: "/home/dev" } },
          (_e, out, errOut) => resolve(`${String(out)}${String(errOut)}`.slice(-40_000)),
        ),
      );
    const [doctor, startup, logs, system] = await Promise.all([
      run("podway doctor --json 2>&1"),
      run("podway startup list 2>&1"),
      run("journalctl -u podway-agent -n 200 --no-pager 2>&1", false),
      run("df -h /home/dev 2>&1; free -m 2>&1; uptime 2>&1; cat /etc/podway/image-version 2>/dev/null"),
    ]);
    let secrets: string[] = [];
    try {
      secrets = secretValuesFrom(readFileSync(process.env.PODWAY_SECRETS_ENV ?? "/etc/podway/secrets.env", "utf8"));
    } catch {
      /* no secrets file */
    }
    const report = buildReport(
      input,
      { pod: this.displayName ?? "", health: JSON.stringify(this.agentStates()), doctor, startup, logs, system },
      secrets,
      new Date().toISOString(),
    );
    const outbox = process.env.PODWAY_REPORTS_OUTBOX ?? REPORTS_OUTBOX;
    mkdirOwned(pathDirname(outbox), this.tmuxUid, this.tmuxGid);
    appendFileSync(outbox, `${JSON.stringify({ id: randomUUID(), ...report })}\n`);
    if (this.tmuxUid != null && this.tmuxGid != null) {
      try { chownSync(outbox, this.tmuxUid, this.tmuxGid); } catch { /* best-effort */ }
    }
    this.log.info("bug_report_filed", { area: report.area, source: report.source });
    return { ok: true };
  }

  /** A failure the pod-agent detected itself: report once per key per 6h (plus the shared budget). */
  private async autoReport(key: string, area: string, summary: string, detail: string): Promise<void> {
    const last = this.autoReported.get(key) ?? 0;
    if (Date.now() - last < 6 * 3_600_000) return;
    this.autoReported.set(key, Date.now());
    await this.fileReport({ summary, area, detail, source: `auto:${key}` }).catch(() => undefined);
  }

  async close(): Promise<void> {
    if (this.exitTimer) clearTimeout(this.exitTimer);
    if (this.tick) clearInterval(this.tick);
    if (this.windowTick) clearInterval(this.windowTick);
    if (this.rcTitleTick) clearInterval(this.rcTitleTick);
    this.metrics.stop();
    this.remoteSignin.stop("shutdown");
    this.stopResumeWatch?.();
    this.tunnelMux.reset();
    await this.relayProxy?.close();
    this.relayProxy = null;
    for (const ws of this.clients) ws.terminate();
    this.clients.clear();
    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
    // http.close() waits for EVERY open connection to end; a keep-alive client never does.
    const closed = new Promise<void>((resolve) => this.http.close(() => resolve()));
    this.http.closeAllConnections();
    await closed;
    await this.session.killSession();
  }
}

/** The app bundle in /usr/local/lib/podway/current/VERSION (podway-bundle-apply); null when the image has
 * no releases. The server reads it ONCE at start (startedBundleId): /healthz must name the bundle this
 * process runs, never one switched in after it started. */
/** Idle back-off (Phoenix box at load 160 / 24 threads, 2026-12-20): every tick spawns ~9 tmux
 * clients (capture-pane x7, list-windows) and the 1 s window poll 3 more — ~4 forks/s, ~10-15 % of a
 * core per idle pod. Nobody watching and nothing changed for IDLE_AFTER_MS → run only every
 * IDLE_TICK_EVERY-th tick (3 s → 15 s). A WS client, any HTTP request or a pane change is back at
 * full speed on the next tick. */
export const IDLE_AFTER_MS = 2 * 60_000;
export const IDLE_TICK_EVERY = 5;
export function idleTickDue(o: { clients: number; sinceActiveMs: number; skips: number }): { run: boolean; skips: number } {
  if (o.clients > 0 || o.sinceActiveMs < IDLE_AFTER_MS) return { run: true, skips: 0 };
  return o.skips + 1 >= IDLE_TICK_EVERY ? { run: true, skips: 0 } : { run: false, skips: o.skips + 1 };
}

export function currentBundleId(path = "/usr/local/lib/podway/current/VERSION"): string | null {
  try {
    const v = readFileSync(path, "utf8").trim();
    return v || null;
  } catch {
    return null;
  }
}
