import { describe, expect, it } from "vitest";
import { cleanupMove, movePod, planMove, rollbackMove, MoveError, type MoveDeps } from "../src/pod-move.js";
import type { PodRecord } from "../src/types.js";

const T = { id: "phx", host: "216.0.0.1" };
const ID = "brave-otter-1a2b";
const LIST = "other\nbrave-otter-1a2b-moved-20261213\n";

function srcInst(status = "Running", extra: Record<string, string> = {}) {
  return {
    name: ID,
    status,
    config: { "volatile.eth0.hwaddr": "00:16:3e:aa:bb:cc", "volatile.cloud-init.instance-id": "cid-1", ...extra },
    devices: {
      root: { type: "disk", path: "/", pool: "podbay" },
      home: { type: "disk", pool: "podbay", source: `${ID}-home` },
      docker: { type: "disk", pool: "podbay", source: `${ID}-docker`, path: "/var/lib/docker" },
      eth0: { type: "nic", network: "podbr0" },
    },
  };
}

/** A fake box: scripts are recorded in order with the DB writes, so the tests see the interleaving. */
function harness(o: {
  status?: PodRecord["status"];
  provider?: string;
  running?: boolean;
  target?: unknown;
  health?: string;
  fail?: RegExp;
  list?: string;
  kept?: unknown;
  there?: string;
  now?: Date;
} = {}) {
  const trail: string[] = [];
  const row: Partial<PodRecord> = {
    id: ID,
    status: o.status ?? "running",
    provider: o.provider ?? "incus",
    updatingSince: null,
    maintenanceKind: null,
    updateStage: null,
  };
  let t = 0;
  const deps: MoveDeps = {
    now: () => o.now ?? new Date(Date.UTC(2026, 11, 13, 3, 0, t++)),
    log: () => undefined,
    store: {
      get: async () => ({ ...row }) as PodRecord,
      update: async (_id, patch) => {
        trail.push(`db ${JSON.stringify(patch)}`);
        Object.assign(row, patch);
        return { ...row } as PodRecord;
      },
    },
    sh: async (s) => {
      trail.push(s);
      if (o.fail?.test(s)) throw new Error(`boom: ${o.fail}`);
      const remote = s.startsWith("ssh ");
      if (s.includes("incus query") && s.includes(`/1.0/instances/${ID}'`)) {
        if (remote) return o.target ? JSON.stringify(o.target) : "";
        return JSON.stringify(srcInst(o.running === false ? "Stopped" : "Running"));
      }
      if (s.startsWith(`incus query '/1.0/instances/${ID}-moved`)) return JSON.stringify(o.kept ?? null);
      if (s.startsWith("sudo zfs get")) return "1000000000\n2000000000\n";
      if (remote && s.includes("zfs list -H -t all")) return o.there ?? "";
      if (s.startsWith("incus list")) return o.list ?? "";
      return "";
    },
    check: async (name) => {
      trail.push(`check ${name}`);
      return o.health ?? "AGENT=ok APP=none BIN=ok";
    },
  };
  const idx = (re: RegExp) => trail.findIndex((l) => re.test(l));
  return { deps, trail, row, idx };
}

describe("pod move", () => {
  it("moves a running pod: full send, mark, stop, incremental send, recover, flip provider, start, check, keep source", async () => {
    const h = harness();
    const plan = await planMove(h.deps, ID, T);
    expect(plan.volumes).toEqual([`${ID}-home`, `${ID}-docker`]);
    expect(plan.datasets).toEqual([
      `podbay/virtual-machines/${ID}`,
      `podbay/virtual-machines/${ID}.block`,
      `podbay/custom/default_${ID}-home`,
      `podbay/custom/default_${ID}-docker`,
    ]);
    expect(plan.bytes).toBe(3e9);
    const { downtimeMs } = await movePod(h.deps, plan);

    const presync = h.idx(/zfs send -c -p podbay\/virtual-machines\/brave-otter-1a2b@move-pre \|/);
    const mark = h.idx(/"maintenanceKind":"move"/);
    const stop = h.idx(/^incus stop brave-otter-1a2b /);
    const final = h.idx(/zfs send -c -p -i @move-pre /);
    const recover = h.idx(/incus admin recover/);
    const flip = h.idx(/"provider":"incus-phx"/);
    const start = h.idx(/^ssh .*incus start brave-otter-1a2b/);
    const check = h.idx(/^check brave-otter-1a2b/);
    const rename = h.idx(/incus rename brave-otter-1a2b brave-otter-1a2b-moved-20261213/);
    const clear = h.trail.lastIndexOf(`db ${JSON.stringify({ updatingSince: null, updateStage: null, maintenanceKind: null })}`);
    const order = [presync, mark, stop, final, recover, flip, start, check, rename, clear];
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // Every dataset streams, in parallel, into the same name on the target; the incremental recv may roll back.
    expect(h.trail[presync]!.match(/ & pids=/g)).toHaveLength(4);
    expect(h.trail[presync]).toMatch(/sudo zfs recv -u podbay\/movein\/custom\/default_brave-otter-1a2b-docker/);
    expect(h.trail[final]).toMatch(/sudo zfs recv -u -F podbay\/movein\/virtual-machines\/brave-otter-1a2b\.block/);
    // Pre-syncs wait under podbay/movein (invisible to recover); the move renames its own into place first.
    expect(h.trail[recover]).toMatch(/zfs list -H -o name podbay\/movein\/custom\/default_brave-otter-1a2b-home@move-\d+ [\s\S]*zfs rename/);
    expect(h.trail[recover]).toMatch(/zfs rename podbay\/movein\/custom\/default_brave-otter-1a2b-home podbay\/custom\/default_brave-otter-1a2b-home[\s\S]*incus admin recover/);
    // Recover refuses to import anything that is not this pod's.
    expect(h.trail[recover]).toContain('[ -z "$extra" ] || { echo "refusing recover');
    expect(h.trail[rename]).toMatch(/boot\.autostart=false user\.podway\.moved_to=phx/);
    expect(h.row).toMatchObject({ provider: "incus-phx", updatingSince: null, maintenanceKind: null });
    expect(downtimeMs).toBeGreaterThan(0);
  });

  it("no ssh in a script reads its stdin except a pipe's zfs recv (bash -s would lose the rest of the script)", async () => {
    const h = harness();
    await movePod(h.deps, await planMove(h.deps, ID, T));
    const scripts = h.trail.filter((x) => !x.startsWith("db ") && !x.startsWith("check "));
    let n = 0;
    for (const x of scripts) {
      if (x.startsWith("ssh ")) (n++, expect(x.endsWith("</dev/null")).toBe(true));
      for (const l of x.split("\n")) {
        if (/^ssh /.test(l) && !x.startsWith("ssh ")) (n++, expect(l).toContain("' </dev/null"));
        if (/\| ssh /.test(l)) expect(l).toMatch(/\| ssh [^|]*zfs recv/);
      }
    }
    expect(n).toBeGreaterThan(5);
  });

  it("a pod pre-synced earlier only sends the increment", async () => {
    const there = ["", ".block"].map((x) => `podbay/virtual-machines/${ID}${x}`).concat(["home", "docker"].map((v) => `podbay/custom/default_${ID}-${v}`)).map((d) => d.replace("podbay/", "podbay/movein/"));
    const h = harness({ there: there.flatMap((d) => [d, `${d}@move-pre`]).join("\n") });
    const plan = await planMove(h.deps, ID, T);
    expect(plan.presynced).toBe(true);
    await movePod(h.deps, plan);
    expect(h.idx(/@move-pre \|/)).toBe(-1);
    expect(h.idx(/-i @move-pre /)).toBeGreaterThan(0);
  });

  it("a re-run pre-sync skips datasets an interrupted one already landed", async () => {
    const fs = `podbay/virtual-machines/${ID}`;
    const st = `podbay/movein/virtual-machines/${ID}`;
    const h = harness({ there: `${st}\n${st}@move-pre` });
    const plan = await planMove(h.deps, ID, T);
    expect(plan.presynced).toBe(false);
    await movePod(h.deps, plan);
    const full = h.trail[h.idx(/@move-pre \|/)]!;
    expect(full).not.toContain(`${fs}@move-pre |`);
    expect(full).toContain(`${fs}.block@move-pre |`);
    // The incremental send still covers every dataset.
    expect(h.trail[h.idx(/-i @move-pre /)]).toContain(`${fs}@move-`);
  });

  it("a suspended pod is copied and left stopped: no stop, no start, no check", async () => {
    const h = harness({ status: "suspended", running: false });
    await movePod(h.deps, await planMove(h.deps, ID, T));
    expect(h.idx(/^incus stop /)).toBe(-1);
    expect(h.idx(/incus start /)).toBe(-1);
    expect(h.idx(/^check /)).toBe(-1);
    expect(h.row).toMatchObject({ provider: "incus-phx", status: "suspended", maintenanceKind: null });
  });

  it("an unhealthy pod on the target goes back to box 1: target stopped, provider back, source started", async () => {
    const h = harness({ health: "AGENT=fail APP=none BIN=ok" });
    await expect(movePod(h.deps, await planMove(h.deps, ID, T))).rejects.toThrow(/not healthy/);
    const back = h.idx(/"provider":"incus"(?!-)/);
    expect(h.idx(/^ssh .*incus stop brave-otter-1a2b --force/)).toBeGreaterThan(h.idx(/^check /));
    expect(back).toBeGreaterThan(h.idx(/^check /));
    expect(h.idx(/^incus start brave-otter-1a2b </)).toBeGreaterThan(back);
    expect(h.idx(/incus rename/)).toBe(-1);
    expect(h.row).toMatchObject({ provider: "incus", updatingSince: null, maintenanceKind: null });
  });

  it("a failed recover restarts the source and never touches the provider", async () => {
    const h = harness({ fail: /incus admin recover/ });
    await expect(movePod(h.deps, await planMove(h.deps, ID, T))).rejects.toThrow(/boom/);
    expect(h.idx(/"provider"/)).toBe(-1);
    expect(h.idx(/^incus start brave-otter-1a2b </)).toBeGreaterThan(h.idx(/incus admin recover/));
    expect(h.row).toMatchObject({ provider: "incus", maintenanceKind: null, updatingSince: null });
  });

  it("refuses what it must not move", async () => {
    await expect(planMove(harness({ provider: "incus-phx" }).deps, ID, T)).rejects.toThrow(MoveError);
    await expect(planMove(harness({ status: "provisioning" }).deps, ID, T)).rejects.toThrow(/provisioning/);
    await expect(planMove(harness().deps, "x; rm -rf /", T)).rejects.toThrow(/bad pod id/);
    const busy = harness();
    busy.row.maintenanceKind = "update";
    busy.row.updatingSince = new Date().toISOString();
    await expect(planMove(busy.deps, ID, T)).rejects.toThrow(/maintenance/);
    // Never overwrite anything already on the target.
    await expect(planMove(harness({ target: { status: "Stopped", config: {} } }).deps, ID, T)).rejects.toThrow(/already exists/);
    await expect(planMove(harness({ there: `podbay/custom/default_${ID}-home` }).deps, ID, T)).rejects.toThrow(/not a finished pre-sync/);
  });

  it("rollback stops the target copy, renames the source back, flips the provider and starts it", async () => {
    const h = harness({ provider: "incus-phx", target: { status: "Running", config: {} }, list: LIST });
    await rollbackMove(h.deps, ID, T);
    const stop = h.idx(/^ssh .*incus stop brave-otter-1a2b/);
    const rename = h.idx(/incus rename brave-otter-1a2b-moved-20261213 brave-otter-1a2b/);
    const back = h.idx(/"provider":"incus"(?!-)/);
    const start = h.idx(/^incus start brave-otter-1a2b </);
    expect(stop).toBeGreaterThanOrEqual(0);
    expect([stop, rename, back, start]).toEqual([stop, rename, back, start].sort((x, y) => x - y));
    expect(start).toBeGreaterThan(back);
    expect(h.row).toMatchObject({ provider: "incus", maintenanceKind: null, updatingSince: null });
  });

  it("cleanup deletes the kept source and its volumes only after the keep window (or --force)", async () => {
    const kept = srcInst("Stopped", { "user.podway.moved_to": "phx", "user.podway.moved_at": "2026-12-13T03:00:00Z" });
    const early = harness({ provider: "incus-phx", list: `${ID}-moved-20261213`, kept, now: new Date("2026-12-14T03:00:00Z") });
    await expect(cleanupMove(early.deps, ID, T)).rejects.toThrow(/less than 3 days/);
    expect(early.idx(/incus delete/)).toBe(-1);

    const late = harness({ provider: "incus-phx", list: `${ID}-moved-20261213`, kept, now: new Date("2026-12-17T03:00:00Z") });
    await cleanupMove(late.deps, ID, T);
    const del = late.trail[late.idx(/incus delete brave-otter-1a2b-moved-20261213/)]!;
    expect(del).toMatch(/volume delete podbay brave-otter-1a2b-home/);
    expect(del).toMatch(/volume delete podbay brave-otter-1a2b-docker/);

    // Never deletes a pod that still lives on box 1.
    await expect(cleanupMove(harness({ list: `${ID}-moved-20261213`, kept }).deps, ID, T, true)).rejects.toThrow(/not settled/);
  });
});
