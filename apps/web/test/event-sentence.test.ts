import { describe, it, expect } from "vitest";
import { eventSentence } from "@/lib/event-sentence";

describe("event sentences", () => {
  it("says what happened, not which keys exist", () => {
    // The old timeline printed "update_stage" beside "stage, agent" — proof that
    // data existed, not information.
    expect(eventSentence({ type: "update_stage", meta: { stage: "recreating" } })).toBe(
      "Updating: recreating",
    );
    expect(eventSentence({ type: "agent_added", meta: { agent: "codex" } })).toBe(
      "Codex added to this pod",
    );
  });

  it("says what the weekly automatic app update did", () => {
    expect(eventSentence({ type: "app_auto_update", meta: { result: "upgraded", from: "2.0.1", to: "2.0.2" } })).toBe(
      "App updated automatically 2.0.1 → 2.0.2",
    );
    expect(eventSentence({ type: "app_auto_update", meta: { result: "rolled_back", from: "2.0.1", to: "2.0.2" } })).toMatch(
      /rolled back to 2\.0\.1/,
    );
  });

  it("names agents the way people say them", () => {
    expect(eventSentence({ type: "agent_added", meta: { agent: "claude-code" } })).toContain("Claude");
    expect(eventSentence({ type: "repair_gave_up", meta: { target: "codex" } })).toContain("Codex");
  });

  it("distinguishes a self-repair from a doctor repair", () => {
    expect(eventSentence({ type: "pod_repaired", meta: { target: "claude-code" } })).toMatch(
      /Claude was restarted automatically/,
    );
    expect(
      eventSentence({ type: "pod_repaired", meta: { by: "doctor", fixed: ["codex-runtime-missing"] } }),
    ).toMatch(/Doctor repaired codex-runtime-missing/);
    expect(eventSentence({ type: "pod_repaired", meta: { target: "session" } })).toMatch(/session/);
    expect(eventSentence({ type: "pod_repaired", meta: { target: "claude-code", reason: "unstuck:rc-menu" } })).toMatch(/Remote Control menu/);
    expect(eventSentence({ type: "pod_repaired", meta: { target: "claude-code", reason: "restarted:stalled" } })).toMatch(/froze/);
    expect(eventSentence({ type: "agent_stuck", meta: { title: "Claude keeps freezing" } })).toBe("Claude keeps freezing — Podway told you");
  });

  it("attributes Podway's own actions in language a person would write", () => {
    expect(eventSentence({ type: "admin_action", meta: { action: "suspend" } })).toBe(
      "Podway suspended this pod",
    );
    expect(eventSentence({ type: "admin_action", meta: { action: "change the pod's image" } })).toBe(
      "Podway changed the pod's image",
    );
    expect(
      eventSentence({ type: "admin_action", meta: { action: "run doctor and apply safe repairs" } }),
    ).toBe("Podway ran doctor and apply safe repairs");
  });

  it("shortens digests instead of printing 64 hex characters", () => {
    const s = eventSentence({
      type: "updated",
      meta: { from: "a".repeat(64), to: "b".repeat(64) },
    });
    expect(s).toContain("aaaaaaaaaaaa");
    expect(s).not.toContain("a".repeat(20));
  });

  it("an UNKNOWN event reads awkwardly rather than invisibly", () => {
    // A new event type must never render as a blank row — that is how a log stops
    // being trustworthy.
    expect(eventSentence({ type: "some_new_event", meta: null })).toBe("Some new event");
  });

  it("an update failure never shows the raw provider error (2026-11-30)", () => {
    const raw = "incus GET /1.0/instances/x: timed out after 30000ms";
    const s = eventSentence({ type: "update_failed", meta: { error: raw, message: "The update did not start. Your pod still runs the old version." } });
    expect(s).toBe("Update failed — The update did not start. Your pod still runs the old version.");
    expect(eventSentence({ type: "update_failed", meta: { error: raw } })).not.toContain("incus");
    expect(eventSentence({ type: "update_deferred", meta: { error: raw } })).not.toContain("incus");
  });

  it("survives missing meta everywhere", () => {
    for (const type of ["created", "updated", "update_failed", "resized", "error", "admin_action"]) {
      expect(eventSentence({ type, meta: null }).length).toBeGreaterThan(0);
    }
  });
});
