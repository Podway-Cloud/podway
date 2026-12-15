import { describe, expect, it } from "vitest";
import { ownerCard, ownerCards } from "@/lib/owner-issues";
import { eventSentence } from "@/lib/event-sentence";

// Alerts option B (owner, 2026-11-15): the Control tab carries ONLY owner problems — one sentence, one button.
describe("ownerCard — the Control tab whitelist", () => {
  it("an agent's own startup job never reaches the owner — including the CRITICAL id an old bundle sends", () => {
    expect(ownerCard({ id: "repair-gave-up:startup:t01-shadow", severity: "critical" })).toBeNull();
  });

  it("owner problems get one plain sentence and one button, never a CLI command", () => {
    const cases: [string, "critical" | "warn", string][] = [
      ["agent-menu-stuck:claude-code", "warn", "claude"],
      ["repair-gave-up:startup:dev-server", "critical", "claude"],
      ["disk-critical", "critical", "resize"],
      ["session-dead", "critical", "terminal"],
      ["repair-gave-up:claude-code", "critical", "terminal"],
      ["agent-dead:codex", "warn", "terminal"],
    ];
    for (const [id, severity, action] of cases) {
      const c = ownerCard({ id, severity });
      expect(c, id).not.toBeNull();
      expect(c!.action).toBe(action);
      expect(c!.text).not.toMatch(/podway |doctor|--fix/);
    }
    expect(ownerCard({ id: "agent-menu-stuck:claude-code", severity: "warn" })!.text).toMatch(/^Claude is waiting for your answer to a question\./);
  });

  it("podway ops: a held scheduled job says which job and why, with the open-in-Claude button", () => {
    const c = ownerCard({ id: "job-held", severity: "warn", title: "Morning brief is waiting: Claude has an open question" });
    expect(c).toMatchObject({ tone: "warn", action: "claude", text: "Morning brief is waiting: Claude has an open question." });
  });

  it("dedistock.com: an old pod that can't run Codex says Update, not 'could not restart'", () => {
    const cards = ownerCards([
      { id: "agent-dead:codex", severity: "warn" },
      { id: "codex-runtime-missing", severity: "warn" },
    ]);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ id: "codex-runtime-missing", action: "update" });
    expect(cards[0].text).toMatch(/updated/);
    // Without the runtime finding, a dead Codex still gets its own card.
    expect(ownerCards([{ id: "agent-dead:codex", severity: "warn" }])[0]?.action).toBe("terminal");
  });

  it("noise and things with another home stay off the Control tab", () => {
    for (const id of ["disk-low", "memory-low", "agent-not-running:claude-code", "agent-login-expired:claude-code", "agent-context-reset:claude-code", "scheduler-dead"])
      expect(ownerCard({ id, severity: "warn" }), id).toBeNull();
    expect(ownerCard({ id: "root-disk-low", severity: "warn" })).toBeNull();
    expect(ownerCard({ id: "root-disk-low", severity: "critical" })?.action).toBe("resize");
  });

  it("crypto sail club's pod (an old bundle) shows nothing on the Control tab", () => {
    expect(
      ownerCards([
        { id: "repair-gave-up:startup:t01-shadow", severity: "critical" },
        { id: "repair-gave-up:startup:t02-shadow", severity: "critical" },
      ]),
    ).toEqual([]);
  });
});

describe("the activity timeline keeps the history", () => {
  it("names a background job's restart by its slug, and the dev server as the app", () => {
    expect(eventSentence({ type: "pod_repaired", meta: { target: "startup:t01-shadow" } })).toBe("Background job 't01-shadow' was restarted automatically");
    expect(eventSentence({ type: "pod_repaired", meta: { target: "startup:dev-server" } })).toMatch(/app \(dev server\)/);
  });
});
