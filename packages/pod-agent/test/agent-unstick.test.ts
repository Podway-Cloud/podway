import { describe, expect, it } from "vitest";
import {
  DISMISSES_PER_HOUR,
  freshUnstick,
  readScreen,
  reportedWaitingFor,
  stepUnstick,
  type UnstickObservation,
  type UnstickState,
} from "../src/agent-unstick.js";

// What The Observatory's pane showed for 5 days (claude 2.1.x, 2026-11-25 → 30).
const RC_MENU = `✻ Sautéed for 14s · done 1:30 AM
▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔
   Remote Control

   This session is available in the Claude mobile app and at
   https://claude.ai/code/session_01Rm8n5twk8UqLehpxsyS2Xg.

     Disconnect this session
     Show QR code   Scan with your phone to open this session
   ❯ Continue

   Enter to select · Esc to continue`;

// The same menu on claude 2.1.332, verbatim from emailprices.com's greeter trace (2026-12-01 01:06:30):
// no "Show QR code", and "Esc to close". Open 6 min with nothing closing it, dashboard said "Needs you".
const RC_MENU_2_1_332 = `● The live site is down: none of the startup processes came back after the
  restart. Fixing it now.

  Ran 2 shell commands · 1 failed
▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔
  Remote Control

  /rc connecting…

    Disconnect this session
  ❯ Continue

  ↑/↓ to navigate · Enter to select · Esc to close
`;

// Claude's AskUserQuestion box (autopilot.ts layout).
const QUESTION = `Which color should the header be?
❯ 1. Blue (Recommended)
     The brand color
  2. Red
Enter to select · ↑/↓ to navigate · Esc to cancel`;

const UNKNOWN = `Something new from the CLI
❯ 1. Keep going
  2. Stop here
Enter to confirm · Esc to cancel`;

const BUSY = `● Working on it
✻ Thinking… (16m 2s · esc to interrupt)
────────────────
❯ `;

const MIN = 60_000;

/** Run the step function over a timeline of observations, one per `everyMs`. */
function run(
  obs: Omit<UnstickObservation, "now" | "hash"> & { hash?: string },
  untilMs: number,
  opts: { everyMs?: number; start?: UnstickState; t0?: number } = {},
) {
  const every = opts.everyMs ?? 3_000;
  const t0 = opts.t0 ?? 0;
  let s = opts.start ?? freshUnstick(t0);
  const actions: { at: number; action: string }[] = [];
  for (let now = t0; now <= t0 + untilMs; now += every) {
    const r = stepUnstick(s, { ...obs, hash: obs.hash ?? "h", now });
    s = r.state;
    if (r.action !== "none") actions.push({ at: now - t0, action: r.action });
  }
  return { s, actions };
}

// Captured on podway dev, 2026-12-26: the owner had an open question and was emailed "Claude is stuck".
const QUESTION_2_1_353 = `──────────────────────────────────────────────────
  Ask  Night update   Archive   Submit

  Switch night updates on for everyone?
  ❯ 1. Yes, everyone
       Only idle pods.
    2. Keep it off
       Pods keep old versions until users click Update.
    3. Type something else

  ↑/↓ to navigate · ←/→ to switch · enter to select · esc to cancel
──────────────────────────────────────────────────`;

describe("readScreen", () => {
  it("knows the Remote Control menu", () => expect(readScreen(RC_MENU)).toBe("rc-menu"));
  it("knows the claude 2.1.332 Remote Control menu (Esc to close, no QR code)", () =>
    expect(readScreen(RC_MENU_2_1_332, "dialog open")).toBe("rc-menu"));
  it("never calls a question unknown", () => expect(readScreen(QUESTION, "input needed")).toBe("question"));
  it("knows a question of Claude 2.1.353 (lower-case hint, several questions in tabs)", () =>
    expect(readScreen(QUESTION_2_1_353, "dialog open")).toBe("question"));
  it("flags an unrecognized selection screen", () => expect(readScreen(UNKNOWN)).toBe("unknown"));
  it("flags a dialog the CLI reports but we can't read", () => expect(readScreen("❯ ", "dialog open")).toBe("unknown"));
  it("leaves the other known gates to menuWatchdog", () =>
    expect(readScreen("Do you want to proceed?\n❯ 1. Yes\n  2. No\nEnter to select")).toBeNull());
  it("a working session is no screen", () => expect(readScreen(BUSY)).toBeNull());
  it("does not treat the first-time consent modal as the safe menu (Esc would decline RC)", () =>
    expect(readScreen("Enable Remote Control?\n❯ Enable Remote Control\n  Never mind\nEnter to select · Esc to cancel")).not.toBe("rc-menu"));
});

// Captured 2026-12-01 from "my Actual Budget" and "my OpenClaw": never signed in, emailed as stuck.
const LOGIN = `  Login

  Browser didn't open? Use the URL below to sign in (c to copy)

https://claude.ai/oauth/authorize?code=true&client_id=REDACTED

  Hold Shift (Option in iTerm2, Fn in Terminal.app) while selecting to use
  your terminal's native copy

  Paste code here if prompted
  ╭──────────────────────────────────────────────────────────────────────────╮
  │                                                                          │
  ╰──────────────────────────────────────────────────────────────────────────╯
  Esc to cancel`;

describe("readScreen — sign-in and first-run screens are not stuck", () => {
  it("the Login / paste-code screen, even with Claude's 'dialog open' flag", () => expect(readScreen(LOGIN, "dialog open")).toBeNull());
  it("the theme picker", () =>
    expect(readScreen("Let's get started.\n Choose the text style that looks best with your terminal\n❯ 1. Dark mode ✔\n  2. Light mode\nEnter to confirm · Esc to exit", "dialog open")).toBeNull());
});

describe("reportedWaitingFor — what the dashboard is told", () => {
  it("names the Remote Control menu instead of the CLI's 'dialog open' (read as 'approve a command')", () =>
    expect(reportedWaitingFor("dialog open", readScreen(RC_MENU_2_1_332, "dialog open"))).toBe("remote control menu"));
  it("passes any other dialog through", () => expect(reportedWaitingFor("dialog open", "unknown")).toBe("dialog open"));
});

describe("stepUnstick — the Remote Control menu", () => {
  it("closes it after 60 s, not before", () => {
    const early = run({ screen: "rc-menu", busy: false, activityAgeMs: 0 }, 57_000);
    expect(early.actions).toEqual([]);
    const late = run({ screen: "rc-menu", busy: false, activityAgeMs: 0 }, 60_000);
    expect(late.actions).toEqual([{ at: 60_000, action: "dismiss" }]);
  });

  it("restarts the 60 s clock when the screen changes (someone is using it)", () => {
    let s = freshUnstick(0);
    for (let now = 0; now <= 120_000; now += 3_000) {
      const r = stepUnstick(s, { now, screen: "rc-menu", hash: `h${Math.floor(now / 30_000)}`, busy: false, activityAgeMs: 0 });
      s = r.state;
      expect(r.action).toBe("none");
    }
  });

  it("stops after the hourly cap and asks the owner instead of looping", () => {
    const { s, actions } = run({ screen: "rc-menu", busy: false, activityAgeMs: 0 }, 30 * MIN);
    expect(actions.filter((a) => a.action === "dismiss")).toHaveLength(DISMISSES_PER_HOUR);
    expect(s.alert?.issue).toBe("menu-loop");
  });
});

describe("stepUnstick — screens it must not touch", () => {
  it("never acts on a question, however long it is open, and never alerts", () => {
    const { s, actions } = run({ screen: "question", busy: false, activityAgeMs: 0 }, 3 * 60 * MIN, { everyMs: 30_000 });
    expect(actions).toEqual([]);
    expect(s.alert).toBeNull();
  });

  it("an unknown screen: no keys ever, owner alert after 10 min (once), cleared when it closes", () => {
    const nine = run({ screen: "unknown", busy: false, activityAgeMs: 0 }, 9 * MIN);
    expect(nine.actions).toEqual([]);
    expect(nine.s.alert).toBeNull();
    const ten = run({ screen: "unknown", busy: false, activityAgeMs: 0 }, 10 * MIN, { start: nine.s, t0: 9 * MIN });
    expect(ten.actions).toEqual([]);
    expect(ten.s.alert).toEqual({ issue: "unknown-screen", since: 10 * MIN });
    const later = run({ screen: "unknown", busy: false, activityAgeMs: 0 }, 60 * MIN, { start: ten.s, t0: 19 * MIN });
    expect(later.s.alert).toEqual({ issue: "unknown-screen", since: 10 * MIN }); // same alert, not a new one
    const closed = stepUnstick(later.s, { now: 80 * MIN, screen: null, hash: "x", busy: false, activityAgeMs: 0 });
    expect(closed.state.alert).toBeNull();
  });
});

describe("stepUnstick — stuck thinking", () => {
  it("restarts once after 15 min busy with no transcript progress", () => {
    const { actions } = run({ screen: null, busy: true, activityAgeMs: 20 * MIN }, 20 * MIN);
    expect(actions).toEqual([{ at: 15 * MIN, action: "restart" }]);
  });

  it("does not restart while the transcript moves (a long but working turn)", () => {
    const { actions, s } = run({ screen: null, busy: true, activityAgeMs: 30_000 }, 60 * MIN);
    expect(actions).toEqual([]);
    expect(s.alert).toBeNull();
  });

  it("does not restart an idle agent", () => {
    expect(run({ screen: null, busy: false, activityAgeMs: 5 * 60 * MIN }, 60 * MIN).actions).toEqual([]);
  });

  it("freezes again after the restart → no second restart within the hour, the owner is told", () => {
    const first = run({ screen: null, busy: true, activityAgeMs: 20 * MIN }, 15 * MIN);
    expect(first.actions).toHaveLength(1);
    const again = run({ screen: null, busy: true, activityAgeMs: 20 * MIN }, 30 * MIN, { start: first.s, t0: 15 * MIN + 3_000 });
    expect(again.actions).toEqual([]);
    expect(again.s.alert?.issue).toBe("stalled");
  });

  it("two restarts in 2 h → the third freeze is the owner's", () => {
    let r = run({ screen: null, busy: true, activityAgeMs: 99 * MIN }, 15 * MIN);
    r = run({ screen: null, busy: false, activityAgeMs: 0 }, 50 * MIN, { start: r.s, t0: 16 * MIN });
    r = run({ screen: null, busy: true, activityAgeMs: 99 * MIN }, 20 * MIN, { start: r.s, t0: 70 * MIN });
    expect(r.actions).toEqual([{ at: 15 * MIN, action: "restart" }]); // second restart, > 1 h after the first
    r = run({ screen: null, busy: false, activityAgeMs: 0 }, 5 * MIN, { start: r.s, t0: 91 * MIN });
    r = run({ screen: null, busy: true, activityAgeMs: 99 * MIN }, 20 * MIN, { start: r.s, t0: 97 * MIN });
    expect(r.actions).toEqual([]);
    expect(r.s.alert?.issue).toBe("stalled");
  });
});
