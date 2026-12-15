import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, mkdirSync, chmodSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Weekly app upkeep is an EXEC job (owner, 2026-11-30): it used to be step one of the "Weekly app report"
 * CHAT job, which fires only with a signed-in agent, so app pods without one never pruned or vacuumed.
 * Covers: deploy registers both jobs (idempotently), the chat job no longer runs upkeep, the bundle's
 * pb_ensure_app_upkeep migrates pods launched before the split, and upkeep runs unattended.
 */
const engine = path.resolve(__dirname, "../../../environments/_shared/app-admin/app-admin.sh");
const lib = path.resolve(__dirname, "../pod-base/refresh-common.sh");
const UPKEEP_CMD = "APP_ADMIN_DIR=~/work ~/work/bin/app-admin.sh upkeep";
const OLD_REPORT =
  "Weekly app report. Run: APP_ADMIN_DIR=~/work ~/work/bin/app-admin.sh upkeep, then ~/work/bin/app-admin.sh report. Then run check-upgrade.";

function appDir() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "app-upkeep-"));
  const bin = path.join(dir, "fakebin");
  mkdirSync(bin);
  // docker: log every call, succeed. podway: `schedule list` prints $FAKE_LIST; every call is logged one
  // arg per line between markers so the test can read the exact --exec / --do strings.
  writeFileSync(path.join(bin, "docker"), `#!/usr/bin/env bash\necho "docker $*" >> "$FAKE_LOG"\nexit 0\n`);
  writeFileSync(
    path.join(bin, "podway"),
    `#!/usr/bin/env bash\nif [ "$2" = list ]; then cat "$FAKE_LIST" 2>/dev/null; exit 0; fi\n{ echo CALL; printf '%s\\n' "$@"; } >> "$FAKE_PODWAY"\n`,
  );
  writeFileSync(path.join(bin, "curl"), "#!/bin/sh\necho 200\n");
  writeFileSync(path.join(bin, "sleep"), "#!/bin/sh\n");
  for (const f of ["docker", "podway", "curl", "sleep"]) chmodSync(path.join(bin, f), 0o755);
  writeFileSync(path.join(dir, "app.manifest"), "APP_PROJECT=t\nAPP_SERVICE=app\nAPP_IMAGE_VAR=T_IMAGE\nAPP_HEALTH_RETRIES=1\n");
  writeFileSync(path.join(dir, ".env"), "T_IMAGE=example/app:1.0\n");
  const f = (n: string) => path.join(dir, n);
  const run = (cmd: string) =>
    execFileSync("bash", [engine, cmd], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, APP_ADMIN_DIR: dir, HOME: dir,
        FAKE_LOG: f("docker.log"), FAKE_LIST: f("list.txt"), FAKE_PODWAY: f("podway.log") },
      encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    });
  const adds = () =>
    (existsSync(f("podway.log")) ? readFileSync(f("podway.log"), "utf8") : "")
      .split("CALL\n").filter(Boolean).map((c) => c.trimEnd().split("\n"));
  const flag = (call: string[], name: string) => call[call.indexOf(name) + 1];
  return { dir, f, run, adds, flag, done: () => rmSync(dir, { recursive: true, force: true }) };
}

describe("app-admin deploy schedules", () => {
  it("registers an App upkeep EXEC job and a report CHAT job that no longer runs upkeep", () => {
    const t = appDir();
    try {
      t.run("deploy");
      const calls = t.adds();
      const up = calls.find((c) => t.flag(c, "--name") === "App upkeep");
      const rep = calls.find((c) => t.flag(c, "--name") === "Weekly app report");
      expect(up && t.flag(up, "--exec")).toBe(UPKEEP_CMD);
      expect(up && t.flag(up, "--id")).toBe("app-upkeep");
      expect(up).not.toContain("--do");
      expect(rep && t.flag(rep, "--do")).toMatch(/app-admin\.sh report/);
      expect(rep && t.flag(rep, "--do")).not.toMatch(/upkeep/);
    } finally {
      t.done();
    }
  });

  it("re-running deploy does not register either job again", () => {
    const t = appDir();
    try {
      writeFileSync(t.f("list.txt"), "app-upkeep  App upkeep  mon 04:00\nweekly  Weekly app report  mon 09:00\n");
      t.run("deploy");
      expect(t.adds()).toEqual([]);
    } finally {
      t.done();
    }
  });

  it("an old pod with only the report job gains just the upkeep job", () => {
    const t = appDir();
    try {
      writeFileSync(t.f("list.txt"), "weekly  Weekly app report  mon 09:00\n");
      t.run("deploy");
      expect(t.adds().map((c) => t.flag(c, "--name"))).toEqual(["App upkeep"]);
    } finally {
      t.done();
    }
  });

  it("upkeep runs unattended: exit 0, no stdin, logs to admin-log.md", () => {
    const t = appDir();
    try {
      expect(t.run("upkeep")).toMatch(/UPKEEP done/);
      expect(readFileSync(t.f("admin-log.md"), "utf8")).toMatch(/upkeep · weekly/);
    } finally {
      t.done();
    }
  });
});

describe("pb_ensure_app_upkeep (bundle → pods launched before the split)", () => {
  function pod(app = true) {
    const dir = mkdtempSync(path.join(os.tmpdir(), "pb-upkeep-"));
    const work = path.join(dir, "work");
    mkdirSync(path.join(work, "bin"), { recursive: true });
    if (app) {
      writeFileSync(path.join(work, "app.manifest"), "APP_PROJECT=t\n");
      writeFileSync(path.join(work, "bin", "app-admin.sh"), "#!/bin/sh\n");
    }
    const jobs = path.join(dir, ".podway", "ops-jobs.json");
    const run = () =>
      execFileSync("bash", ["-c", `set -eu; . "${lib}"; pb_ensure_app_upkeep`], {
        env: { ...process.env, UPKEEP_WORK: work, UPKEEP_JOBS: jobs, UPKEEP_OWNER: os.userInfo().username },
        stdio: "pipe",
      });
    const seed = (j: object[]) => {
      mkdirSync(path.dirname(jobs), { recursive: true });
      writeFileSync(jobs, JSON.stringify({ jobs: j }, null, 2) + "\n");
    };
    const read = () => JSON.parse(readFileSync(jobs, "utf8")).jobs as Record<string, unknown>[];
    return { dir, work, jobs, run, seed, read, done: () => rmSync(dir, { recursive: true, force: true }) };
  }
  const report = { id: "weekly-app-report-1", name: "Weekly app report", kind: "chat", mode: "routine",
    schedule: { times: ["09:00"], days: [1] }, enabled: true, instructions: OLD_REPORT };

  it("adds one App upkeep exec job and strips upkeep from the old report; a re-run changes nothing", () => {
    const t = pod();
    try {
      t.seed([report]);
      t.run();
      const after = readFileSync(t.jobs, "utf8");
      const jobs = t.read();
      const up = jobs.filter((j) => j.id === "app-upkeep");
      expect(up).toHaveLength(1);
      expect(up[0]).toMatchObject({ name: "App upkeep", kind: "exec", exec: UPKEEP_CMD, enabled: true,
        schedule: { times: ["04:00"], days: [1] } });
      const rep = jobs.find((j) => j.name === "Weekly app report")!;
      expect(rep.instructions).not.toMatch(/upkeep/);
      expect(rep.instructions).toMatch(/^Weekly app report\. Run: APP_ADMIN_DIR=~\/work ~\/work\/bin\/app-admin\.sh report\./);
      t.run();
      expect(readFileSync(t.jobs, "utf8")).toBe(after);
    } finally {
      t.done();
    }
  });

  it("creates the jobs file on an app pod that has none", () => {
    const t = pod();
    try {
      t.run();
      expect(t.read().map((j) => j.id)).toEqual(["app-upkeep"]);
    } finally {
      t.done();
    }
  });

  it("leaves an owner-edited report job and an existing App upkeep job alone", () => {
    const t = pod();
    try {
      const mine = { ...report, instructions: "my own words, I run upkeep myself" };
      const up = { id: "custom", name: "App upkeep", kind: "exec", exec: "echo mine", schedule: { times: ["01:00"] }, enabled: false };
      t.seed([mine, up]);
      const before = readFileSync(t.jobs, "utf8");
      t.run();
      expect(readFileSync(t.jobs, "utf8")).toBe(before);
    } finally {
      t.done();
    }
  });

  it("does nothing on a non-app pod, or a pre-migration pod whose jobs still live in ~/work/.podway", () => {
    const t = pod(false);
    const m = pod();
    try {
      t.run();
      expect(existsSync(t.jobs)).toBe(false);
      mkdirSync(path.join(m.work, ".podway"));
      writeFileSync(path.join(m.work, ".podway", "ops-jobs.json"), '{"jobs":[]}');
      m.run();
      expect(existsSync(m.jobs)).toBe(false);
    } finally {
      t.done();
      m.done();
    }
  });
});
