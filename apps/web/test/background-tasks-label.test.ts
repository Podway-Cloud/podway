import { describe, it, expect } from "vitest";
import { backgroundTasksLabel } from "@/lib/pod-visual-state";

// Design A (owner, 2026-11-11): an Idle Claude that still runs a server gets a small line, never "Working".
describe("backgroundTasksLabel", () => {
  it("names the count only for an idle Claude with background tasks", () => {
    expect(backgroundTasksLabel({ agentStatus: "idle", agentBackgroundTasks: 1 })).toBe("1 background task");
    expect(backgroundTasksLabel({ agentStatus: "idle", agentBackgroundTasks: 2 })).toBe("2 background tasks");
    expect(backgroundTasksLabel({ agentStatus: "idle", agentBackgroundTasks: 0 })).toBeNull();
    expect(backgroundTasksLabel({ agentStatus: "busy", agentBackgroundTasks: 3 })).toBeNull();
    expect(backgroundTasksLabel(null)).toBeNull();
  });
});
