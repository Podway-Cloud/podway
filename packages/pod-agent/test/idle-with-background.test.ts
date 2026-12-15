import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { readShellPane, noteShellPane, sessionStateFromDisk, SHELL_HINT_MS } from "../src/signals.js";

// GTM pod, 2026-11-11: Claude idle with "1 shell still running" read as busy for days.
const IDLE_FOOTER = "✻ Sautéed for 21s · done 7:27 AM · 1 shell still running\n───\n❯ \n───\n  ⏵⏵ bypass permissions on · 1 shell · ⧉ index";
const BUSY_FOOTER = "✢ Elucidating… (39s · ↓ 2.7k tokens)\n───\n❯ \n───\n  ⏵⏵ bypass permissions on · 6 shells · esc to interrupt";

describe("idle with a background task (session status \"shell\")", () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "sessions-"));
    // Our own pid is alive, so sessionStateFromDisk reads this file.
    writeFileSync(path.join(dir, `${process.pid}.json`), JSON.stringify({ status: "shell", startedAt: 1 }));
    process.env.PODWAY_SESSIONS_DIR = dir;
  });
  afterAll(() => {
    delete process.env.PODWAY_SESSIONS_DIR;
    rmSync(dir, { recursive: true, force: true });
  });

  it("reads the pane: no 'esc to interrupt' = idle; the footer gives the task count", () => {
    expect(readShellPane(IDLE_FOOTER)).toEqual({ idle: true, bgTasks: 1 });
    expect(readShellPane(BUSY_FOOTER)).toEqual({ idle: false, bgTasks: 6 });
  });

  it("refines 'shell' to 'idle' with the task count while the pane reading is fresh", () => {
    const now = 1_000_000;
    noteShellPane(IDLE_FOOTER, now);
    expect(sessionStateFromDisk(now + 1_000)).toMatchObject({ status: "idle", rawStatus: "shell", bgTasks: 1 });
  });

  it("keeps 'shell' (working) when the pane shows a running turn, or the reading is stale", () => {
    const now = 2_000_000;
    noteShellPane(BUSY_FOOTER, now);
    expect(sessionStateFromDisk(now + 1_000).status).toBe("shell");
    noteShellPane(IDLE_FOOTER, now);
    expect(sessionStateFromDisk(now + SHELL_HINT_MS + 1).status).toBe("shell");
  });
});
