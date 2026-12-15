import { describe, it, expect } from "vitest";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { computeIssues, type HealthInput } from "../src/health-checks.js";
import { postSwitchStep, startedOnNewRelease, CHECK_AFTER_MS, RECHECK_AFTER_MS } from "../src/post-switch.js";
import { tailLines, restartForSecrets } from "../src/startup-supervisor.js";

// Findings doctor had and /healthz (so the cockpit + alerts) did not — doctor-gaps audit, 2026-11-05.
const base: HealthInput = {
  sessionAlive: true,
  agents: [{ id: "claude-code", window: 0, authed: true, authState: { state: "signed-in" } }],
  repairGaveUp: [],
  disk: { usedMb: 1_000, totalMb: 20_000 },
  app: { port: 3000, listening: true },
};
const ids = (i: HealthInput) => computeIssues(i).map((x) => x.id);

describe("healthz carries doctor's findings", () => {
  it("an agent whose credentials file is GONE needs sign-in — Claude and Codex, with the cockpit link", () => {
    const out = computeIssues({
      ...base,
      onboarded: true,
      cockpitUrl: "https://podway.io/dashboard/pods/icy-hare-19dc",
      agents: [
        { id: "claude-code", window: 1, authed: false, authState: { state: "needs-login", reason: "never" } },
        { id: "codex", window: 0, authed: false, authState: { state: "needs-login", reason: "never" } },
      ],
    });
    const c = out.find((i) => i.id === "agent-needs-signin:claude-code");
    expect(c?.detail).toContain("https://podway.io/dashboard/pods/icy-hare-19dc");
    expect(out.some((i) => i.id === "agent-needs-signin:codex")).toBe(true);
  });

  it("a never-signed-in agent during onboarding is not a problem", () => {
    expect(ids({ ...base, agents: [{ id: "codex", window: 0, authed: false, authState: { state: "needs-login", reason: "never" } }] })).toEqual([]);
  });

  it("an expired login keeps its own finding, not a second sign-in one", () => {
    const out = ids({ ...base, onboarded: true, agents: [{ id: "claude-code", window: 0, authed: false, loginExpired: true, authState: { state: "needs-login", reason: "expired" } }] });
    expect(out).toEqual(["agent-login-expired:claude-code"]);
  });

  it("an agent exited to a bare shell is agent-dead (doctor's id), the window being present", () => {
    expect(ids({ ...base, agents: [{ id: "codex", window: 0, authed: true, exited: true }] })).toEqual(["agent-dead:codex"]);
  });

  it("a crash-looping startup process shows its exit code and last log lines", () => {
    const out = computeIssues({
      ...base,
      repairGaveUp: ["startup:afisha-ops"],
      startupEvidence: { "startup:afisha-ops": { exitCode: 1, tail: ["Error: Cannot find module 'x'"] } },
    });
    expect(out[0]?.evidence).toBe("exit code: 1\nError: Cannot find module 'x'");
  });

  it("a nearly full root disk is reported (doctor only checked /home/dev)", () => {
    expect(ids({ ...base, rootDisk: { usedMb: 9_400, totalMb: 9_753 } })).toEqual(["root-disk-low"]);
    expect(computeIssues({ ...base, rootDisk: { usedMb: 9_400, totalMb: 9_753 } })[0]?.severity).toBe("critical");
    expect(ids({ ...base, rootDisk: { usedMb: 6_839, totalMb: 9_753 } })).toEqual([]);
  });

  it("an agent that did not come back after an update is reported", () => {
    expect(ids({ ...base, postUpdateDown: ["claude-code"] })).toEqual(["post-update-down:claude-code"]);
  });
});

describe("after-update check", () => {
  const t0 = 1_000_000;
  it("waits 5 min, restores what is down ONCE, then reports what is still down", () => {
    let s = postSwitchStep({ stage: "waiting", since: t0 }, t0 + 60_000, ["claude-code"]);
    expect(s.restore).toEqual([]);
    s = postSwitchStep(s.next, t0 + CHECK_AFTER_MS, ["claude-code"]);
    expect(s.restore).toEqual(["claude-code"]);
    const r = s.next;
    s = postSwitchStep(r, t0 + CHECK_AFTER_MS + RECHECK_AFTER_MS, ["claude-code"]);
    expect(s.next).toEqual({ stage: "done", down: ["claude-code"] });
    expect(s.restore).toEqual([]);
    // Back later → the finding clears, and nothing is restored again.
    expect(postSwitchStep(s.next, t0 + 3_600_000, []).next).toEqual({ stage: "done", down: [] });
  });
  it("all fine at 5 min → done, nothing restored", () => {
    expect(postSwitchStep({ stage: "waiting", since: t0 }, t0 + CHECK_AFTER_MS, [])).toEqual({ next: { stage: "done", down: [] }, restore: [] });
  });
  it("only a NEW release counts as a switch; the marker is recorded", () => {
    const m = join(mkdtempSync(join(tmpdir(), "rel-")), "last-release");
    expect(startedOnNewRelease("7796b22198761c70", m)).toBe(false); // first run: nothing to compare
    expect(startedOnNewRelease("7796b22198761c70", m)).toBe(false); // same release: a plain restart
    expect(startedOnNewRelease("aaaabbbbccccdddd", m)).toBe(true);
    expect(readFileSync(m, "utf8").trim()).toBe("aaaabbbbccccdddd");
  });
});

describe("tailLines", () => {
  it("keeps the last 10 non-empty lines", () => {
    const text = Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n") + "\n\n";
    expect(tailLines(text)).toEqual(Array.from({ length: 10 }, (_, i) => `line ${i + 20}`));
  });
});

describe("restart the dev server when a secret changes", () => {
  const run = { keysFileExists: true, devRunning: true };
  it("a changed secret restarts it — a key added after boot is not in the running app", () => {
    expect(restartForSecrets("aaa", "bbb", run)).toBe(true);
  });
  it("the first secret ever added (no keys file yet) restarts it", () => {
    expect(restartForSecrets(null, "bbb", { ...run, keysFileExists: false })).toBe(true);
  });
  it("not on the first look, an unchanged file, a wiped file, or the boot push the app waited for", () => {
    expect(restartForSecrets(undefined, "bbb", run)).toBe(false);
    expect(restartForSecrets("aaa", "aaa", run)).toBe(false);
    expect(restartForSecrets("aaa", null, run)).toBe(false);
    expect(restartForSecrets(null, "bbb", run)).toBe(false);
  });
  it("not when no dev server runs", () => {
    expect(restartForSecrets("aaa", "bbb", { ...run, devRunning: false })).toBe(false);
  });
});
