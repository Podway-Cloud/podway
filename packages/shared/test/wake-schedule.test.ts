import { describe, it, expect } from "vitest";
import {
  DEFAULT_SCHEDULE, WAKE_PRESETS, blockedAt, waitBeforeWake, nextAllowed, simulateWakes, normalizeSchedule, normalizeQuestions,
  questionsFromLegacy, summarizeSchedule, describeExample, nextFriday18, type WakeSchedule,
} from "../src/wake-schedule.js";

const weekdays: WakeSchedule = { ...WAKE_PRESETS.find((p) => p.id === "weekdays")!.schedule, tz: "Europe/Paris" };

describe("wake schedule — steps", () => {
  it("the default reproduces the pre-2026-12 back-off exactly: 20, then 20/40/80/160, then every 4 h", () => {
    const old = (n: number) => Math.min(20 * 2 ** Math.max(0, n - 1), 240); // the removed formula
    for (let n = 0; n < 12; n++) expect(waitBeforeWake(DEFAULT_SCHEDULE, n)).toBe(n === 0 ? 20 : old(n));
  });
  it("repeat keeps the last step; stop ends after the last step", () => {
    expect(waitBeforeWake(weekdays, 2)).toBe(240);
    expect(waitBeforeWake(weekdays, 9)).toBe(240);
    const stop = { ...weekdays, afterLast: "stop" as const };
    expect(waitBeforeWake(stop, 2)).toBe(240);
    expect(waitBeforeWake(stop, 3)).toBeNull();
  });
});

describe("wake schedule — days and quiet hours", () => {
  it("quiet hours cross midnight", () => {
    // Wed 2026-12-02 in Paris (UTC+1).
    expect(blockedAt(weekdays, Date.parse("2026-12-02T20:59:00Z"))).toBeNull(); // 21:59
    expect(blockedAt(weekdays, Date.parse("2026-12-02T21:00:00Z"))).toBe("quiet hours"); // 22:00
    expect(blockedAt(weekdays, Date.parse("2026-12-03T02:00:00Z"))).toBe("quiet hours"); // 03:00
    expect(blockedAt(weekdays, Date.parse("2026-12-03T07:00:00Z"))).toBeNull(); // 08:00
  });
  it("a same-day window (13:00–14:00) only blocks inside it", () => {
    const s = { ...weekdays, quiet: { from: "13:00", to: "14:00" } };
    expect(blockedAt(s, Date.parse("2026-12-02T12:30:00Z"))).toBe("quiet hours");
    expect(blockedAt(s, Date.parse("2026-12-02T13:00:00Z"))).toBeNull();
  });
  it("days off are judged in the owner's time zone, not UTC", () => {
    // Sat 00:30 in Paris is still Fri 23:30 UTC.
    expect(blockedAt({ ...weekdays, quiet: null }, Date.parse("2026-12-04T23:30:00Z"))).toBe("day off");
    expect(blockedAt({ ...weekdays, quiet: null, tz: "UTC" }, Date.parse("2026-12-04T23:30:00Z"))).toBeNull();
  });
  it("a wake due in quiet hours / on a day off is sent at the next allowed minute (the mock's Friday example)", () => {
    const fri18 = Date.parse("2026-12-04T17:00:00Z"); // Fri 18:00 Paris
    const w = simulateWakes(weekdays, fri18, 4).map((x) => new Date(x.at).toISOString());
    expect(w).toEqual(["2026-12-04T17:20:00.000Z", "2026-12-04T18:20:00.000Z", "2026-12-07T07:00:00.000Z", "2026-12-07T11:00:00.000Z"]);
  });
  it("quiet hours stay on local time across a DST change", () => {
    // Europe/Paris springs forward on 2027-03-28; 08:00 local is 07:00Z before, 06:00Z after.
    const s = { ...weekdays, days: [0, 1, 2, 3, 4, 5, 6] };
    expect(new Date(nextAllowed(s, Date.parse("2027-03-27T02:00:00Z"))!).toISOString()).toBe("2027-03-27T07:00:00.000Z");
    expect(new Date(nextAllowed(s, Date.parse("2027-03-28T02:00:00Z"))!).toISOString()).toBe("2027-03-28T06:00:00.000Z");
  });
  it("no days → never", () => {
    expect(nextAllowed({ ...weekdays, days: [] }, Date.now())).toBeNull();
    expect(describeExample({ ...weekdays, days: [] }).body).toMatch(/pick at least one day/);
  });
});

describe("wake schedule — words", () => {
  it("summarises like the mock", () => {
    expect(summarizeSchedule(weekdays)).toEqual(["Mon–Fri · not 22:00–08:00", "20 min → 1 h → 4 h, then every 4 h"]);
    expect(summarizeSchedule({ ...weekdays, afterLast: "stop" })[1]).toBe("20 min → 1 h → 4 h, then waits for you");
  });
  it("the example names the postponed wake and why", () => {
    const ex = describeExample(weekdays, Date.parse("2026-12-01T10:00:00Z"));
    expect(ex.title).toBe("Example: idle from Fri 18:00");
    expect(ex.body).toBe("“next?” at Fri 18:20, Fri 19:20, Mon 08:00 (Fri 23:20 is in quiet hours), Mon 12:00.");
    expect(nextFriday18("Asia/Kathmandu", Date.parse("2026-12-01T00:00:00Z"))).toBe(Date.parse("2026-12-04T12:15:00Z"));
  });
});

describe("settings parsing (trust boundary + round-trip)", () => {
  it("round-trips a valid schedule and question setting through JSON unchanged", () => {
    expect(normalizeSchedule(JSON.parse(JSON.stringify(weekdays)))).toEqual(weekdays);
    const q = { mode: "pick", pickAfterMin: 10, asksAfterMin: 30 } as const;
    expect(normalizeQuestions(JSON.parse(JSON.stringify(q)))).toEqual(q);
  });
  it("absent or garbage → undefined (the legacy path)", () => {
    for (const x of [undefined, null, 3, {}, { steps: [] }]) expect(normalizeSchedule(x)).toBeUndefined();
    expect(normalizeQuestions({ mode: "yolo" })).toBeUndefined();
  });
  it("clamps and cleans", () => {
    const s = normalizeSchedule({ steps: [0, 99999, "x", ...Array(20).fill(5)], days: [1, 1, 9, -1], quiet: { from: "25:00", to: "08:00" }, tz: "Not/AZone" })!;
    expect(s.steps.length).toBe(8);
    expect(s.steps.slice(0, 3)).toEqual([1, 1440, 20]);
    expect(s.days).toEqual([1]);
    expect(s.quiet).toBeNull();
    expect(s.tz).toBe("UTC");
  });
  it("maps the old flags to the closest question mode", () => {
    expect(questionsFromLegacy({ wake: false, autopick: false }).mode).toBe("wait");
    expect(questionsFromLegacy({ wake: true, autopick: false }).mode).toBe("asks");
    expect(questionsFromLegacy({ wake: true, autopick: true }).mode).toBe("pick");
  });
});
