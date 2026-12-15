import { describe, it, expect } from "vitest";
import { bundleBehind } from "../src/bundles";

// Real prod rows, 2026-11-18: current bundle 0.8.116 (e0e1493423d52c78); image 0.8.123 carries its own
// newer baked bundle (5693a7d6…). The night run applied 0.8.116 over it — a downgrade.
const B116 = { id: "e0e1493423d52c78", version: "0.8.116", requiresImageMin: null };
const B125 = { id: "1234567890abcdef", version: "0.8.125", requiresImageMin: null };
const IMG123 = { version: "0.8.123", bundleId: "5693a7d600000000" };
const IMG110 = { version: "0.8.110", bundleId: "0110011001100110" };

describe("bundleBehind compares versions, not ids", () => {
  it("image 0.8.123 (own baked bundle) is NOT behind current bundle 0.8.116 — the 2026-11-18 downgrade", () => {
    expect(bundleBehind({ bundleId: null }, IMG123, B116, null)).toBe(false);
  });
  it("image 0.8.123 that already took bundle 0.8.116 is NOT behind 0.8.116 (same id) — and not re-offered", () => {
    expect(bundleBehind({ bundleId: B116.id }, IMG123, B116, "0.8.116")).toBe(false);
  });
  it("image 0.8.123 that took an older bundle is NOT behind a different bundle that is still older than its image", () => {
    expect(bundleBehind({ bundleId: "0000000000000116" }, IMG123, { ...B116, id: "0000000000000120", version: "0.8.120" }, "0.8.116")).toBe(false);
  });
  it("image 0.8.123 IS behind current bundle 0.8.125", () => {
    expect(bundleBehind({ bundleId: null }, IMG123, B125, null)).toBe(true);
    expect(bundleBehind({ bundleId: B116.id }, IMG123, B125, "0.8.116")).toBe(true);
  });
  it("image 0.8.110 already on bundle 0.8.116 is not behind 0.8.116 (same id); on its own image it is", () => {
    expect(bundleBehind({ bundleId: B116.id }, IMG110, B116, "0.8.116")).toBe(false);
    expect(bundleBehind({ bundleId: null }, IMG110, B116, null)).toBe(true);
  });
  it("a pod whose reported bundle is newer than the current bundle is not behind it", () => {
    expect(bundleBehind({ bundleId: "aaaaaaaaaaaaaaaa" }, IMG110, B116, "0.8.118")).toBe(false);
  });
  it("compares as numbers, not strings (0.8.99 < 0.8.100)", () => {
    expect(bundleBehind({ bundleId: null }, { version: "0.8.99", bundleId: "x" }, { ...B116, version: "0.8.100" }, null)).toBe(true);
    expect(bundleBehind({ bundleId: null }, { version: "0.8.100", bundleId: "x" }, { ...B116, version: "0.8.99" }, null)).toBe(false);
  });
  it("unknown versions are never behind (fail safe: no apply)", () => {
    expect(bundleBehind({ bundleId: null }, IMG123, { ...B125, version: null }, null)).toBe(false); // bundle version unknown
    expect(bundleBehind({ bundleId: null }, { version: null, bundleId: "x" }, B125, null)).toBe(false); // image version unknown
    expect(bundleBehind({ bundleId: null }, null, B125, null)).toBe(false); // image not recorded
    expect(bundleBehind({ bundleId: "ffffffffffffffff" }, IMG110, B125, null)).toBe(false); // pod's bundle not recorded
    expect(bundleBehind({ bundleId: null }, { version: "nightly", bundleId: "x" }, B125, null)).toBe(false); // not a version
  });
  it("respects requiresImageMin: an image too old for the bundle is left to the image update", () => {
    expect(bundleBehind({ bundleId: null }, IMG123, { ...B125, requiresImageMin: "0.8.124" }, null)).toBe(false);
    expect(bundleBehind({ bundleId: null }, IMG123, { ...B125, requiresImageMin: "0.8.123" }, null)).toBe(true);
  });
  it("there is nothing to be behind without a current bundle", () => {
    expect(bundleBehind({ bundleId: null }, IMG123, null, null)).toBe(false);
  });
});
