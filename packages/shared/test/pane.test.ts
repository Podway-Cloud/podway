import { describe, it, expect } from "vitest";
import {
  agentGone,
  atBlockingGate,
  atBypassGate,
  paneAcceptsInput,
  classifyGate,
  authFailureInPane,
  atContextLimit, rcDisabledByOrg } from "../src/pane.js";

// The real "Select login method" menu (Claude 2.1.215) that hung velsa's Reconnect, 2026-08-22.
const LOGIN_MENU = `  Login
  Select login method:
  ❯ 1. Claude account with subscription · Pro, Max, Team, or Enterprise
    2. Anthropic Console account · API usage billing`;

// The actual gate text a live pod showed (strategic-squid-1ed0, 2026-07-28).
const BYPASS_GATE = `
WARNING: Claude Code running in Bypass Permissions mode

In Bypass Permissions mode, Claude Code will not ask for your approval before
running potentially dangerous commands.

  ❯ 1. No, exit
    2. Yes, I accept

Enter to confirm · Esc to cancel
`;

// The WORKING status line after acceptance — must NOT be mistaken for the gate.
const WORKING = `
❯ Try "refactor <filepath>"
────────────────────────────
  ⏵⏵ bypass permissions on (shift+tab to cycle)
`;

// The exact live pane on test:1 (2026-08-26/27): a fresh /login attempt whose pasted OAuth code was
// rejected. The credential FILE still parses as unexpired (a prior login), so health reported
// authed:true, rcActive:false — read by the cockpit as "Signed in — turning on remote control…" and by
// automatic RC restore as "just re-run /remote-control", which instead retypes into this dialog
// ("Press Enter to retry" — Enter resubmits the same dead code). Neither reads as recovery: only the
// owner completing a fresh /login can clear it.
const OAUTH_RETRY_GATE = `
 OAuth error: Invalid code. Please make sure the full code was copied
 Press Enter to retry.
`;

describe("atBypassGate", () => {
  it("detects the real acceptance gate", () => {
    expect(atBypassGate(BYPASS_GATE)).toBe(true);
  });

  it("does NOT fire on the working 'bypass permissions on' status line", () => {
    // This is the regression that a naive /bypass permissions/ match would cause:
    // auto-answering a healthy session and injecting a stray keystroke.
    expect(atBypassGate(WORKING)).toBe(false);
  });

  it("needs BOTH the mode warning and the accept choice", () => {
    expect(atBypassGate("Bypass Permissions mode")).toBe(false); // warning alone
    expect(atBypassGate("2. Yes, I accept")).toBe(false); // choice alone
  });

  it("is not confused by a normal prompt", () => {
    expect(atBypassGate('❯ Try "write a test"')).toBe(false);
  });
});

describe("pane safety predicates", () => {
  it("agentGone detects the exited-agent sentinel", () => {
    expect(agentGone("PODWAY-AGENT-EXITED - the agent is NOT running.")).toBe(true);
    expect(agentGone('❯ Try "x"')).toBe(false);
  });

  it("atBlockingGate treats the bypass gate as a gate too", () => {
    // atBypassGate is the specific answerable case; atBlockingGate is the broad
    // 'do not type the kickoff here' guard. The bypass gate is in both.
    expect(atBlockingGate(BYPASS_GATE)).toBe(true);
  });

  // test:1, 2026-08-26/27: nothing recognized this pane as a gate, so paneAcceptsInput said "safe to
  // type" and automatic RC restore retried into it (Enter resubmits the dead code — the "3x" hammering
  // in 0audit). A blocking OAuth error must never look typeable.
  it("atBlockingGate treats a rejected OAuth code retry as a gate — never type into it", () => {
    expect(atBlockingGate(OAUTH_RETRY_GATE)).toBe(true);
  });

  // Claude 2.1.283 AskUserQuestion, captured on test:1 (2026-10-06). Its option cursor is the same `❯`
  // as the prompt, so typing here picked options and the draft check reported "submitted".
  it("an open question box is a blocking gate — never type into it", () => {
    const QUESTION = [" ☐ Pick", "", "Pick A or B?", "", "❯ 1. A", "     Option A.", "  2. B", "     Option B.",
      "  3. Type something.", "────────────────────────────────────────", "  4. Chat about this", "",
      "Enter to select · ↑/↓ to navigate · Esc to cancel"].join("\n");
    expect(atBlockingGate(QUESTION)).toBe(true);
    expect(paneAcceptsInput(QUESTION)).toBe(false);
  });

  it("paneAcceptsInput is false at any gate or dead pane, true at a live prompt", () => {
    expect(paneAcceptsInput(BYPASS_GATE)).toBe(false);
    expect(paneAcceptsInput("PODWAY-AGENT-EXITED")).toBe(false);
    expect(paneAcceptsInput(OAUTH_RETRY_GATE)).toBe(false);
    expect(paneAcceptsInput('❯ Try "x"')).toBe(true);
  });

  it("authFailureInPane catches a LIVE logout the credential file would miss", () => {
    expect(authFailureInPane("Login expired · Please run /login")).toBe(true);
    expect(authFailureInPane("Session initialization failed (worker_auth_expired)")).toBe(true);
    expect(authFailureInPane("Your computer needs to sign in again")).toBe(true);
    // The login-method MENU is not a failure — classifyGate owns that.
    expect(authFailureInPane("  ⎿  Login expired · Please run /login")).toBe(true);
    expect(authFailureInPane(LOGIN_MENU)).toBe(false);
    // An agent TALKING about the error is not the error (podway dev killed its own session, 2026-09-24).
    expect(authFailureInPane('● the old "Login expired · Please run /login" text stays on the screen')).toBe(false);
    expect(authFailureInPane("we saw worker auth failures and the oauth error dialog earlier")).toBe(false);
    // A real error that scrolled far up is no longer live.
    expect(authFailureInPane(["Login expired · Please run /login", ...Array(20).fill("work output")].join("\n"))).toBe(false);
    expect(authFailureInPane('❯ Try "x"')).toBe(false);
  });

  // podway GTM + ogo.co.il prod, 2026-11-13: a Cloudflare 403 page in front of the API read as a logout.
  it("a Cloudflare block (403 Attention Required) is not a logout", () => {
    expect(authFailureInPane("  ⎿  Please run /login · API Error: 403 Attention Required! | Cloudflare")).toBe(false);
    expect(authFailureInPane("  ⎿  Please run /login · API Error: 401 Invalid authentication credentials")).toBe(true);
  });

  // podway ops, 2026-11-08: the agent relayed the sign-in notice and wrote a line starting "Sign in again
  // here." — that line kept the pod flagged "signed out" in a loop while its login was valid.
  it("an agent's own 'Sign in again here…' line is not a logout", () => {
    const pane = [
      "● This is a change from the last notice. Podway now says my login was signed",
      "  out. It did not wait for 15 Nov.",
      "  Sign in again here. It takes about a minute, and the chat is kept:",
      "  https://podway.io/dashboard/pods/public-perch-94af?tab=control&wiz=reconnect:claude-code",
      "✻ Baked for 4s · done 10:15 PM",
      "❯ signed in again",
    ].join("\n");
    expect(authFailureInPane(pane)).toBe(false);
    // The CLI's own forms still count.
    expect(authFailureInPane("  ⎿  Please sign in again")).toBe(true);
    expect(authFailureInPane("Your computer needs to sign in again")).toBe(true);
  });

  // The credential FILE still parses as unexpired (a prior login), so file-based `authed` alone
  // reports fine — this is the live signal that must override it and drive the SAME needsReauth path
  // as a mid-session logout, so the cockpit offers Reconnect instead of "turning on remote control…".
  it("authFailureInPane also catches a rejected OAuth code — the login the credential file can't see failed", () => {
    expect(authFailureInPane(OAUTH_RETRY_GATE)).toBe(true);
  });

  it("classifyGate names which gate is showing (for the menu watchdog)", () => {
    expect(classifyGate(LOGIN_MENU)).toBe("login-menu");
    expect(classifyGate(BYPASS_GATE)).toBe("bypass"); // dual-match wins over the login word
    expect(classifyGate(OAUTH_RETRY_GATE)).toBe("oauth-retry");
    expect(classifyGate("Do you trust the files in this folder?")).toBe("trust");
    expect(classifyGate("Do you want to proceed? ❯ 1. Yes")).toBe("proceed");
    expect(classifyGate("Do you want to use this API key from your environment?")).toBe("api-key");
    expect(classifyGate('❯ Try "x"')).toBeNull(); // a live prompt is not a gate
    expect(classifyGate("⏵⏵ bypass permissions on")).toBeNull(); // the working status line, not the gate
    // The post-login confirmation — sign-in succeeded but the agent sits until Enter; the watchdog
    // must recognize it so it doesn't read as "Needs you" forever (makore.app dev, 2026-08-26).
    expect(classifyGate("Login successful. Press Enter to continue…")).toBe("login-continue");
  });
});

describe("atContextLimit — the context-overflow stuck state", () => {
  it("matches the real dead-end panes (makore.app dev, 2026-09-10)", () => {
    expect(
      atContextLimit(
        "Context limit reached · /compact or /clear to continue · auto-compact is off · /config to turn it on",
      ),
    ).toBe(true);
    expect(atContextLimit("Context low (0% remaining) · Run /compact to compact & continue")).toBe(true);
    expect(atContextLimit("API Error: Prompt is too long")).toBe(true);
  });
  it("does NOT flag a healthy low-context warning or a normal prompt", () => {
    expect(atContextLimit("Context low (25% remaining) · Run /compact to compact & continue")).toBe(false);
    expect(atContextLimit("❯ ")).toBe(false);
    expect(atContextLimit("⏵⏵ bypass permissions on (shift+tab to cycle)")).toBe(false);
  });
});

describe("rcDisabledByOrg — Claude's refusal on a Team/Enterprise org with Remote Control off", () => {
  it("matches Claude's exact wording (a new user's pod, 2026-10-17), and nothing else", () => {
    const pane = "❯ /remote-control Ulpan\n  ⎿  Remote Control is disabled by your organization's policy. Contact your\n     organization admin for access.";
    expect(rcDisabledByOrg(pane)).toBe(true);
    expect(rcDisabledByOrg("Remote Control is disabled by your organisation’s policy.")).toBe(true);
    expect(rcDisabledByOrg("❯ /remote-control Ulpan\n  ⎿  Remote Control active")).toBe(false);
    expect(rcDisabledByOrg("")).toBe(false);
  });
});
