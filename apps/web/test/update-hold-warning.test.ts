import { describe, expect, it } from "vitest";
import { updateHoldWarning } from "../lib/pod-copy";

describe("updateHoldWarning (update-hold)", () => {
  it("names the running job and how long it has held updates", () => {
    const now = Date.parse("2026-10-28T02:40:00Z");
    expect(updateHoldWarning({ reason: "nightly crawl", since: "2026-10-28T01:00:00Z" }, now)).toBe(
      "A job is running: nightly crawl, held 1h40m. Updating restarts the pod and stops it.",
    );
    expect(updateHoldWarning({ reason: "x", since: "2026-10-28T02:15:00Z" }, now)).toContain("held 25m.");
    expect(updateHoldWarning({ reason: "x", since: "2026-10-28T00:40:00Z" }, now)).toContain("held 2h.");
  });
});
