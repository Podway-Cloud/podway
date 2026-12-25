import { describe, expect, it, vi } from "vitest";
import { eventLoopWatch } from "../src/event-loop-watch.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("eventLoopWatch", () => {
  it("is quiet on a free loop, names a stuck one, and recovers in the next window", async () => {
    const check = eventLoopWatch(200, 200);
    await sleep(300);
    expect(check()).toBeNull();
    const until = Date.now() + 700;
    while (Date.now() < until); // block the loop, as a starved CPU does
    await vi.waitFor(() => expect(String(check())).toMatch(/gateway is slow \(event loop p99 \d+ ms\)/), { timeout: 1_000, interval: 20 });
    await vi.waitFor(() => expect(check()).toBeNull(), { timeout: 700, interval: 20 }); // old samples are dropped, not just diluted
  });
});
