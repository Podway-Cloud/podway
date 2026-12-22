import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync, existsSync, appendFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  runSchedulerTick,
  localParts,
  dueJobs,
  reduceRuns,
  compactRunLog,
  RUNS_PER_JOB,
  jobsOverdueMs,
  jobHeld,
  jobAlertHeldMs,
  runningJobHolds,
  REAUDIT_NOTICE,
  jobTitle,
  jobLine,
  noticeFor,
  type SchedulerOptions,
  type OpsJob,
} from "../src/scheduler.js";

function tmp() {
  const dir = mkdtempSync(path.join(tmpdir(), "sched-"));
  writeFileSync(path.join(dir, "jobs-reaudit-v1"), "test\n"); // already re-audited; the re-audit tests remove it
  return {
    dir,
    jobsPath: path.join(dir, "ops-jobs.json"),
    statePath: path.join(dir, "ops-state.json"),
    runsLogPath: path.join(dir, "ops-runs.jsonl"),
  };
}

function opts(
  p: ReturnType<typeof tmp>,
  now: Date,
  extra: Partial<SchedulerOptions> = {},
): { o: SchedulerOptions; injected: string[] } {
  const injected: string[] = [];
  const o: SchedulerOptions = {
    sessionName: "main",
    jobsPath: p.jobsPath,
    statePath: p.statePath,
    runsLogPath: p.runsLogPath,
    now: () => now,
    inject: async (text) => {
      injected.push(text);
      return true;
    },
    status: () => ({ status: "idle" }),
    makeRunId: (jobId) => `${jobId}-run`,
    // Default: boot at epoch 0, so every run counts as "this boot" (i.e. restart-awareness
    // is off unless a test opts in). Restart tests override this.
    bootTimeMs: 0,
    ...extra,
  };
  return { o, injected };
}

function writeJobs(p: ReturnType<typeof tmp>, jobs: OpsJob[]) {
  writeFileSync(p.jobsPath, JSON.stringify({ jobs }));
}

const brief: OpsJob = {
  id: "brief",
  name: "Morning brief",
  mode: "brief",
  schedule: { times: ["08:00"], timezone: "UTC" },
  enabled: true,
};
const watch: OpsJob = {
  id: "uptime",
  name: "Uptime",
  mode: "watch",
  schedule: { everyMinutes: 30, timezone: "UTC" },
  enabled: true,
};

describe("localParts", () => {
  it("formats date + HH:MM in the given timezone; falls back to UTC on a bad zone", () => {
    const inst = new Date("2026-07-22T06:30:00Z");
    expect(localParts(inst, "Europe/Berlin")).toEqual({ date: "2026-07-22", hhmm: "08:30", weekday: 3 });
    expect(localParts(inst, "Not/AZone")).toEqual({ date: "2026-07-22", hhmm: "06:30", weekday: 3 });
  });
  it("computes the weekday in the given timezone (0=Sun..6=Sat)", () => {
    expect(localParts(new Date("2026-08-03T12:00:00Z"), "UTC").weekday).toBe(1); // Monday
    // Sunday in UTC, but Monday in Asia/Jerusalem (UTC+3) — the LOCAL weekday wins.
    expect(localParts(new Date("2026-08-02T22:00:00Z"), "Asia/Jerusalem").weekday).toBe(1);
  });
});

describe("dueJobs", () => {
  it("daily-time job is due once the time passes, not before", () => {
    expect(dueJobs([brief], { jobs: {} }, new Date("2026-07-22T07:59:00Z"))).toHaveLength(0);
    expect(dueJobs([brief], { jobs: {} }, new Date("2026-07-22T08:01:00Z"))).toHaveLength(1);
  });
  it("interval job is due when everyMinutes elapsed since lastRunAt", () => {
    const state = { jobs: { uptime: { lastRunAt: "2026-07-22T08:00:00Z" } } };
    expect(dueJobs([watch], state, new Date("2026-07-22T08:20:00Z"))).toHaveLength(0);
    expect(dueJobs([watch], state, new Date("2026-07-22T08:31:00Z"))).toHaveLength(1);
  });
  it("disabled jobs never fire", () => {
    expect(dueJobs([{ ...brief, enabled: false }], { jobs: {} }, new Date("2026-07-22T09:00:00Z"))).toHaveLength(0);
  });
  it("a times job restricted to weekdays fires only on those days", () => {
    const mon = { ...brief, schedule: { times: ["08:00"], timezone: "UTC", days: [1] } };
    expect(dueJobs([mon], { jobs: {} }, new Date("2026-08-03T08:01:00Z"))).toHaveLength(1); // Monday
    expect(dueJobs([mon], { jobs: {} }, new Date("2026-08-04T08:01:00Z"))).toHaveLength(0); // Tuesday
    const wd = { ...brief, schedule: { times: ["08:00"], timezone: "UTC", days: [1, 2, 3, 4, 5] } };
    expect(dueJobs([wd], { jobs: {} }, new Date("2026-08-04T08:01:00Z"))).toHaveLength(1); // Tue (weekday)
    expect(dueJobs([wd], { jobs: {} }, new Date("2026-08-08T08:01:00Z"))).toHaveLength(0); // Sat (weekend)
  });
  it("no days restriction = every day (back-compat)", () => {
    expect(dueJobs([brief], { jobs: {} }, new Date("2026-08-08T08:01:00Z"))).toHaveLength(1); // Sat, still fires
  });
});

describe("reduceRuns", () => {
  it("marks a run terminal once a succeeded/failed event arrives", () => {
    const runs = reduceRuns([
      { runId: "r1", jobId: "brief", event: "started", at: "2026-07-22T08:00:00Z" },
      { runId: "r2", jobId: "uptime", event: "started", at: "2026-07-22T08:00:00Z" },
      { runId: "r1", jobId: "brief", event: "succeeded", at: "2026-07-22T08:05:00Z" },
    ]);
    expect(runs.get("r1")?.terminal).toBe(true);
    expect(runs.get("r2")?.terminal).toBeUndefined();
  });
});

describe("runSchedulerTick", () => {
  it("no-ops with no config / no jobs", async () => {
    const p = tmp();
    const { o } = opts(p, new Date("2026-07-22T08:00:00Z"));
    expect(await runSchedulerTick(o)).toEqual({ fired: false, reason: "no-config" });
    writeJobs(p, []);
    expect(await runSchedulerTick(o)).toEqual({ fired: false, reason: "no-jobs" });
  });

  it("fires a due job once, logs a started event, and doesn't re-fire it", async () => {
    const p = tmp();
    writeJobs(p, [brief]);
    const { o, injected } = opts(p, new Date("2026-07-22T08:00:30Z"));

    const r1 = await runSchedulerTick(o);
    expect(r1).toEqual({ fired: true, kind: "run", jobId: "brief", runId: "brief-run" });
    expect(injected).toHaveLength(1);
    // Owner, 2026-11-12: one short readable line; the run id, instructions and the close command come from
    // `podway job start` (which tells the agent to `podway job done`, so the dead-man still gets its event).
    expect(injected[0]).toBe("⏰ Morning brief — podway job start");

    const r2 = await runSchedulerTick(o);
    expect(r2).toEqual({ fired: false, reason: "none-due" });
    expect(injected).toHaveLength(1);

    const events = readFileSync(p.runsLogPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(events).toEqual([
      expect.objectContaining({ runId: "brief-run", jobId: "brief", event: "started" }),
    ]);
  });

  it("a one-shot job fires once at its time, then removes itself from the jobs file", async () => {
    // makore.app prod (2026-09-03): every one-off wake became a DAILY job that re-fired until an agent
    // deleted it by hand.
    const p = tmp();
    const once: OpsJob = { id: "once", name: "Wake once", mode: "routine", enabled: true, schedule: { at: "2026-07-22T08:02:00Z" } };
    writeJobs(p, [once, brief]);
    const before = opts(p, new Date("2026-07-22T08:01:00Z"));
    expect((await runSchedulerTick(before.o)).fired && before.injected.some((t) => t.includes("Wake once"))).toBe(false);

    const { o, injected } = opts(p, new Date("2026-07-22T08:02:30Z"), { makeRunId: (id) => `${id}-run` });
    // brief (08:00) is due too; one per tick, earliest-due first — fire until neither is due.
    await runSchedulerTick(o);
    await runSchedulerTick(o);
    expect(injected.filter((t) => t.includes("Wake once"))).toHaveLength(1);
    const left = JSON.parse(readFileSync(p.jobsPath, "utf8")).jobs.map((j: OpsJob) => j.id);
    expect(left).toEqual(["brief"]);
    expect(await runSchedulerTick(o)).toEqual({ fired: false, reason: "none-due" });
  });

  it("a new daily job does NOT fire a slot that passed before it existed (2026-09-27)", async () => {
    const p = tmp();
    writeJobs(p, [{ ...brief, schedule: { times: ["00:50"], timezone: "UTC" } }]);
    const { o, injected } = opts(p, new Date("2026-09-27T19:41:30Z")); // added at 19:41, slot 00:50
    expect(await runSchedulerTick(o)).toEqual({ fired: false, reason: "none-due" });
    expect(injected).toHaveLength(0);
    // …but it fires at the slot the next day.
    const next = opts(p, new Date("2026-09-28T00:50:10Z"));
    expect((await runSchedulerTick(next.o)).fired).toBe(true);
  });

  // schedule-job-kinds: the pasted ~40-line block filled owners' chats (ogo.co.il, 2026-10-14). A chat job's
  // turn is ONE line pointing at `podway schedule show`, plus how to close the run.
  it("types a ONE-line chat trigger that points at the instructions, not the instructions themselves", async () => {
    const p = tmp();
    writeJobs(p, [{ ...brief, instructions: "pull GSC week-over-week and message me" }]);
    const { o, injected } = opts(p, new Date("2026-07-22T08:00:30Z"), { home: p.dir });
    expect((await runSchedulerTick(o)).fired).toBe(true);
    expect(injected[0]).not.toContain("pull GSC week-over-week");
    expect(injected[0]).not.toContain("\n");
    expect(injected[0]).toBe("⏰ Morning brief — podway job start");
    // The instructions live in the run's own file (a one-shot job is already gone from the jobs file);
    // `podway job start` prints them.
    const file = ".podway/jobs/runs/brief/brief-run.md";
    expect(readFileSync(path.join(p.dir, file), "utf8")).toBe("pull GSC week-over-week and message me");
    const events = readFileSync(p.runsLogPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(events[0]).toMatchObject({ runId: "brief-run", jobTitle: "Morning brief", kind: "chat" });
  });

  it("runs an exec job ON TIME while the agent is busy, silently on success, one line on failure", async () => {
    const p = tmp();
    writeJobs(p, [{ ...watch, id: "ping", name: "ping", kind: "exec", exec: "curl -fsS x" }]);
    let now = new Date("2026-07-22T08:00:00Z");
    let busy = true;
    const results = [{ ok: true, summary: "" }, { ok: false, summary: "exit 22: 404" }];
    const ran: string[] = [];
    const { o, injected } = opts(p, now, {
      now: () => now,
      status: () => ({ status: busy ? "busy" : "idle" }),
      runBackground: async (job) => (ran.push(job.id), results.shift()!),
    });
    await runSchedulerTick(o); // busy, but the script still runs
    await new Promise((r) => setImmediate(r));
    expect(ran).toEqual(["ping"]);
    busy = false;
    expect(await runSchedulerTick(o)).toEqual({ fired: false, reason: "none-due" }); // success → nothing typed
    now = new Date("2026-07-22T08:31:00Z");
    busy = true;
    await runSchedulerTick(o); // second run fails while busy: the notice WAITS (no busy fallback)
    await new Promise((r) => setImmediate(r));
    expect(injected).toHaveLength(0);
    busy = false;
    expect(await runSchedulerTick(o)).toEqual({ fired: true, kind: "notice" });
    expect(injected).toHaveLength(1);
    expect(injected[0]).toBe('[podway job] Script "ping" failed: exit 22: 404.');
    const events = readFileSync(p.runsLogPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(events.filter((e) => e.event === "failed")).toHaveLength(1);
    expect(events.find((e) => e.event === "started").kind).toBe("exec");
  });

  it("a script that keeps failing says so once, then once when it works again", async () => {
    const p = tmp();
    writeJobs(p, [{ ...watch, id: "chk", name: "chk", kind: "exec", exec: "x" }]);
    let now = new Date("2026-07-22T08:00:00Z");
    const results = [false, false, false, true].map((ok) => ({ ok, summary: ok ? "" : "exit 1: down" }));
    const { o, injected } = opts(p, now, { now: () => now, runBackground: async () => results.shift() ?? { ok: true, summary: "" } });
    for (let i = 0; i < 4; i++) {
      await runSchedulerTick(o);
      await new Promise((r) => setImmediate(r));
      now = new Date(now.getTime() + 31 * 60_000);
    }
    for (let i = 0; i < 4; i++) await runSchedulerTick(o);
    // (each notice waits a 31-min fake tick, so it carries a "[held …]" stamp — not what this test is about)
    expect(injected.map((t) => t.replace(/ \[held .*\]$/, ""))).toEqual(['[podway job] Script "chk" failed: exit 1: down.', '[podway job] Script "chk" works again.']);
  });

  // Exit 75 = "needs attention" (bug e08a3f08): watchers could only wake the agent by failing, so every normal
  // event read "Script X failed", and a second event inside a failing streak was swallowed by the once-per-streak rule.
  it("noticeFor: exit 75 from a script is a bell notice with the first output line, not a failure", () => {
    const job = { ...watch, id: "orders", name: "orders", kind: "exec" as const, exec: "x" };
    const long = "y".repeat(300);
    expect(noticeFor(job, { ok: false, code: 75, summary: "\n  New order #12 from Ana  \nsecond line", log: "/l.log" }))
      .toBe("🔔 orders: New order #12 from Ana Log: /l.log");
    expect(noticeFor(job, { ok: false, code: 75, summary: long })).toBe(`🔔 orders: ${"y".repeat(200)}`);
    expect(noticeFor(job, { ok: false, code: 75, summary: "" })).toBe("🔔 orders: needs attention");
    expect(noticeFor(job, { ok: false, code: 1, summary: "exit 1: down" })).toBe('[podway job] Script "orders" failed: exit 1: down.');
  });

  it("attention runs are logged as 'attention', each one notifies, and they never count as failures", async () => {
    const p = tmp();
    writeJobs(p, [{ ...watch, id: "w", name: "watcher", kind: "exec", exec: "x" }]);
    let now = new Date("2026-07-22T08:00:00Z");
    const results = [
      { ok: false, code: 75, summary: "event A" },
      { ok: false, code: 75, summary: "event B" },
      { ok: false, code: 1, summary: "exit 1: down" },
      { ok: false, code: 75, summary: "event C" }, // inside a failing streak: still alerts
    ];
    const { o, injected } = opts(p, now, { now: () => now, runBackground: async () => results.shift()! });
    for (let i = 0; i < 4; i++) {
      await runSchedulerTick(o);
      await new Promise((r) => setImmediate(r));
      if (i !== 2) expect(jobAlertHeldMs(p.statePath, now.getTime())).toBeNull(); // attention never holds as a failure
      await runSchedulerTick(o);
      now = new Date(now.getTime() + 31 * 60_000);
    }
    expect(injected).toEqual(["🔔 watcher: event A", "🔔 watcher: event B", '[podway job] Script "watcher" failed: exit 1: down.', "🔔 watcher: event C"]);
    const events = readFileSync(p.runsLogPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(events.filter((e) => e.event !== "started").map((e) => e.event)).toEqual(["attention", "attention", "failed", "attention"]);
  });

  it("the real script runner turns exit 75 into a bell with the first stdout line", async () => {
    const p = tmp();
    writeJobs(p, [{ ...watch, id: "w", name: "watcher", kind: "exec", exec: "echo; echo 'New order #7'; echo more; exit 75" }]);
    const { o, injected } = opts(p, new Date("2026-07-22T08:00:00Z"), { home: p.dir });
    await runSchedulerTick(o);
    for (let i = 0; i < 100 && !existsSync(path.join(p.dir, ".podway/jobs/runs/w/w-run.log")); i++) await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => setTimeout(r, 50));
    await runSchedulerTick(o);
    expect(injected[0]).toBe(`🔔 watcher: New order #7 Log: ${path.join(p.dir, ".podway/jobs/runs/w/w-run.log")}`);
  });

  it("a failure with a NEW error inside a failing streak is reported; the same error is not", async () => {
    const p = tmp();
    writeJobs(p, [{ ...watch, id: "chk", name: "chk", kind: "exec", exec: "x" }]);
    let now = new Date("2026-07-22T08:00:00Z");
    const results = ["exit 1: down 12:00", "exit 1: down 12:30", "exit 2: disk full"].map((summary) => ({ ok: false, code: 1, summary }));
    const { o, injected } = opts(p, now, { now: () => now, runBackground: async () => results.shift()! });
    for (let i = 0; i < 3; i++) {
      await runSchedulerTick(o);
      await new Promise((r) => setImmediate(r));
      await runSchedulerTick(o);
      now = new Date(now.getTime() + 31 * 60_000);
    }
    expect(injected).toEqual(['[podway job] Script "chk" failed: exit 1: down 12:00.', '[podway job] Script "chk" failed: exit 2: disk full.']);
  });

  it("held attention notices coalesce to the latest text with a count, and never swallow a held failure", async () => {
    const p = tmp();
    writeJobs(p, [{ ...watch, id: "w", name: "watcher", kind: "exec", exec: "x" }]);
    let now = new Date("2026-07-22T08:00:00Z");
    let busy = true;
    const results = [
      { ok: false, code: 1, summary: "exit 1: down" },
      { ok: false, code: 75, summary: "event A" },
      { ok: false, code: 75, summary: "event B" },
    ];
    const { o, injected } = opts(p, now, {
      now: () => now,
      status: () => ({ status: busy ? "busy" : "idle" }),
      runBackground: async () => results.shift() ?? { ok: true, summary: "" }, // later ticks: quiet successes
    });
    for (let i = 0; i < 3; i++) {
      await runSchedulerTick(o);
      await new Promise((r) => setImmediate(r));
      now = new Date(now.getTime() + 31 * 60_000);
    }
    expect(jobAlertHeldMs(p.statePath, now.getTime())).toBe(93 * 60_000); // the held failure still counts
    busy = false;
    for (let i = 0; i < 3; i++) await runSchedulerTick(o);
    expect(injected.map((t) => t.replace(/ \[held .*?(; latest of (\d+) updates)? — .*\]$/, (_, _m, n) => (n ? ` (x${n})` : "")))).toEqual([
      '[podway job] Script "watcher" failed: exit 1: down.',
      "🔔 watcher: event B (x2)",
    ]);
  });

  it("a question box holds failures: ONE line per job on resume, stamped with when, and the held age is reported", async () => {
    // crypto sail club, 2026-11-30: an AskUserQuestion sat 20:03Z→08:04Z; a flapping script queued a
    // failed/works-again pair every ~10 min and ~40 stale lines then dripped in one per turn.
    const p = tmp();
    writeJobs(p, [
      { ...watch, id: "alert", name: "req-alert", everyMinutes: 5, schedule: { everyMinutes: 5, timezone: "UTC" }, kind: "exec", exec: "x" },
      { ...watch, id: "site", name: "site-up", kind: "exec", exec: "y" },
    ]);
    let now = new Date("2026-11-29T20:36:00Z");
    let waiting = true;
    const flap = [false, true, false, true, false];
    const { o, injected } = opts(p, now, {
      now: () => now,
      status: () => (waiting ? { status: "waiting", waitingFor: "input needed" } : { status: "idle" }),
      runBackground: async (job) =>
        job.id === "site" ? { ok: false, summary: "exit 1: HTTP 530" } : { ok: flap.shift() ?? false, summary: "exit 3" },
    });
    for (let i = 0; i < 5; i++) {
      await runSchedulerTick(o);
      await new Promise((r) => setImmediate(r));
      now = new Date(now.getTime() + 6 * 60_000);
    }
    expect(injected).toHaveLength(0); // never typed into an open question
    expect(jobAlertHeldMs(p.statePath, now.getTime())).toBe(30 * 60_000);
    now = new Date("2026-11-30T08:04:47Z");
    waiting = false;
    for (let i = 0; i < 6; i++) await runSchedulerTick(o);
    expect(injected).toEqual([
      '[podway job] Script "req-alert" failed: exit 3. [held 11 h, since 20:36Z; latest of 5 updates — the session was busy or waiting on you]',
      '[podway job] Script "site-up" failed: exit 1: HTTP 530. [held 11 h, since 20:36Z — the session was busy or waiting on you]',
    ]);
    expect(jobAlertHeldMs(p.statePath, now.getTime())).toBeNull();
  });

  it("agent job: quiet on OK, one summary line otherwise; one agent run at a time", async () => {
    const p = tmp();
    const a = { ...brief, id: "a1", name: "routine", kind: "agent" as const, promptFile: "~/ops/r.md" };
    const b = { ...brief, id: "a2", name: "second", kind: "agent" as const, promptFile: "~/ops/s.md" };
    writeJobs(p, [a, b]);
    const pending: Array<(r: { ok: boolean; summary: string }) => void> = [];
    const ran: string[] = [];
    const { o, injected } = opts(p, new Date("2026-07-22T08:00:30Z"), {
      runBackground: (job) => new Promise((res) => (ran.push(job.id), pending.push(res))),
    });
    await runSchedulerTick(o);
    expect(ran).toEqual(["a1"]); // a2 waits for the agent slot
    pending.shift()!({ ok: true, summary: "OK" });
    await new Promise((r) => setImmediate(r));
    await runSchedulerTick(o);
    expect(ran).toEqual(["a1", "a2"]);
    expect(injected).toHaveLength(0); // OK → silent
    pending.shift()!({ ok: true, summary: "2 pages need a new description" });
    await new Promise((r) => setImmediate(r));
    expect(await runSchedulerTick(o)).toEqual({ fired: true, kind: "notice" });
    expect(injected[0]).toBe('[podway job] "second": 2 pages need a new description');
  });

  it("the real runner: bash script fails with its exit code + log; agent run reads its prompt file on stdin", async () => {
    const p = tmp();
    const home = p.dir;
    writeFileSync(path.join(home, "prompt.md"), "say hi");
    writeJobs(p, [
      { ...brief, id: "s1", name: "script", kind: "exec", exec: "echo partial; exit 3" },
      { ...brief, id: "g1", name: "agent", kind: "agent", promptFile: "~/prompt.md" },
    ]);
    const { o, injected } = opts(p, new Date("2026-07-22T08:00:30Z"), {
      home,
      runBackground: undefined,
      // stands in for `claude -p`: proves the preamble + file arrive on stdin, answers with its last line
      agentCommand: () => "grep -q 'scheduled background job' && grep -c . >/dev/null; echo; echo 'agent saw the prompt'",
    });
    await runSchedulerTick(o);
    for (let i = 0; i < 50 && injected.length < 2; i++) {
      await new Promise((r) => setTimeout(r, 50));
      await runSchedulerTick(o);
    }
    expect(injected.some((t) => t.startsWith('[podway job] Script "script" failed: exit 3: partial.'))).toBe(true);
    expect(injected.some((t) => t.startsWith('[podway job] "agent": agent saw the prompt'))).toBe(true);
    const log = injected.find((t) => t.includes("script"))!.match(/Log: (\S+)/)![1];
    expect(readFileSync(log, "utf8")).toContain("partial");
  });

  it("records how late a run started", async () => {
    const p = tmp();
    writeJobs(p, [{ ...brief, kind: "exec", exec: "true" }]);
    const { o } = opts(p, new Date("2026-07-22T08:47:30Z"), { runBackground: async () => ({ ok: true, summary: "" }) });
    // seed: the 08:00 slot passed before the job existed → mark state as seen yesterday so it is due
    writeFileSync(p.statePath, JSON.stringify({ jobs: { brief: { ranDates: {} } } }));
    await runSchedulerTick(o);
    const started = JSON.parse(readFileSync(p.runsLogPath, "utf8").split("\n")[0]);
    expect(started.lateMin).toBe(47);
  });

  it("re-fires an interval job after the interval elapses", async () => {
    const p = tmp();
    writeJobs(p, [watch]);
    let now = new Date("2026-07-22T08:00:00Z");
    const { o, injected } = opts(p, now, { now: () => now });
    expect((await runSchedulerTick(o)).fired).toBe(true); // first run
    now = new Date("2026-07-22T08:20:00Z");
    expect(await runSchedulerTick(o)).toEqual({ fired: false, reason: "none-due" }); // too soon
    now = new Date("2026-07-22T08:31:00Z");
    expect((await runSchedulerTick(o)).fired).toBe(true); // interval elapsed
    expect(injected).toHaveLength(2);
  });

  it("defers when the agent is busy or a dialog is open", async () => {
    const p = tmp();
    writeJobs(p, [brief]);
    const { o } = opts(p, new Date("2026-07-22T08:00:30Z"), { status: () => ({ status: "busy" }) });
    expect(await runSchedulerTick(o)).toEqual({ fired: false, reason: "deferred" });
  });

  // podway GTM, 2026-10-13: a turn that waits on background agents stays "busy" all day, and every job
  // starved for 19 h. After 30 min busy-only, the job is typed in (Claude queues it); one per 30 min.
  it("types a job in after 30 min of busy-only deferral, then waits again for the next one", async () => {
    const p = tmp();
    writeJobs(p, [brief, { ...brief, id: "b2" }]);
    let now = new Date("2026-07-22T08:00:30Z");
    const { o, injected } = opts(p, now, { now: () => now, status: () => ({ status: "busy" }) });
    expect(await runSchedulerTick(o)).toEqual({ fired: false, reason: "deferred" });
    now = new Date("2026-07-22T08:29:00Z");
    expect(await runSchedulerTick(o)).toEqual({ fired: false, reason: "deferred" });
    now = new Date("2026-07-22T08:31:00Z");
    expect((await runSchedulerTick(o)).fired).toBe(true);
    expect(injected).toHaveLength(1);
    now = new Date("2026-07-22T08:32:00Z");
    expect(await runSchedulerTick(o)).toEqual({ fired: false, reason: "deferred" }); // clock restarts
    // A question box is never typed into, however long it has waited.
    const q = tmp();
    writeJobs(q, [brief]);
    let t = new Date("2026-07-22T08:00:30Z");
    const w = opts(q, t, { now: () => t, status: () => ({ status: "waiting", waitingFor: "input needed" }) });
    await runSchedulerTick(w.o);
    t = new Date("2026-07-22T10:00:00Z");
    expect(await runSchedulerTick(w.o)).toEqual({ fired: false, reason: "deferred" });
    expect(w.injected).toHaveLength(0);
  });

  // afisha crawler, 2026-10-06: an open AskUserQuestion reports status "waiting" / waitingFor "input
  // needed". Typing a run into it was lost AND its newlines picked the "(Recommended)" options — the
  // scheduler answered the owner's questions (merges, live-data writes) on their behalf.
  it("defers while the agent waits on the owner (question box, any waitingFor) — never types into it", async () => {
    for (const st of [
      { status: "waiting", waitingFor: "input needed" },
      { status: "idle", waitingFor: "sandbox request" },
      { status: "waiting" },
    ]) {
      const p = tmp();
      writeJobs(p, [brief]);
      const { o, injected } = opts(p, new Date("2026-07-22T08:00:30Z"), { status: () => st });
      expect(await runSchedulerTick(o)).toEqual({ fired: false, reason: "deferred" });
      expect(injected).toHaveLength(0);
    }
  });

  // Fleet health alerts read this on /healthz: a job held back (here: a question box open) has an age.
  it("jobsOverdueMs: the age of a held-back job; cleared once a job fires", async () => {
    const p = tmp();
    writeJobs(p, [brief]);
    let now = new Date("2026-07-22T08:00:30Z");
    let st: { status: string; waitingFor?: string } = { status: "waiting", waitingFor: "input needed" };
    const { o } = opts(p, now, { now: () => now, status: () => st });
    expect(jobsOverdueMs(p.statePath, now.getTime())).toBeNull();
    await runSchedulerTick(o);
    now = new Date("2026-07-22T10:30:30Z");
    await runSchedulerTick(o);
    expect(jobsOverdueMs(p.statePath, now.getTime())).toBe(150 * 60_000);
    st = { status: "idle" };
    expect((await runSchedulerTick(o)).fired).toBe(true);
    expect(jobsOverdueMs(p.statePath, now.getTime())).toBeNull();
  });

  // podway ops, 2026-12-02: the 07:30 morning brief sat 3 h behind an AskUserQuestion with nothing that
  // named it. The hold carries ONE owner line — which job, and what holds it — cleared once the job fires.
  it("jobHeld: names the held job and why; follows the reason; cleared once it fires", async () => {
    const p = tmp();
    writeJobs(p, [{ ...brief, title: "Morning brief" }, { ...brief, id: "b2" }]);
    let now = new Date("2026-07-22T08:00:30Z");
    let st: { status: string; waitingFor?: string } = { status: "waiting", waitingFor: "input needed" };
    const { o } = opts(p, now, { now: () => now, status: () => st });
    expect(jobHeld(p.statePath, now.getTime())).toBeNull();
    await runSchedulerTick(o);
    now = new Date("2026-07-22T09:30:30Z");
    expect(jobHeld(p.statePath, now.getTime())).toEqual({
      ms: 90 * 60_000,
      why: "Morning brief (and 1 more) is waiting: Claude has an open question",
    });
    st = { status: "idle", waitingFor: "dialog open" };
    await runSchedulerTick(o);
    expect(jobHeld(p.statePath, now.getTime())).toEqual({ ms: 90 * 60_000, why: "Morning brief (and 1 more) is waiting: Claude is waiting on you (dialog open)" });
    st = { status: "idle" };
    expect((await runSchedulerTick(o)).fired).toBe(true);
    expect(jobHeld(p.statePath, now.getTime())).toBeNull();
  });

  // 2026-11-30: app pods with no agent signed in (claude sat at /login, "dialog open") flagged their Monday
  // "Weekly app report" chat job as overdue. Parked = waiting for an agent: no overdue age, fires once one signs in.
  it("a chat job parks while no agent is signed in: not overdue, fires once an agent signs in", async () => {
    const p = tmp();
    writeJobs(p, [brief]);
    let now = new Date("2026-07-22T08:00:30Z");
    let signedIn = false;
    let st: { status: string; waitingFor?: string } = { status: "waiting", waitingFor: "dialog open" };
    const { o, injected } = opts(p, now, { now: () => now, status: () => st, agentSignedIn: () => signedIn });
    expect(await runSchedulerTick(o)).toEqual({ fired: false, reason: "parked" });
    now = new Date("2026-07-22T12:00:30Z");
    await runSchedulerTick(o);
    expect(jobsOverdueMs(p.statePath, now.getTime())).toBeNull();
    expect(injected).toHaveLength(0);
    signedIn = true;
    st = { status: "idle" };
    expect((await runSchedulerTick(o)).fired).toBe(true);
    expect(injected).toHaveLength(1);
  });

  it("a stale overdue mark from before the agent signed out is cleared when the job parks", async () => {
    const p = tmp();
    writeJobs(p, [brief]);
    writeFileSync(p.statePath, JSON.stringify({ jobs: { [brief.id]: { ranDates: {} } }, deferredSince: "2026-07-22T08:00:30Z" }));
    const now = new Date("2026-07-22T12:00:30Z");
    const { o } = opts(p, now, { agentSignedIn: () => false, status: () => ({ status: "waiting", waitingFor: "dialog open" }) });
    await runSchedulerTick(o);
    expect(jobsOverdueMs(p.statePath, now.getTime())).toBeNull();
  });

  it("no agent connected: agent jobs park, notices and stall alerts are held, nothing is typed", async () => {
    const p = tmp();
    const script: OpsJob = { ...brief, id: "script", kind: "exec", exec: "false" };
    writeJobs(p, [script, { ...brief, id: "report", kind: "agent", promptFile: "~/ops/report.md" }]);
    appendFileSync(p.runsLogPath, JSON.stringify({ runId: "stuck", jobId: "brief", event: "started", at: "2026-07-22T07:00:00Z" }) + "\n");
    const ran: string[] = [];
    let connected = false;
    const { o, injected } = opts(p, new Date("2026-07-22T08:00:30Z"), {
      status: () => ({}), // no Claude, so no session file
      agentConnected: () => connected,
      runBackground: async (job) => {
        ran.push(job.id);
        return { ok: false, summary: "exit 1" };
      },
    });
    for (let i = 0; i < 3; i++) {
      await runSchedulerTick(o);
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(ran).toEqual(["script"]); // a script needs no agent
    expect(injected).toEqual([]);
    connected = true;
    await runSchedulerTick(o);
    expect(ran).toEqual(["script", "report"]);
    expect(injected[0]).toContain("Morning brief"); // the held failure notice
  });

  it("dead-man: alerts once for a run that started but never reported back", async () => {
    const p = tmp();
    writeJobs(p, [{ ...brief, enabled: false }]); // no job due
    // A run started 40 min ago, no terminal event.
    appendFileSync(
      p.runsLogPath,
      JSON.stringify({ runId: "stuck", jobId: "brief", event: "started", at: "2026-07-22T08:00:00Z" }) + "\n",
    );
    const { o, injected } = opts(p, new Date("2026-07-22T08:40:00Z"));
    const r = await runSchedulerTick(o);
    expect(r).toEqual({ fired: true, kind: "stall", runId: "stuck" });
    expect(injected[0]).toContain("Dead-man");
    // Fires once — a second tick doesn't re-alert.
    expect(await runSchedulerTick(o)).toEqual({ fired: false, reason: "none-due" });
    expect(injected).toHaveLength(1);
  });

  it("dead-man does NOT fire while within the grace window or after a terminal event", async () => {
    const p = tmp();
    writeJobs(p, [{ ...brief, enabled: false }]);
    appendFileSync(
      p.runsLogPath,
      JSON.stringify({ runId: "ok", jobId: "brief", event: "started", at: "2026-07-22T08:00:00Z" }) + "\n" +
        JSON.stringify({ runId: "ok", jobId: "brief", event: "succeeded", at: "2026-07-22T08:05:00Z" }) + "\n",
    );
    const { o } = opts(p, new Date("2026-07-22T09:00:00Z"));
    expect(await runSchedulerTick(o)).toEqual({ fired: false, reason: "none-due" });
  });

  it("does NOT dead-man a run interrupted by a pod RESTART (started before this boot)", async () => {
    const p = tmp();
    writeJobs(p, [{ ...brief, enabled: false }]); // no job due
    // A run started 40 min ago and never reported back — but the pod BOOTED after it
    // started (a restart killed the agent before it could report). This is not a stall.
    appendFileSync(
      p.runsLogPath,
      JSON.stringify({ runId: "interrupted", jobId: "brief", event: "started", at: "2026-07-22T08:00:00Z" }) + "\n",
    );
    const { o, injected } = opts(p, new Date("2026-07-22T08:40:00Z"), {
      bootTimeMs: Date.parse("2026-07-22T08:20:00Z"), // boot AFTER the run started
    });
    // No dead-man injected — closed out silently.
    expect(await runSchedulerTick(o)).toEqual({ fired: false, reason: "none-due" });
    expect(injected).toHaveLength(0);
    // And it's marked handled so a later tick never revisits it.
    const state = JSON.parse(readFileSync(p.statePath, "utf8")) as { stallAlerted?: string[] };
    expect(state.stallAlerted).toContain("interrupted");
    expect(await runSchedulerTick(o)).toEqual({ fired: false, reason: "none-due" });
    expect(injected).toHaveLength(0);
  });

  it("STILL dead-mans a run that genuinely hung THIS boot (started after boot)", async () => {
    const p = tmp();
    writeJobs(p, [{ ...brief, enabled: false }]);
    appendFileSync(
      p.runsLogPath,
      JSON.stringify({ runId: "hung", jobId: "brief", event: "started", at: "2026-07-22T08:00:00Z" }) + "\n",
    );
    const { o, injected } = opts(p, new Date("2026-07-22T08:40:00Z"), {
      bootTimeMs: Date.parse("2026-07-22T07:00:00Z"), // boot BEFORE the run started
    });
    expect(await runSchedulerTick(o)).toEqual({ fired: true, kind: "stall", runId: "hung" });
    expect(injected[0]).toContain("Dead-man");
  });

  // One-time re-audit (owner, 2026-10-14): pods whose jobs predate job kinds get ONE nudge, when idle.
  it("nudges a pod with old chat jobs to re-audit them exactly once, only when idle", async () => {
    const p = tmp();
    rmSync(path.join(p.dir, "jobs-reaudit-v1"));
    writeJobs(p, [{ ...brief, schedule: { times: ["23:00"], timezone: "UTC" } }]); // a chat job, not due
    let st = { status: "busy" };
    const { o, injected } = opts(p, new Date("2026-07-22T08:00:30Z"), { status: () => st });
    await runSchedulerTick(o);
    expect(injected).toHaveLength(0); // busy: waits
    st = { status: "idle" };
    await runSchedulerTick(o);
    await runSchedulerTick(o);
    expect(injected.filter((t) => t === REAUDIT_NOTICE)).toHaveLength(1);
    expect(REAUDIT_NOTICE).not.toContain("\n"); // typed as ONE line
    expect(existsSync(path.join(p.dir, "jobs-reaudit-v1"))).toBe(true);
  });

  it("does not nudge a pod whose jobs are all script/agent jobs (or that has none)", async () => {
    const p = tmp();
    rmSync(path.join(p.dir, "jobs-reaudit-v1"));
    writeJobs(p, [{ ...brief, kind: "exec", exec: "true", schedule: { times: ["23:00"], timezone: "UTC" } }]);
    const { o, injected } = opts(p, new Date("2026-07-22T08:00:30Z"));
    await runSchedulerTick(o);
    expect(injected).toHaveLength(0);
    expect(existsSync(path.join(p.dir, "jobs-reaudit-v1"))).toBe(true);
  });
});

describe("update hold (afisha crawler, 2026-10-28)", () => {
  it("a running background job holds updates until it finishes", async () => {
    const p = tmp();
    writeJobs(p, [{ ...watch, id: "crawl", name: "nightly crawl", kind: "exec", exec: "crawl.sh" }]);
    let finish!: (r: { ok: boolean; summary: string }) => void;
    const { o } = opts(p, new Date("2026-07-22T23:00:30Z"), {
      runBackground: () => new Promise((res) => (finish = res)),
    });
    expect(runningJobHolds(p.statePath)).toEqual([]);
    await runSchedulerTick(o);
    expect(runningJobHolds(p.statePath)).toEqual([
      { reason: "nightly crawl", since: "2026-07-22T23:00:30.000Z", until: "2026-07-22T23:10:30.000Z" },
    ]);
    finish({ ok: true, summary: "" });
    await new Promise((r) => setImmediate(r));
    expect(runningJobHolds(p.statePath)).toEqual([]);
  });
});

describe("readable job titles (owner, 2026-11-12)", () => {
  const job = (o: Partial<OpsJob>): OpsJob => ({ ...brief, ...o });
  it("uses the owner's title, else the name, else the first words of a machine name's --do text", () => {
    expect(jobTitle(job({ title: "Daily agreement report" }))).toBe("Daily agreement report");
    expect(jobTitle(job({ name: "agreements-daily" }))).toBe("Agreements daily");
    expect(jobTitle(job({ name: "reply-0c8d15", instructions: "reply to the new sign-up email from Tando today please" }))).toBe(
      "Reply to the new sign-up email",
    );
    expect(jobTitle(job({ name: "reply-0c8d15" }))).toBe("Reply 0c8d15");
  });
  it("types one shell-safe line of at most 70 characters", () => {
    expect(jobLine(job({ title: 'Say "hi" `now` $HOME' }))).toBe("⏰ Say hi now HOME — podway job start");
    const long = jobLine(job({ title: "A very long title that keeps going and going well past the limit of the line" }));
    expect(long.length).toBeLessThanOrEqual(70);
    expect(long).toMatch(/…\s—|… — podway job start$/);
  });
});

describe("bounded run log (crypto sail club, 2026-11-17: 21.5 MB / 90k lines)", () => {
  const ev = (runId: string, jobId: string, event: string, at: string, extra: object = {}) =>
    JSON.stringify({ runId, jobId, event, at, ...extra }) + "\n";
  const bigLog = (runs: number) => {
    let s = "";
    for (let i = 0; i < runs; i++) {
      const job = ["watch", "scan"][i % 2];
      const at = new Date(Date.UTC(2026, 10, 1) + i * 30_000).toISOString();
      s += ev(`${job}-${i}`, job, "started", at, { kind: "exec", lateMin: 0 }) + ev(`${job}-${i}`, job, "succeeded", at, { kind: "exec", summary: "x".repeat(120) });
    }
    return s;
  };

  it("compaction keeps each job's last runs (all their events), its latest run always, and drops the rest", () => {
    const p = tmp();
    writeFileSync(
      p.runsLogPath,
      bigLog(100) +
        ev("weekly-1", "weekly", "started", "2026-11-02T10:00:00Z", { kind: "agent" }) +
        ev("weekly-1", "weekly", "failed", "2026-11-02T10:05:00Z", { kind: "agent" }) +
        ev("chat-1", "chat", "started", "2026-11-03T10:00:00Z", { kind: "chat" }) +
        ev("gone-0", "", "succeeded", "2026-11-03T10:00:00Z") + // a close whose run is long gone
        "not json\n",
    );
    expect(compactRunLog(p.runsLogPath)).toBe(true);
    const lines = readFileSync(p.runsLogPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const runs = reduceRuns(lines);
    const ofJob = (j: string) => [...runs.values()].filter((r) => r.jobId === j);
    expect(ofJob("watch")).toHaveLength(RUNS_PER_JOB);
    expect(ofJob("scan")).toHaveLength(RUNS_PER_JOB);
    expect(runs.get("watch-98")).toMatchObject({ terminal: true }); // the newest watch run, still closed
    expect(runs.has("watch-0")).toBe(false);
    expect(runs.get("weekly-1")).toMatchObject({ terminal: true }); // a job's only run survives
    expect(runs.get("chat-1")?.startedAt).toBeDefined(); // an open chat run stays, still open
    expect(runs.get("chat-1")?.terminal).toBeUndefined();
    expect(runs.has("gone-0")).toBe(false);
    expect(lines).toHaveLength(RUNS_PER_JOB * 4 + 3);
  });

  it("the first tick compacts a 100k-line log fast and keeps a half-written last line", async () => {
    const p = tmp();
    writeFileSync(p.runsLogPath, bigLog(50_000) + '{"runId":"half');
    writeJobs(p, []);
    const t = Date.now();
    await runSchedulerTick(opts(p, new Date("2026-11-17T08:00:00Z")).o);
    expect(Date.now() - t).toBeLessThan(2_000);
    const body = readFileSync(p.runsLogPath, "utf8");
    expect(body.length).toBeLessThan(100_000);
    expect(body.endsWith('\n{"runId":"half')).toBe(true);
    expect(reduceRuns(body.trim().split("\n").slice(0, -1).map((l) => JSON.parse(l))).get("scan-49999")).toMatchObject({ terminal: true });
  });

  it("a small log is left alone", async () => {
    const p = tmp();
    const small = bigLog(100);
    writeFileSync(p.runsLogPath, small);
    writeJobs(p, []);
    await runSchedulerTick(opts(p, new Date("2026-11-17T08:00:00Z")).o);
    expect(readFileSync(p.runsLogPath, "utf8")).toBe(small);
  });
});
