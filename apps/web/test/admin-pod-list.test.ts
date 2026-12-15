import { describe, expect, it } from "vitest";
import { buildPodRows, listPods, parsePodQuery, podRam, ramPct } from "../lib/admin-pod-list";
import type { Fleet } from "../lib/fleet";

type FP = Fleet["pods"][number];
const NOW = Date.parse("2026-11-04T12:00:00Z");
const pod = (id: string, o: Partial<FP["pod"]> = {}, f: Partial<FP> = {}): FP =>
  ({
    pod: { id, name: id, ownerId: "dana", environmentName: "nextjs-starter", status: "running", size: "s", lastActiveAt: new Date(NOW - 60_000).toISOString(), imageDigest: null, ...o },
    usage: null, machineCount: 1, stale: false, slots: 1, estUsd: 4, oomToday: 0, ...f,
  }) as FP;

// size "s" = 4 GB → RAM % is of 4096 MB
const pods = [
  pod("hot", {}, { oomToday: 2 }), //                  OOM → attention + heavy
  pod("full", { ownerId: "mia" }), //                  RAM 95% → attention + heavy
  pod("busy", { environmentName: "twenty" }), //       CPU 85% → heavy only
  pod("old", { lastActiveAt: new Date(NOW - 8 * 86_400_000).toISOString() }, { stale: true }), // idle 8d + needs update
  pod("broken", { status: "error" }),
  pod("nap", { status: "suspended" }),
  pod("test:1", { ownerId: "velsa" }),
];
const usage = (cpuPct: number) => ({ cpuPct, homeUsedMb: 1000, homeTotalMb: 20000, rootUsedMb: null, rootTotalMb: null });
const rows = buildPodRows(pods, {
  boxes: [{ pods: [{ id: "full", ramUsedMb: Math.round(4096 * 0.95) }, { id: "hot", ramUsedMb: 1000 }] }] as never,
  signals: {
    hot: { usage: usage(10), claude: true, codex: null },
    full: { usage: usage(5), claude: false, codex: true },
    busy: { usage: usage(85), claude: false, codex: null },
    old: { usage: null, claude: true, codex: null },
  },
  owners: new Map([["dana", "Dana Ko"], ["mia", "Mia Ortiz"], ["velsa", "velsa"]]),
  now: NOW,
});
const ids = (q: Record<string, string>) => listPods(rows, parsePodQuery(q)).rows.map((r) => r.p.pod.id);

describe("admin pods list (views + refine + sort, all from the URL)", () => {
  it("each view applies its rule; 'Needs attention' is error OR OOM today OR RAM > 90% — NOT needs-update", () => {
    expect(ids({ view: "attention" }).sort()).toEqual(["broken", "full", "hot"]);
    expect(ids({ view: "heavy" }).sort()).toEqual(["busy", "full", "hot"]);
    expect(ids({ view: "idle" })).toEqual(["old"]);
    expect(ids({ view: "update" })).toEqual(["old"]);
    expect(ids({ view: "suspended" })).toEqual(["nap"]);
    expect(ids({ view: "test" })).toEqual(["test:1"]);
  });

  it("tab counts follow the refine filters, so a count is what the click shows", () => {
    const { counts } = listPods(rows, parsePodQuery({ owner: "mia" }));
    expect(counts).toMatchObject({ all: 1, attention: 1, heavy: 1, idle: 0 });
    expect(listPods(rows, parsePodQuery({})).counts.all).toBe(7);
  });

  it("refines by owner, app, agent and search; an unreachable pod is never 'no agent'", () => {
    expect(ids({ owner: "dana", app: "twenty" })).toEqual(["busy"]);
    expect(ids({ agent: "codex" })).toEqual(["full"]);
    expect(ids({ agent: "none" })).toEqual(["busy"]); // nap/broken/test:1 did not answer → unknown, not "none"
    expect(ids({ q: "MIA" })).toEqual(["full"]); // owner name is searchable
  });

  it("sorts numbers biggest-first by default and puts unknowns last", () => {
    expect(ids({ sort: "cpu" }).slice(0, 3)).toEqual(["busy", "hot", "full"]);
    expect(ids({ sort: "memory" })[0]).toBe("full");
    expect(ids({ sort: "pod", dir: "asc" })[0]).toBe("broken");
  });

  it("ignores junk in the URL instead of failing", () => {
    expect(parsePodQuery({ view: "drop", sort: "x", agent: "root", dir: "sideways" })).toMatchObject({ view: "all", sort: "pod", agent: "", dir: "asc" });
  });
});

describe("RAM is what the pod uses, not what its VM holds on the box (audit 2026-11-04)", () => {
  // ogo.co.il prod, XL 16 GB: the VM holds 16,198 MB on the box (cache + freed pages); inside, 3,318 MB used.
  const ogo = pod("ogo", { size: "xl" });
  const sig = { usage: { cpuPct: 3, homeUsedMb: 1, homeTotalMb: 10, rootUsedMb: null, rootTotalMb: null, memUsedMb: 3318, memTotalMb: 16384 }, claude: true, codex: null };
  const [r] = buildPodRows([ogo], { boxes: [{ pods: [{ id: "ogo", ramUsedMb: 16198 }] }] as never, signals: { ogo: sig }, owners: new Map(), now: NOW });
  it("reads 20%, and a healthy pod is not flagged for attention", () => {
    expect(ramPct(r)).toBe(20);
    expect(podRam(r).own).toBe(true);
    expect(listPods([r], parsePodQuery({ view: "attention" })).rows).toHaveLength(0);
  });
  it("an older pod-agent that sends no memory falls back to the held number, marked as not its own", () => {
    const [old] = buildPodRows([ogo], { boxes: [{ pods: [{ id: "ogo", ramUsedMb: 16198 }] }] as never, signals: { ogo: { ...sig, usage: { ...sig.usage, memUsedMb: undefined, memTotalMb: undefined } } }, owners: new Map(), now: NOW });
    expect(podRam(old)).toEqual({ usedMb: 16198, totalMb: 16384, own: false });
  });
});
