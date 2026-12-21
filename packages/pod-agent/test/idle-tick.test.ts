import { describe, expect, it } from "vitest";
import { IDLE_AFTER_MS, IDLE_TICK_EVERY, idleTickDue } from "../src/server.js";

// Simulate N ticks; returns how many actually ran onTick.
function runs(n: number, o: { clients: number; sinceActiveMs: number }): number {
  let skips = 0;
  let ran = 0;
  for (let i = 0; i < n; i++) {
    const r = idleTickDue({ ...o, skips });
    skips = r.skips;
    if (r.run) ran++;
  }
  return ran;
}

describe("idle tick back-off (pod-agent idle CPU, 2026-12-20)", () => {
  it("runs every tick while a client is attached", () => {
    expect(runs(20, { clients: 1, sinceActiveMs: 60 * 60_000 })).toBe(20);
  });

  it("runs every tick shortly after activity (HTTP request or pane change)", () => {
    expect(runs(20, { clients: 0, sinceActiveMs: IDLE_AFTER_MS - 1 })).toBe(20);
  });

  it("idle and unwatched: only every IDLE_TICK_EVERY-th tick (3 s -> 15 s)", () => {
    expect(IDLE_TICK_EVERY).toBe(5);
    expect(IDLE_AFTER_MS).toBe(120_000);
    expect(runs(20, { clients: 0, sinceActiveMs: IDLE_AFTER_MS })).toBe(4);
  });

  it("activity resets the skip counter", () => {
    expect(idleTickDue({ clients: 0, sinceActiveMs: 0, skips: 3 })).toEqual({ run: true, skips: 0 });
  });
});
