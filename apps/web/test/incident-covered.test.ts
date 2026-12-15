import { describe, it, expect } from "vitest";
import { issueCoversIncident } from "@/lib/incident-cover";

// crypto sail club, 2026-11-15: "'t01-shadow' was restarted" and "'t01-shadow' keeps failing" showed together.
describe("issueCoversIncident", () => {
  it("hides a restart notice when the live health card covers the same process, and only then", () => {
    const ids = ["repair-gave-up:startup:t01-shadow"];
    expect(issueCoversIncident(ids, { target: "startup:t01-shadow" })).toBe(true);
    expect(issueCoversIncident(ids, { target: "startup:other" })).toBe(false);
    expect(issueCoversIncident(ids, null)).toBe(false);
    expect(issueCoversIncident([], { target: "startup:t01-shadow" })).toBe(false);
  });
});
