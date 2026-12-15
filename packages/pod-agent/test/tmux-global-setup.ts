import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Give the test run its OWN tmux server, kept alive for the whole run.
 *
 * Root cause of the PTY flakes (2026-11-17: "timeout waiting for marker_persist; got: ''", and a resize
 * on a dead PTY in server.test): each test kills its session in afterEach, so the default tmux server
 * hits zero sessions and starts exiting. The next test's `tmux new` raced that shutdown and died with
 * "server exited unexpectedly" before printing anything (reproduced: 2 in 200 back-to-back cycles, more
 * under load). A keepalive session means the server never empties mid-run. A private socket also keeps
 * the run off the shared default server, which the e2e stack (same `builder` user on the CI box) and a
 * developer's own pod session use.
 */
export default function setup(): () => void {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pa-tmux-"));
  process.env.TMUX_TMPDIR = dir; // inherited by the test forks and every tmux they spawn
  delete process.env.TMUX; // never nest inside the developer's own tmux
  execFileSync("tmux", ["new-session", "-d", "-s", "keepalive"]);
  return () => {
    try {
      execFileSync("tmux", ["kill-server"]);
    } catch {
      /* already gone */
    }
    rmSync(dir, { recursive: true, force: true });
  };
}
