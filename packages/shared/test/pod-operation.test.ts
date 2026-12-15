import { describe, expect, it } from "vitest";
import { advance, finish, newOperation, overdueStep, stepForProviderStage } from "../src/pod-operation";

const T = (s: number) => new Date(Date.UTC(2026, 10, 4, 9, 25, s)).toISOString();

describe("pod operation step log", () => {
  it("moves forward and closes the previous step", () => {
    let op = newOperation("o1", "resize", T(0));
    op = advance(op, "handoff", "active", T(0));
    op = advance(op, "stop", "active", T(10));
    expect(op.steps.map((s) => [s.key, s.state])).toEqual([["handoff", "done"], ["stop", "active"]]);
  });

  it("ignores a write for an EARLIER step (the 2026-11-04 screen jumped back to Handing off)", () => {
    let op = newOperation("o1", "resize", T(0));
    op = advance(op, "stop", "active", T(0));
    const before = op;
    op = advance(op, "handoff", "active", T(1));
    expect(op).toEqual(before);
  });

  it("records a skipped hand-off with its reason, then continues", () => {
    let op = newOperation("o1", "update", T(0));
    op = advance(op, "handoff", "active", T(0));
    op = advance(op, "handoff", "skipped", T(2), "Handoff skipped: no agent window");
    op = advance(op, "stop", "active", T(2));
    expect(op.steps[0]).toMatchObject({ state: "skipped", reason: "Handoff skipped: no agent window" });
    expect(op.steps[1].state).toBe("active");
  });

  it("finish fails the active step unless ok, and is final", () => {
    let op = advance(newOperation("o1", "quick", T(0)), "switch", "active", T(0));
    op = finish(op, "rolled_back", T(5), "back to the old version");
    expect(op.steps[0].state).toBe("failed");
    expect(advance(op, "agent", "active", T(6))).toBe(op);
  });

  it("flags only an active step past its hard limit", () => {
    const op = advance(newOperation("o1", "resize", T(0)), "stop", "active", T(0));
    expect(overdueStep(op, Date.parse(T(0)) + 89_000)).toBeNull();
    expect(overdueStep(op, Date.parse(T(0)) + 91_000)?.def.key).toBe("stop");
  });

  it("maps provider stages to steps", () => {
    expect(stepForProviderStage("waiting for agent")).toBe("agent");
    expect(stepForProviderStage("finishing")).toBeNull();
  });
});
