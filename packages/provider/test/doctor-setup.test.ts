import { describe, it, expect } from "vitest";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/** doctor on a first-boot setup that is running, dead, or failed: it must never call one done. Only this one
 * check is run: the whole `doctor --fix` would repair the machine the test runs on. */
const doctorSrc = readFileSync(path.resolve(__dirname, "../pod-base/podway-doctor"), "utf8");
const check = doctorSrc.match(/^check_stale_setup_lock\(\) \{[\s\S]*?^\}$/m)![0];

describe("podway doctor: first-boot setup", () => {
  function home() {
    const dir = mkdtempSync(path.join(os.tmpdir(), "doctor-setup-"));
    const f = (n: string) => path.join(dir, n);
    writeFileSync(f(".podway-setup-running"), "");
    const old = Date.now() / 1000 - 7200;
    utimesSync(f(".podway-setup-running"), old, old);
    /** The ids the check reports. */
    const doctor = (fix = 0) =>
      execFileSync("bash", ["-c", `add() { echo "$1"; }; HOME_DIR=${dir}; FIX=${fix}; ${check}; check_stale_setup_lock`], {
        encoding: "utf8",
        env: { ...process.env, PB_SETUP_LOCK: f("lock") },
      }).trim();
    return { f, doctor, done: () => rmSync(dir, { recursive: true, force: true }) };
  }

  it("a dead setup is marked failed by --fix (so the next start retries it), never done", () => {
    const h = home();
    try {
      expect(h.doctor()).toBe("setup-never-finished");
      h.doctor(1);
      expect(existsSync(h.f(".podway-setup-failed"))).toBe(true);
      expect(existsSync(h.f(".podway-setup-done"))).toBe(false);
      expect(h.doctor()).toBe("setup-failed");
      writeFileSync(h.f(".podway-setup-failed"), "app-answers\n");
      expect(h.doctor(1)).toBe("setup-failed");
      expect(existsSync(h.f(".podway-setup-done"))).toBe(false);
    } finally {
      h.done();
    }
  });

  it("a setup that still runs after 2 hours is left alone", async () => {
    const h = home();
    const holder = spawn("bash", ["-c", `exec 9>"${h.f("lock")}"; flock 9; echo held; read -r _`]);
    try {
      await new Promise((r) => holder.stdout.once("data", r));
      expect(h.doctor(1)).toBe("");
      expect(existsSync(h.f(".podway-setup-failed"))).toBe(false);
    } finally {
      holder.kill();
      h.done();
    }
  });
});
