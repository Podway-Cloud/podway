import { describe, expect, it } from "vitest";
import { groupOomByDay, oomSummary } from "../lib/oom-group";

const ev = (id: string, type: string, at: string, meta: Record<string, unknown> | null = null) => ({ id, type, at, meta });

describe("out-of-memory kills collapse to one line per day", () => {
  const events = [
    ev("1", "running", "2026-11-04T09:28:36Z"),
    ev("2", "oom_killed", "2026-11-04T09:25:36Z"),
    ev("3", "pod_repaired", "2026-11-04T09:25:36Z", { cause: "oom" }),
    ev("4", "resize_started", "2026-11-04T09:25:25Z"),
    ev("5", "oom_killed", "2026-11-04T08:51:33Z"),
    ev("6", "oom_killed", "2026-11-03T22:00:00Z"),
  ];
  it("one item per day at the newest kill; other events keep their order", () => {
    const items = groupOomByDay(events);
    expect(items.map((i) => (i.kind === "oom" ? `oom:${i.day}:${i.kills.length}:${i.repairs}` : i.event.id))).toEqual([
      "1",
      "oom:2026-11-04:2:1",
      "4",
      "oom:2026-11-03:1:0",
    ]);
  });
  it("says today / yesterday / a date", () => {
    const now = new Date("2026-11-04T12:00:00Z");
    expect(oomSummary("2026-11-04", 9, now)).toBe("9 out-of-memory kills today");
    expect(oomSummary("2026-11-03", 1, now)).toBe("1 out-of-memory kill yesterday");
    expect(oomSummary("2026-11-01", 2, now)).toBe("2 out-of-memory kills on Nov 1");
  });
});
