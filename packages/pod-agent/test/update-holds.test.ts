import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { activeUpdateHolds } from "../src/update-holds.js";

const NOW = Date.parse("2026-10-28T02:00:00Z");
function file(holds: unknown): string {
  const f = path.join(mkdtempSync(path.join(tmpdir(), "holds-")), "update-holds.json");
  writeFileSync(f, JSON.stringify({ holds }));
  return f;
}
const alive = (pid: number) => pid === 100;

describe("activeUpdateHolds", () => {
  it("a pid hold counts only while its holder is alive", () => {
    const f = file([
      { reason: "crawl", since: "2026-10-28T01:00:00Z", pid: 100 },
      { reason: "dead crawl", since: "2026-10-28T01:00:00Z", pid: 200 },
    ]);
    expect(activeUpdateHolds(f, NOW, alive).map((h) => h.reason)).toEqual(["crawl"]);
  });
  it("a timed hold expires at its until", () => {
    const f = file([{ reason: "migration", since: "2026-10-28T01:00:00Z", until: "2026-10-28T03:00:00Z" }]);
    expect(activeUpdateHolds(f, NOW, alive)).toEqual([
      { reason: "migration", since: "2026-10-28T01:00:00.000Z", until: "2026-10-28T03:00:00.000Z" },
    ]);
    expect(activeUpdateHolds(f, Date.parse("2026-10-28T03:00:01Z"), alive)).toEqual([]);
  });
  it("every hold is capped at 24 h, even a live pid or a far until", () => {
    const f = file([
      { reason: "forever", since: "2026-10-27T01:00:00Z", pid: 100 },
      { reason: "far", since: "2026-10-27T01:00:00Z", until: "2030-01-01T00:00:00Z" },
      { reason: "fresh", since: "2026-10-28T01:00:00Z", until: "2030-01-01T00:00:00Z" },
    ]);
    expect(activeUpdateHolds(f, NOW, alive)).toEqual([
      { reason: "fresh", since: "2026-10-28T01:00:00.000Z", until: "2026-10-29T01:00:00.000Z" },
    ]);
  });
  it("no file or garbage means no holds", () => {
    expect(activeUpdateHolds(path.join(tmpdir(), "nope-holds.json"), NOW, alive)).toEqual([]);
    expect(activeUpdateHolds(file("x"), NOW, alive)).toEqual([]);
  });
});
