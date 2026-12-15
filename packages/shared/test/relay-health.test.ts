import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { RELAY_LATEST_VERSION, relayHealthFlags, sanitizeRelayHealth, type RelayHealth } from "../src/relay-health.js";

const health = (over: Partial<RelayHealth> = {}): RelayHealth => ({
  version: RELAY_LATEST_VERSION, rssMb: 80, uptimeSec: 60, restarts: 0, lastExitReason: null, at: "2026-12-06T00:00:00.000Z", ...over,
});

describe("relay health", () => {
  it("RELAY_LATEST_VERSION tracks the relay package version", () => {
    const pkg = JSON.parse(readFileSync(new URL("../../relay/package.json", import.meta.url), "utf8")) as { version: string };
    expect(RELAY_LATEST_VERSION).toBe(pkg.version);
  });

  it("flags memory above 250 MB and versions older than the latest", () => {
    expect(relayHealthFlags(health())).toEqual({ memoryHigh: false, outdated: false });
    expect(relayHealthFlags(health({ rssMb: 251 })).memoryHigh).toBe(true);
    expect(relayHealthFlags(health({ rssMb: 250 })).memoryHigh).toBe(false);
    expect(relayHealthFlags(health({ version: "0.2.7" }), "0.2.8").outdated).toBe(true);
    expect(relayHealthFlags(health({ version: "0.10.0" }), "0.9.9").outdated).toBe(false);
    expect(relayHealthFlags(health({ version: "0.2.8" }), "0.2.8").outdated).toBe(false);
    // No report at all = a relay from before reports existed.
    expect(relayHealthFlags(null)).toEqual({ memoryHigh: false, outdated: true });
  });

  it("sanitizes the untrusted frame", () => {
    const now = Date.parse("2026-12-06T10:00:00Z");
    expect(sanitizeRelayHealth({ type: "relay-health", version: "0.2.8", rssMb: 99.6, uptimeSec: 10, restarts: 2, lastExitReason: "no gateway link", extra: "x" }, now))
      .toEqual({ version: "0.2.8", rssMb: 100, uptimeSec: 10, restarts: 2, lastExitReason: "no gateway link", at: "2026-12-06T10:00:00.000Z" });
    expect(sanitizeRelayHealth({ version: "<script>", rssMb: 1, uptimeSec: 1, restarts: 0 })).toBeNull();
    expect(sanitizeRelayHealth({ version: "0.2.8", rssMb: -1, uptimeSec: 1, restarts: 0 })).toBeNull();
    expect(sanitizeRelayHealth("nope")).toBeNull();
    expect(sanitizeRelayHealth({ version: "0.2.8", rssMb: 1, uptimeSec: 1, restarts: 0, lastExitReason: "x".repeat(500) })!.lastExitReason).toHaveLength(120);
  });
});
