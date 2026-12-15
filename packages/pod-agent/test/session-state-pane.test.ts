import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { sessionStateFromDisk } from "../src/signals.js";

// TheAgenticWork, 2026-12-01: a leftover sign-in window's Claude sat at /login ("dialog open") all night;
// the merged session state read the IDLE agent in window 0 as waiting on the owner, so its 08:30 chat job
// was deferred every tick and never fired.
describe("sessionStateFromDisk scoped to the agent pane", () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "sessions-pane-"));
    // Two live pids (ours + our parent) so both files are read.
    writeFileSync(path.join(dir, `${process.pid}.json`), JSON.stringify({ status: "idle", tmux: "main:@0.%0" }));
    writeFileSync(
      path.join(dir, `${process.ppid}.json`),
      JSON.stringify({ status: "waiting", waitingFor: "dialog open", tmux: "main:@1.%1" }),
    );
    process.env.PODWAY_SESSIONS_DIR = dir;
  });
  afterAll(() => {
    delete process.env.PODWAY_SESSIONS_DIR;
    rmSync(dir, { recursive: true, force: true });
  });

  it("ignores another window's dialog when reading the agent pane", () => {
    const s = sessionStateFromDisk(Date.now(), "main:@0.%0");
    expect(s.status).toBe("idle");
    expect(s.waitingFor).toBeUndefined();
  });

  it("still sees the agent pane's own dialog", () => {
    expect(sessionStateFromDisk(Date.now(), "main:@1.%1").waitingFor).toBe("dialog open");
  });

  it("merges every session without a pane (the pod-wide view)", () => {
    expect(sessionStateFromDisk(Date.now()).waitingFor).toBe("dialog open");
  });
});
