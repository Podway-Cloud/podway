import { describe, expect, it, vi, beforeEach } from "vitest";
import { existsSync, mkdtempSync, writeFileSync, mkdirSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// The pod-agent runs as root; we cannot chown in a test, so record the chown calls instead.
const chowned: string[] = [];
vi.mock("node:fs", async (orig) => {
  const real = await orig<typeof import("node:fs")>();
  return {
    ...real,
    chownSync: vi.fn((p: string) => void chowned.push(String(p))),
    lchownSync: vi.fn((p: string) => void chowned.push(String(p))),
  };
});

const { runSchedulerTick } = await import("../src/scheduler.js");
const { mkdirOwned, healOwnership } = await import("../src/owned-fs.js");
const { addRequest, removeRequest } = await import("../src/secret-requests.js");
const { respawnStartupProcess } = await import("../src/startup-supervisor.js");

beforeEach(() => void (chowned.length = 0));

function home() {
  const h = mkdtempSync(path.join(tmpdir(), "owned-"));
  mkdirSync(path.join(h, ".podway"));
  writeFileSync(path.join(h, ".podway", "jobs-reaudit-v1"), "x\n");
  return h;
}

describe("~/.podway ownership (emailprices.com, 2026-11-23)", () => {
  it("a --do job firing creates ~/.podway/jobs/runs/<job> owned by the pod user, every level", async () => {
    const h = home();
    const ops = path.join(h, ".podway");
    writeFileSync(
      path.join(ops, "ops-jobs.json"),
      JSON.stringify({ jobs: [{ id: "gsc-weekly", name: "GSC weekly", mode: "brief", instructions: "do it", schedule: { times: ["08:00"], timezone: "UTC" }, enabled: true }] }),
    );
    const r = await runSchedulerTick({
      sessionName: "main",
      jobsPath: path.join(ops, "ops-jobs.json"),
      statePath: path.join(ops, "ops-state.json"),
      runsLogPath: path.join(ops, "ops-runs.jsonl"),
      home: h,
      uid: 1000,
      gid: 1000,
      now: () => new Date("2026-11-23T08:00:30Z"),
      inject: async () => true,
      status: () => ({ status: "idle" }),
      makeRunId: (id) => `${id}-run`,
      bootTimeMs: 0,
    });
    expect(r.fired).toBe(true);
    for (const d of ["jobs", "jobs/runs", "jobs/runs/gsc-weekly"]) expect(chowned).toContain(path.join(ops, d));
    expect(chowned).not.toContain(ops); // pre-existing dirs are left alone
  });

  it("mkdirOwned chowns only what it created; no uid (not root) chowns nothing", () => {
    const h = home();
    mkdirOwned(path.join(h, ".podway", "a", "b"), 1000, 1000);
    expect(chowned.sort()).toEqual([path.join(h, ".podway", "a"), path.join(h, ".podway", "a", "b")]);
    chowned.length = 0;
    mkdirOwned(path.join(h, ".podway", "c"));
    expect(chowned).toEqual([]);
  });

  it("healOwnership chowns every entry not owned by the pod user, skipping trash/", () => {
    const h = home();
    const ops = path.join(h, ".podway");
    mkdirSync(path.join(ops, "jobs", "runs"), { recursive: true });
    writeFileSync(path.join(ops, "jobs", "current"), "r\n");
    mkdirSync(path.join(ops, "trash", "old"), { recursive: true });
    symlinkSync("/nonexistent", path.join(ops, "latest"));
    // A uid nothing here has, so every entry reads as "not the pod user's".
    const n = healOwnership(ops, 4242, 4242);
    expect(chowned).toEqual(expect.arrayContaining([ops, path.join(ops, "jobs"), path.join(ops, "jobs", "runs"), path.join(ops, "jobs", "current"), path.join(ops, "latest")]));
    expect(chowned.some((p) => p.startsWith(path.join(ops, "trash")))).toBe(false);
    expect(n).toBe(chowned.length);
  });

  it("saving a secret nobody asked for writes no request file; a real request belongs to the pod user", () => {
    const f = path.join(home(), ".podway", "secret-requests.json");
    removeRequest(f, "LEFT_ALONE", 1000, 1000);
    expect(existsSync(f)).toBe(false);
    addRequest(f, "A_KEY", "why", "t", 1000, 1000);
    expect(chowned).toContain(f);
  });

  it("a started process's log and pid file belong to the pod user", () => {
    const dir = path.join(home(), ".podway", "startup");
    const p = { slug: "x", command: "true", cwd: "/", pidfile: path.join(dir, "x.pid"), logfile: path.join(dir, "x.log") };
    respawnStartupProcess(p as never, { uid: 1000, gid: 1000, home: "/", spawnFn: (() => ({ pid: 4242, unref() {}, on() {} })) as never });
    expect(chowned).toEqual(expect.arrayContaining([dir, p.logfile, p.pidfile]));
  });
});
