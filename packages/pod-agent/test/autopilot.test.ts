import { describe, it, expect } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  decide, freshState, parseQuestionScreen, lastOwnerMessageAt, autopilotTick,
  WAKE_IDLE_MS, WAKE_COOLDOWN_MS, WAKES_PER_DAY, PICK_WAIT_MS, WAKE_TEXT, DEFER_WAIT_MS, DEFER_TEXT, WAKE_WAITING_TEXT, type Observation,
} from "../src/autopilot.js";

const MIN = 60_000;
const T0 = Date.parse("2026-10-11T08:00:00Z");
const obs = (o: Partial<Observation> = {}): Observation => ({
  now: T0, spec: { wake: true, autopick: false }, status: "idle", waitingFor: undefined, idleMs: WAKE_IDLE_MS + MIN,
  workMarker: "m1", lastOwnerMessageAt: null, ...o,
});

// Real screens captured from Claude Code 2.1.283 on test:1 (2026-10-11).
const Q_MULTI_1 = [
  "←  ☐ Color  ☐ Size  ✔ Submit  →",
  "",
  "Which color?",
  "",
  "❯ 1. Blue (Recommended)",
  "     Blue",
  "  2. Red",
  "     Red",
  "  3. Type something.",
  "────────────────────",
  "  4. Chat about this",
  "",
  "Enter to select · Tab/Arrow keys to navigate · Esc to cancel",
].join("\n");
const Q_MULTI_2 = Q_MULTI_1.replace("☐ Color", "☒ Color").replace("Which color?", "Which size?").replace(/Blue/g, "Small").replace(/Red/g, "Large");
const REVIEW = [
  "←  ☒ Color  ☒ Size  ✔ Submit  →",
  "Review your answers",
  " ● Which color?",
  "   → Blue (Recommended)",
  " ● Which size?",
  "   → Small (Recommended)",
  "Ready to submit your answers?",
  "❯ 1. Submit answers",
  "  2. Cancel",
].join("\n");
const Q_SINGLE = [
  "Which pet?",
  "❯ 1. Cat (Recommended)",
  "     Cat",
  "  2. Dog",
  "     Dog",
  "  3. Type something.",
  "Enter to select · ↑/↓ to navigate · Esc to cancel",
].join("\n");

describe("autopilot wake (the pod's own 'next?')", () => {
  it("wakes an idle agent that is not waiting for the owner", () => {
    expect(decide(freshState(), obs()).action.kind).toBe("wake");
  });
  it("never wakes: wake off, agent working, waiting for the owner, or not idle long enough", () => {
    expect(decide(freshState(), obs({ spec: { wake: false, autopick: false } })).action.kind).toBe("none");
    expect(decide(freshState(), obs({ status: "busy" })).action.kind).toBe("none");
    expect(decide(freshState(), obs({ waitingFor: "dialog open" })).action.kind).toBe("none");
    expect(decide(freshState(), obs({ idleMs: WAKE_IDLE_MS - MIN })).action.kind).toBe("none");
  });
  it("respects the cooldown and the daily cap", () => {
    const after = decide(freshState(), obs()).state;
    expect(decide(after, obs({ now: T0 + WAKE_COOLDOWN_MS - MIN, workMarker: "m2" })).action.kind).toBe("none");
    const capped = { ...freshState(), day: "2026-10-11", wakesToday: WAKES_PER_DAY };
    expect(decide(capped, obs({ now: T0 + 5 * 60 * MIN })).action).toEqual({ kind: "none", why: "daily cap" });
  });
  // GTM pod, 2026-10-24: 8 wakes every 20 min from 00:00 used the whole day's budget by 02:27 UTC,
  // so the owner's day had none. Each wake with no owner message since doubles the wait (max 4 h).
  it("backs off on a quiet stretch: 20, 40, 80, 160, then every 4 h", () => {
    let s = freshState();
    const at: number[] = [];
    for (let m = 0; m <= 12 * 60; m++) {
      const r = decide(s, obs({ now: T0 + m * MIN, workMarker: `m${m}` }));
      if (r.action.kind === "wake") at.push(m);
      s = r.state;
    }
    expect(at).toEqual([0, 20, 60, 140, 300, 540]);
  });
  it("an owner message resets the back-off and the day's count", () => {
    let s = freshState();
    for (const m of [0, 20, 60, 140]) s = decide(s, obs({ now: T0 + m * MIN, workMarker: `m${m}` })).state;
    expect(s.wakesToday).toBe(4);
    // The owner writes at +150; 20 idle minutes later the pod may wake again (not after 160 more).
    const r = decide(s, obs({ now: T0 + 171 * MIN, workMarker: "m171", lastOwnerMessageAt: T0 + 150 * MIN }));
    expect(r.action.kind).toBe("wake");
    expect(r.state.wakesToday).toBe(1);
  });
  it("pauses after 2 empty wakes (nothing changed in ~/work) until the owner writes", () => {
    let s = decide(freshState(), obs()).state;
    const step = (i: number, o: Partial<Observation> = {}) => {
      const r = decide(s, obs({ now: T0 + i * (WAKE_COOLDOWN_MS + MIN), ...o }));
      s = r.state;
      return r.action.kind;
    };
    expect(step(1)).toBe("wake");
    expect(step(2)).toBe("none");
    expect(step(3)).toBe("none");
    expect(step(4, { lastOwnerMessageAt: T0 + 4 * (WAKE_COOLDOWN_MS + MIN) - MIN })).toBe("wake");
  });
  it("a wake that led to real work resets the empty streak", () => {
    let s = decide(freshState(), obs()).state;
    s = decide(s, obs({ now: T0 + WAKE_COOLDOWN_MS + MIN, workMarker: "changed" })).state;
    expect(s.emptyStreak).toBe(0);
  });
});

describe("autopilot pick ('always choose recommended', opt-in)", () => {
  const ask = (o: Partial<Observation>) => obs({ spec: { wake: false, autopick: true }, waitingFor: "input needed", ...o });
  it("waits PICK_WAIT_MS so the owner can answer first, then tries once per question box", () => {
    let s = decide(freshState(), ask({})).state;
    expect(decide(s, ask({ now: T0 + PICK_WAIT_MS - MIN })).action.kind).toBe("none");
    const r = decide(s, ask({ now: T0 + PICK_WAIT_MS + MIN }));
    expect(r.action).toEqual({ kind: "pick" });
    s = r.state;
    expect(decide(s, ask({ now: T0 + PICK_WAIT_MS + 2 * MIN })).action.kind).toBe("none");
  });
  it("autopick off → never", () => {
    const off = { spec: { wake: true, autopick: false } };
    const s = decide(freshState(), ask(off)).state;
    expect(decide(s, ask({ ...off, now: T0 + PICK_WAIT_MS + MIN })).action.kind).toBe("none");
  });
  it("an open question blocks the wake", () => {
    expect(decide(freshState(), obs({ waitingFor: "input needed" })).action.kind).toBe("none");
  });
});

// GTM pod, 2026-10-24: an owner question (no Recommended option) sat open from 16:21 and froze the
// pod — no work, no wakes, scheduled jobs deferred. Owner: "it never worked as envisioned".
describe("autopilot defer (an unanswered owner question must not freeze the pod)", () => {
  const ask = (o: Partial<Observation>) => obs({ spec: { wake: true, autopick: true }, waitingFor: "input needed", ...o });
  it("after DEFER_WAIT_MS unanswered: defer ONCE (after the pick attempt), never twice for one box", () => {
    let s = decide(freshState(), ask({})).state;
    let r = decide(s, ask({ now: T0 + PICK_WAIT_MS + MIN }));
    expect(r.action).toEqual({ kind: "pick" }); // pick tries first (and finds no Recommended option)
    s = r.state;
    expect(decide(s, ask({ now: T0 + DEFER_WAIT_MS - MIN })).action.kind).toBe("none");
    r = decide(s, ask({ now: T0 + DEFER_WAIT_MS + MIN }));
    expect(r.action).toEqual({ kind: "defer", afterMin: 20 });
    expect(decide(r.state, ask({ now: T0 + DEFER_WAIT_MS + 5 * MIN })).action.kind).toBe("none");
  });
  it("after a defer, idle wakes pause until the owner writes (no defer → wake → re-ask loop)", () => {
    let s = decide(freshState(), ask({})).state;
    s = decide(s, ask({ now: T0 + PICK_WAIT_MS + MIN })).state; // pick try
    const r = decide(s, ask({ now: T0 + DEFER_WAIT_MS + MIN }));
    expect(r.action).toEqual({ kind: "defer", afterMin: 20 });
    const idleLater = obs({ spec: { wake: true, autopick: true }, now: T0 + 3 * 60 * MIN, idleMs: 2 * 60 * MIN, workMarker: "after-park" });
    expect(decide(r.state, idleLater).action.kind).toBe("none");
    const answered = { ...idleLater, now: T0 + 4 * 60 * MIN, lastOwnerMessageAt: T0 + 3 * 60 * MIN + MIN };
    expect(decide(r.state, answered).action.kind).toBe("wake");
  });
  it("defers with autopick OFF too (it is part of Wake to work), but never with wake off", () => {
    const pickOff = { spec: { wake: true, autopick: false } };
    let s = decide(freshState(), ask(pickOff)).state;
    expect(decide(s, ask({ ...pickOff, now: T0 + DEFER_WAIT_MS + MIN })).action).toEqual({ kind: "defer", afterMin: 20 });
    const wakeOff = { spec: { wake: false, autopick: true } };
    s = decide(freshState(), ask(wakeOff)).state;
    s = decide(s, ask({ ...wakeOff, now: T0 + PICK_WAIT_MS + MIN })).state; // the pick try
    expect(decide(s, ask({ ...wakeOff, now: T0 + DEFER_WAIT_MS + MIN })).action.kind).toBe("none");
  });
  it("a question answered in time is never deferred; a NEW question gets its own wait", () => {
    let s = decide(freshState(), ask({})).state;
    s = decide(s, obs({ now: T0 + 5 * MIN })).state; // answered: box gone
    s = decide(s, ask({ now: T0 + 6 * MIN })).state; // a new box opens
    const r = decide(s, ask({ now: T0 + DEFER_WAIT_MS + MIN })); // only 15 min for this box
    expect(r.action.kind).not.toBe("defer"); // (it is the pick try)
    expect(decide(r.state, ask({ now: T0 + 6 * MIN + DEFER_WAIT_MS + MIN })).action).toEqual({ kind: "defer", afterMin: 20 });
  });
  it("the tick presses Esc (closes the box, verified on Claude Code 2.1.303), then types the defer text", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ap-"));
    const keys: string[] = [];
    let open = true, now = T0;
    const deps = {
      now: () => now, spec: () => ({ wake: true, autopick: false }),
      status: () => (open ? { status: "waiting", waitingFor: "input needed" } : { status: "idle" }),
      idleMs: () => 0, transcript: () => "", screen: async () => "",
      workMarker: async () => "m",
      inject: async (t: string) => { keys.push(`type:${t}`); },
      enter: async () => { keys.push("enter"); },
      escape: async () => { keys.push("esc"); open = false; },
      sleep: async () => undefined, statePath: join(dir, "s.json"),
    };
    await autopilotTick(deps);
    now = T0 + DEFER_WAIT_MS + MIN;
    expect(await autopilotTick(deps)).toEqual({ kind: "defer", afterMin: 20 });
    expect(keys).toEqual(["esc", `type:${DEFER_TEXT}`]);
    expect(DEFER_TEXT).toMatch(/asks list/);
  });
});

// GTM pod, 2026-10-25: two background tasks that only WAIT (19 h and 8 h) kept the status "shell",
// so the pod was never woken. Real work (a crawl, a build) burns CPU; a wait loop barely does.
describe("autopilot: background shells that only wait are not work", () => {
  const shell = (o: Partial<Observation>) => obs({ status: "shell", ...o });
  it("wakes after WAKE_IDLE_MS of an idle agent whose background shells used ~no CPU", () => {
    let s = decide(freshState(), shell({ bgCpuMs: 5_000 })).state; // window starts
    expect(decide(s, shell({ now: T0 + 10 * MIN, bgCpuMs: 5_100 })).action.kind).toBe("none");
    s = decide(s, shell({ now: T0 + 10 * MIN, bgCpuMs: 5_100 })).state;
    expect(decide(s, shell({ now: T0 + WAKE_IDLE_MS + MIN, bgCpuMs: 5_400 })).action).toEqual({ kind: "wake", waiting: true });
  });
  it("leaves a background job that really works (CPU) alone", () => {
    let s = decide(freshState(), shell({ bgCpuMs: 0 })).state;
    const r = decide(s, shell({ now: T0 + WAKE_IDLE_MS + MIN, bgCpuMs: 120_000 }));
    expect(r.action).toEqual({ kind: "none", why: "working" });
    // ...and a new window starts, so a job that later turns into a wait is caught 20 min after that.
    s = r.state;
    expect(decide(s, shell({ now: T0 + 2 * WAKE_IDLE_MS + 2 * MIN, bgCpuMs: 121_000 })).action.kind).toBe("wake");
  });
  it("never wakes a busy agent (mid-turn) or a shell when CPU is unknown", () => {
    expect(decide(freshState(), obs({ status: "busy" })).action.kind).toBe("none");
    let s = decide(freshState(), shell({})).state;
    expect(decide(s, shell({ now: T0 + WAKE_IDLE_MS + MIN })).action.kind).toBe("none");
  });
  it("the tick types the waiting-specific text", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ap-"));
    const typed: string[] = [];
    let now = T0, cpu = 1000;
    const deps = {
      now: () => now, spec: () => ({ wake: true, autopick: false }),
      status: () => ({ status: "shell" }), idleMs: () => WAKE_IDLE_MS + MIN, transcript: () => "",
      screen: async () => "", workMarker: async () => "m", bgCpuMs: () => cpu,
      inject: async (t: string) => { typed.push(t); }, enter: async () => undefined, escape: async () => undefined,
      sleep: async () => undefined, statePath: join(dir, "s.json"),
    };
    await autopilotTick(deps);
    now = T0 + WAKE_IDLE_MS + MIN; cpu = 1200;
    await autopilotTick(deps);
    expect(typed).toEqual([WAKE_WAITING_TEXT]);
    expect(WAKE_WAITING_TEXT).toMatch(/only waiting/);
  });
});

describe("reading the question box off the screen (real Claude Code screens)", () => {
  it("recommended + highlighted option 1 → pickable; a review of recommended answers → pickable", () => {
    expect(parseQuestionScreen(Q_MULTI_1)).toMatchObject({ kind: "question", pickable: true });
    expect(parseQuestionScreen(Q_MULTI_2)).toMatchObject({ kind: "question", pickable: true });
    expect(parseQuestionScreen(Q_SINGLE)).toMatchObject({ kind: "question", pickable: true });
    expect(parseQuestionScreen(REVIEW)).toMatchObject({ kind: "review", pickable: true });
  });
  it("owner decisions are never pickable", () => {
    expect(parseQuestionScreen(Q_SINGLE.replace("Cat (Recommended)", "Cat"))).toMatchObject({ pickable: false });
    expect(parseQuestionScreen(Q_SINGLE.replace("Which pet?", "Deploy to production now?"))).toMatchObject({ pickable: false });
    expect(parseQuestionScreen(Q_SINGLE.replace("  2. Dog", "  2. Merge the branch"))).toMatchObject({ pickable: false });
    expect(parseQuestionScreen(Q_SINGLE.replace("❯ 1. Cat", "  1. Cat").replace("  2. Dog", "❯ 2. Dog"))).toMatchObject({ pickable: false });
    expect(parseQuestionScreen(REVIEW.replace("→ Small (Recommended)", "→ Large"))).toMatchObject({ kind: "review", pickable: false });
    expect(parseQuestionScreen("$ ls\nfile.txt")).toEqual({ kind: "other" });
  });
});

describe("transcript reading", () => {
  it("the owner's last message ignores our own wake text", () => {
    const line = (o: unknown) => JSON.stringify(o);
    const t = [
      line({ type: "user", timestamp: "2026-10-11T08:00:00Z", message: { content: "do the thing" } }),
      line({ type: "user", timestamp: "2026-10-11T09:00:00Z", message: { content: WAKE_TEXT } }),
    ].join("\n");
    expect(lastOwnerMessageAt(t)).toBe(Date.parse("2026-10-11T08:00:00Z"));
  });
});

describe("autopilotTick presses Enter only on verified screens", () => {
  const run = async (screens: string[]) => {
    const dir = mkdtempSync(join(tmpdir(), "ap-"));
    let i = 0, enters = 0, now = T0;
    const deps = {
      now: () => now, spec: () => ({ wake: false, autopick: true }),
      status: () => (i < screens.length ? { status: "waiting", waitingFor: "input needed" } : { status: "idle" }),
      idleMs: () => 0, transcript: () => "", screen: async () => screens[i] ?? "",
      workMarker: async () => "m", inject: async () => undefined,
      enter: async () => { enters++; i++; },
      sleep: async () => undefined, statePath: join(dir, "s.json"),
    };
    await autopilotTick(deps);
    now = T0 + PICK_WAIT_MS + MIN;
    await autopilotTick(deps);
    return enters;
  };
  it("2 questions: Enter, Enter, Enter on review — then the box is closed", async () => {
    expect(await run([Q_MULTI_1, Q_MULTI_2, REVIEW])).toBe(3);
  });
  it("stops at the first non-pickable screen — the review is never submitted", async () => {
    expect(await run([Q_MULTI_1, Q_MULTI_2.replace("Small (Recommended)", "Small"), REVIEW])).toBe(1);
  });
});

// Owner, 2026-12-03: the owner's own wake schedule (steps, days, quiet hours in their time zone) and ONE
// "unanswered questions" setting. Absent from the spec = the old behaviour (tests above, unchanged).
describe("autopilot: owner wake schedule", () => {
  const weekdays = { steps: [20, 60, 240], afterLast: "repeat" as const, days: [1, 2, 3, 4, 5], quiet: { from: "22:00", to: "08:00" }, tz: "Europe/Paris" };
  const FRI18 = Date.parse("2026-12-04T17:00:00Z"); // Fri 18:00 Paris
  const run = (schedule: typeof weekdays, from: number, minutes: number, extra: (m: number) => Partial<Observation> = () => ({})) => {
    let s = freshState();
    const at: string[] = [];
    for (let m = 0; m <= minutes; m++) {
      const now = from + m * MIN;
      const r = decide(s, obs({ now, spec: { wake: true, autopick: false, schedule }, workMarker: `m${m}`, idleMs: (m + 20) * MIN, ...extra(m) }));
      if (r.action.kind === "wake") at.push(new Date(now).toISOString().slice(0, 16));
      s = r.state;
    }
    return at;
  };
  it("follows the steps; holds through quiet hours and days off, then sends at the next allowed minute", () => {
    // Idle since 17:40 → the first wake is due at once (18:00), then +1 h, then +4 h = 23:00 (quiet) → Mon 08:00.
    expect(run(weekdays, FRI18, 3 * 1440 + 6 * 60).slice(0, 4)).toEqual(["2026-12-04T17:00", "2026-12-04T18:00", "2026-12-07T07:00", "2026-12-07T11:00"]);
  });
  it("'stop' after the last step waits for the owner; an owner message starts again from step 1", () => {
    const stop = { ...weekdays, afterLast: "stop" as const, days: [0, 1, 2, 3, 4, 5, 6], quiet: null };
    expect(run(stop, FRI18, 24 * 60)).toHaveLength(3);
    const owner = FRI18 + 10 * 60 * MIN;
    const after = run(stop, FRI18, 24 * 60, (m) => (FRI18 + m * MIN > owner ? { lastOwnerMessageAt: owner } : {}));
    expect(after.length).toBeGreaterThan(3);
  });
  it("idle gate is step 1", () => {
    const s = { ...weekdays, steps: [60], days: [0, 1, 2, 3, 4, 5, 6], quiet: null };
    expect(decide(freshState(), obs({ spec: { wake: true, autopick: false, schedule: s }, idleMs: 59 * MIN })).action.kind).toBe("none");
    expect(decide(freshState(), obs({ spec: { wake: true, autopick: false, schedule: s }, idleMs: 61 * MIN })).action.kind).toBe("wake");
  });
});

describe("autopilot: unanswered questions setting", () => {
  const ask = (questions: { mode: "wait" | "asks" | "pick"; pickAfterMin: number; asksAfterMin: number }, wake = false) =>
    (o: Partial<Observation>) => obs({ spec: { wake, autopick: false, questions }, waitingFor: "input needed", ...o });
  const timeline = (a: (o: Partial<Observation>) => Observation, minutes: number) => {
    let s = decide(freshState(), a({})).state;
    const out: string[] = [];
    for (let m = 1; m <= minutes; m++) {
      const r = decide(s, a({ now: T0 + m * MIN }));
      if (r.action.kind !== "none") out.push(`${m}:${r.action.kind}`);
      s = r.state;
    }
    return out;
  };
  it("wait for me: never picks, never defers — even with Wake to work on", () => {
    expect(timeline(ask({ mode: "wait", pickAfterMin: 10, asksAfterMin: 20 }, true), 120)).toEqual([]);
  });
  it("asks list after N: defers at N even with Wake to work off, never picks", () => {
    expect(timeline(ask({ mode: "asks", pickAfterMin: 10, asksAfterMin: 30 }), 120)).toEqual(["30:defer"]);
  });
  it("pick after P, else asks list after N", () => {
    expect(timeline(ask({ mode: "pick", pickAfterMin: 5, asksAfterMin: 15 }), 120)).toEqual(["5:pick", "15:defer"]);
  });
  it("the defer text names the owner's delay", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ap-"));
    const typed: string[] = [];
    let open = true, now = T0;
    const deps = {
      now: () => now, spec: () => ({ wake: false, autopick: false, questions: { mode: "asks" as const, pickAfterMin: 10, asksAfterMin: 45 } }),
      status: () => (open ? { status: "waiting", waitingFor: "input needed" } : { status: "idle" }),
      idleMs: () => 0, transcript: () => "", screen: async () => "", workMarker: async () => "m",
      inject: async (t: string) => { typed.push(t); }, enter: async () => undefined,
      escape: async () => { open = false; }, sleep: async () => undefined, statePath: join(dir, "s.json"),
    };
    await autopilotTick(deps);
    now = T0 + 46 * MIN;
    await autopilotTick(deps);
    expect(typed[0]).toMatch(/for 45 minutes/);
  });
});
