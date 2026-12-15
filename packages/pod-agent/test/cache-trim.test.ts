import { describe, it, expect } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  shouldTrim,
  shouldCompact,
  lowerReportingOrder,
  IDLE_MS,
  MIN_GAP_MS,
  type TrimState,
} from "../src/cache-trim.js";

describe("idle cache trim decision (guest-memory-return)", () => {
  const fresh = (): TrimState => ({ lastBusyAt: 0, lastTrimAt: -MIN_GAP_MS });

  it("never trims while the agent is working, and resets the idle clock", () => {
    const s = fresh();
    expect(shouldTrim(s, IDLE_MS * 2, true, 0)).toBe(false);
    expect(s.lastBusyAt).toBe(IDLE_MS * 2);
    expect(shouldTrim(s, IDLE_MS * 2 + 60_000, false, 0)).toBe(false); // idle clock restarted
  });

  it("never trims under CPU load (e.g. a Codex build the session file can't see)", () => {
    expect(shouldTrim(fresh(), IDLE_MS * 2, false, 1.5)).toBe(false);
  });

  it("trims after 15 idle minutes", () => {
    const s = fresh();
    expect(shouldTrim(s, IDLE_MS - 1, false, 0)).toBe(false);
    expect(shouldTrim(s, IDLE_MS, false, 0)).toBe(true);
  });

  it("at most once per hour", () => {
    const s = fresh();
    s.lastTrimAt = IDLE_MS; // just trimmed
    expect(shouldTrim(s, IDLE_MS + 60_000, false, 0)).toBe(false);
    expect(shouldTrim(s, IDLE_MS + MIN_GAP_MS, false, 0)).toBe(true);
  });
});

describe("only inside a balloon VM (never a self-host container)", () => {
  it("is false when the virtio_balloon driver dir is absent", async () => {
    const { inBalloonVm } = await import("../src/cache-trim.js");
    expect(inBalloonVm("/nonexistent/virtio_balloon")).toBe(false);
  });
});

describe("memory give-back on busy pods (2026-11-10)", () => {
  it("lowers page_reporting_order from the kernel default 9 (and the old 5) to 3, and never raises a lower value", () => {
    const d = mkdtempSync(path.join(os.tmpdir(), "pro-"));
    const f = path.join(d, "order");
    writeFileSync(f, "9\n");
    expect(lowerReportingOrder(f)).toBe(true);
    expect(readFileSync(f, "utf8")).toBe("3");
    writeFileSync(f, "5\n"); // a pod set by the previous pod-agent
    expect(lowerReportingOrder(f)).toBe(true);
    expect(readFileSync(f, "utf8")).toBe("3");
    writeFileSync(f, "2\n");
    expect(lowerReportingOrder(f)).toBe(false);
    expect(readFileSync(f, "utf8")).toBe("2\n");
    expect(lowerReportingOrder(path.join(d, "missing"))).toBe(false);
  });

  it("compacts hourly whatever the load", () => {
    expect(shouldCompact(0, MIN_GAP_MS)).toBe(true);
    expect(shouldCompact(1_000, 1_000 + MIN_GAP_MS - 1)).toBe(false);
  });
});

