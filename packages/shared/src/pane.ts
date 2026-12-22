/**
 * Safety predicates for "is this tmux pane safe to type into?".
 *
 * These lived in pod-agent's greeter, which is where they were learned the hard way.
 * They are here because the CONTROL PLANE now also types into a live pane (the
 * pre-interrupt handoff request), and the one thing that must not happen is a second
 * implementation of "looks ready to me" drifting from the first. One definition,
 * two callers.
 */

/** The launcher's "agent process is gone, this is a bare shell" sentinel (boot.ts). */
// The pod prints this marker (pod-agent/src/boot.ts) and this matches it server-side. The
// pre-rename PODBAY- spelling was matched here too until 2026-09-04, when every pod on the fleet
// was verified onto an image whose pod-agent emits PODWAY- (13/13, checked per pod, none carrying
// the old marker). Reader-first was the point: the widened regex shipped BEFORE the writer changed,
// so no pod was ever unreadable.
const AGENT_EXITED_RE = /PODWAY-AGENT-EXITED/;

/** In the START command of a window whose agent nobody connected (boot.ts notConnectedCommand): a plain shell.
 * Never on screen, so nothing the owner prints in that shell can fake it or scroll it away. */
export const NO_AGENT_MARKER = "PODWAY_NO_AGENT";

/** Shell (control plane → pod) that prints window `w`'s screen, for the predicates below. A plain shell
 * without an agent reads as `agentGone`, so no caller ever types into it. */
export function capturePaneShell(w: string): string {
  return (
    `tmux capture-pane -p -t main:${w} 2>/dev/null; ` +
    `tmux display-message -p -t main:${w} '#{pane_start_command}' 2>/dev/null | grep -q ${NO_AGENT_MARKER} && echo PODWAY-AGENT-EXITED`
  );
}

/** True when the pane is a plain shell because the agent exited — never type here. */
export function agentGone(paneText: string): boolean {
  return AGENT_EXITED_RE.test(paneText);
}

/**
 * Screens that EAT keystrokes and must never be mistaken for "ready to accept a turn".
 *
 * Readiness keys on the "❯" prompt marker — but Claude also renders "❯" as the selected
 * item of a menu, so a modal looks exactly like an input prompt. That is how the
 * 2026-07-24 outage escalated: the "Bypass Permissions mode" gate showed "❯ 1. No, exit",
 * waitReady declared success, and the greeter typed into a modal whose default answer
 * was "exit". Treat a known gate as NOT ready and let it be answered/seeded, never typed at.
 */
// "enter to select" = a selection UI (Claude's AskUserQuestion, pickers): its option cursor is the same
// `❯` as the prompt, so typing into it picks options — it answered owners' questions (2026-10-06).
const BLOCKING_GATE_RE =
  /bypass permissions mode|do you want to proceed|select login method|use this api key|do you trust the files|yes, i accept|oauth error|enter to select/i;

/** True when the pane is showing a gate that swallows keystrokes — never type here. */
export function atBlockingGate(paneText: string): boolean {
  return BLOCKING_GATE_RE.test(paneText);
}

/**
 * The `--dangerously-skip-permissions` acceptance gate specifically — the one that
 * has stranded pods "stuck after signin on RC" over and over.
 *
 * Verified on a live pod 2026-07-28 (Claude 2.1.215): NO config key or flag
 * suppresses this gate. `bypassPermissionsModeAccepted`, `hasTrustDialogAccepted`,
 * and `--allow-dangerously-skip-permissions` were ALL set/tried and it still
 * appeared. Every prior "fix" seeded a key that does not control this gate, which
 * is why it kept regressing on version bumps. The gate cannot be prevented — it
 * must be ANSWERED.
 *
 * And answering is always correct here: the gate asks "is this a sandboxed
 * container/VM with restricted internet that can be restored if damaged?" — which
 * is the definition of a podway pod. So a greeter that sees this gate accepts it.
 *
 * Requires BOTH the mode warning AND the accept CHOICE so it never matches the
 * working status line ("⏵⏵ bypass permissions on"), which has neither choice.
 */
const BYPASS_ACCEPT_CHOICE_RE = /yes,\s*i\s*accept/i;
export function atBypassGate(paneText: string): boolean {
  return /bypass permissions mode/i.test(paneText) && BYPASS_ACCEPT_CHOICE_RE.test(paneText);
}

/**
 * The single check both callers use before sending keys. Kept as one function so a
 * caller cannot accidentally check one condition and forget the other.
 */
export function paneAcceptsInput(paneText: string): boolean {
  return !agentGone(paneText) && !atBlockingGate(paneText);
}

/**
 * Does this pane hold a LIVE agent TUI, as opposed to a bare shell?
 *
 * Every other predicate here is negative — "not exited", "not gated" — and a plain `bash` pane
 * passes all of them: it carries no exit marker and shows no gate. That was fine while the only way
 * to reach a login was typing into the agent's own pane, because waiting for the login menu doubled
 * as the liveness proof. Once the login moved to its OWN window (so an autonomous agent could not
 * type over the owner's sign-in prompt), that proof was gone and a reconnect beside a dead agent
 * would have reported success — hiding exactly the failure control-plane uses to decide whether to
 * respawn.
 *
 * Keyed on the TUI's own frame: the box-drawing rule it draws around its input, or its footer hint.
 * A shell renders neither. Deliberately loose — this decides "respawn or not", so a false NEGATIVE
 * (an unnecessary respawn) is far cheaper than a false positive (silently leaving a dead agent).
 */
export function looksLikeAgentTui(paneText: string): boolean {
  return /[─━]{8,}/.test(paneText) || /shift\+tab to cycle|bypass permissions/i.test(paneText);
}

/**
 * True when the agent's Claude session has hit the CONTEXT LIMIT and cannot take a turn — the state
 * where every message fails with "prompt is too long". This is how a screenshot-heavy 24/7 session
 * strands (makore.app dev, 2026-09-10): base64 images are un-compactable, so the context only grows
 * and, with auto-compact unable to run, no turn ever succeeds. Matches only the definite dead-end
 * markers — NOT a healthy "context low (12% remaining)" warning, which is normal and self-heals.
 */
const CONTEXT_LIMIT_RE = /context limit reached|prompt is too long|context low \(0% remaining\)/i;
export function atContextLimit(paneText: string): boolean {
  return CONTEXT_LIMIT_RE.test(paneText);
}

/** Which known blocking gate a pane is showing. `atBlockingGate` only says "some gate is up, don't
 * type"; the menu WATCHDOG needs to know WHICH one so it can drive the right answer (or surface an
 * owner-decision one). `bypass` is tested with its dual-match so the working status line never counts;
 * `proceed` is the one we deliberately do NOT auto-answer (owner decision). */
export type GateKind =
  | "login-menu"
  | "api-key"
  | "bypass"
  | "trust"
  | "proceed"
  | "login-continue"
  | "oauth-retry"
  | "rc-menu";
export function classifyGate(paneText: string): GateKind | null {
  // `/remote-control` on an ALREADY-linked session: "Disconnect this session / [Show QR code /] ❯ Continue ·
  // Enter to select · Esc to continue|close". Esc means Continue whatever the cursor is on. Left open it ate
  // every app message for 5 days on The Observatory (2026-11-25 → 30). Not the first-time consent modal
  // ("Enable Remote Control / Never mind"), where Esc declines remote control for good.
  // Claude 2.1.332 dropped "Show QR code" and says "Esc to close" (emailprices.com, 2026-12-01): matching
  // only "Esc to continue" left the menu unrecognized, so nothing closed it and the dashboard said "Needs you".
  if (/Disconnect this session/.test(paneText) && /Esc to (continue|close)/i.test(paneText)) return "rc-menu";
  if (atBypassGate(paneText)) return "bypass";
  if (/select login method/i.test(paneText)) return "login-menu";
  if (/use this api key|custom api key in your environment/i.test(paneText)) return "api-key";
  if (/do you trust the files/i.test(paneText)) return "trust";
  if (/do you want to proceed/i.test(paneText)) return "proceed";
  // The post-login "Login successful. Press Enter to continue…" screen: a dismiss-with-Enter
  // confirmation, NOT an owner decision. Left unhandled it sat forever as `dialog open`, which the
  // dashboard reads as "Needs you" even though sign-in fully succeeded (makore.app dev, 2026-08-26).
  if (/press enter to continue/i.test(paneText)) return "login-continue";
  // A pasted OAuth code the server rejected: "OAuth error: Invalid code … Press Enter to retry."
  // Enter here RESUBMITS the same dead code — it is not a dismiss-and-move-on gate like the one
  // above, so it must stay unanswerable and route to login-required (test:1, 2026-08-26/27).
  if (/oauth error/i.test(paneText)) return "oauth-retry";
  return null;
}

/**
 * The agent's own LIVE auth-failure output — the signal a mid-session logout leaves in the terminal
 * that the credential FILE misses (a refresh that failed while the stored hard-expiry is still in the
 * future). Claude prints "Login expired · Please run /login"; the remote-control worker reports
 * `worker_auth_expired` / "sign in again" (velsa hit both, 2026-08-23). A rejected OAuth code during a
 * fresh /login is the same shape of blind spot — the OLD credential file still parses as unexpired, so
 * file-based `authed` alone reports fine while the pane is stuck needing a human to retry sign-in
 * (test:1, 2026-08-26/27). Kept deliberately specific so it never matches ordinary output. A caller
 * debounces (must persist across ticks) before acting, and clears it the moment the agent reads authed
 * again. `login method` is EXCLUDED — that is the menu (classifyGate handles it), not a failure.
 */
// Matched only at the START of a line (after the CLI's ⎿/●/✗ gutter), in the last lines of the pane.
// It used to match ANYWHERE: an agent merely DISCUSSING these words (a chat about sign-in bugs) read as
// a live logout — the cockpit said "Sign-in expired", then the "recovery" respawn killed the working
// session and claude.ai archived it (podway dev, 2026-09-24). The CLI prints these as their own line.
// A bare "Sign in again" is NOT one of them: podway ops' agent wrote "Sign in again here. It takes about a
// minute…" while relaying the sign-in notice, and that line kept it flagged as signed out in a loop
// (2026-11-08). Only the CLI's own forms count: "needs to sign in again" / "please sign in again".
const AUTH_FAILURE_LINE_RE =
  /^[\s⎿●✗⏺>│|-]*(?:login expired|please run \/login|session initialization failed|oauth error|(?:your computer )?(?:needs to|please) sign in again)|worker[_ ]auth[_ ]expired/i;
const AUTH_FAILURE_TAIL_LINES = 15;
export function authFailureInPane(paneText: string): boolean {
  if (/select login method/i.test(paneText)) return false;
  const tail = paneText.split("\n").filter((l) => l.trim()).slice(-AUTH_FAILURE_TAIL_LINES);
  return tail.some((l) => AUTH_FAILURE_LINE_RE.test(l) && !CLOUDFLARE_BLOCK_RE.test(l));
}
// A Cloudflare block page in front of the API ("API Error: 403 Attention Required! | Cloudflare") makes the
// CLI print "Please run /login · API Error: 403 …" although the login is fine. It flagged podway GTM and
// ogo.co.il prod as signed out and sent the owner a false notice (2026-11-13). Not a logout.
const CLOUDFLARE_BLOCK_RE = /attention required|cloudflare/i;

/** Claude's answer to /remote-control when the login's Claude Team/Enterprise organization has Remote Control
 * switched off: "Remote Control is disabled by your organization's policy." Claude reads that policy when it
 * STARTS, so after an Owner turns it on only a restart picks it up (a new user's pod, 2026-10-17). */
export function rcDisabledByOrg(paneText: string): boolean {
  return /remote control is disabled by your organi[sz]ation.?s policy/i.test(paneText);
}
