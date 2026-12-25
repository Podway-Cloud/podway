import { describe, expect, it } from "vitest";
import { dropSuspendedConfig } from "../src/config.js";

describe("dropSuspendedConfig", () => {
  it("is off by default, for any value but 1, and always on self-host", () => {
    expect(dropSuspendedConfig({})).toBeNull();
    expect(dropSuspendedConfig({ PODWAY_DROP_SUSPENDED: "0" })).toBeNull();
    expect(dropSuspendedConfig({ PODWAY_DROP_SUSPENDED_ONLY: "a" })).toBeNull();
    expect(dropSuspendedConfig({ PODWAY_DROP_SUSPENDED: "1", PODWAY_EDITION: "oss" })).toBeNull();
  });
  it("on: 3 days, a small limit, the list of pods", () => {
    const day = 24 * 3600_000;
    expect(dropSuspendedConfig({ PODWAY_DROP_SUSPENDED: "1" })).toEqual({ minAgeMs: 3 * day, limit: 3, only: undefined });
    expect(dropSuspendedConfig({ PODWAY_DROP_SUSPENDED: "1", PODWAY_DROP_SUSPENDED_ONLY: " a, b," })?.only).toEqual(new Set(["a", "b"]));
    expect(dropSuspendedConfig({ PODWAY_DROP_SUSPENDED: "1", PODWAY_DROP_SUSPENDED_ONLY: "" })?.only?.size).toBe(0);
  });
  it("a shorter wait counts only with a list of pods", () => {
    expect(dropSuspendedConfig({ PODWAY_DROP_SUSPENDED: "1", PODWAY_DROP_SUSPENDED_DAYS: "0" })?.minAgeMs).toBe(3 * 24 * 3600_000);
    expect(dropSuspendedConfig({ PODWAY_DROP_SUSPENDED: "1", PODWAY_DROP_SUSPENDED_DAYS: "0", PODWAY_DROP_SUSPENDED_ONLY: "a" })?.minAgeMs).toBe(0);
  });
});
