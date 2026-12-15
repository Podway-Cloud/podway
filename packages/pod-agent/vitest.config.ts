import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // node-pty spawns a PTY and does not work inside worker threads — use forks.
    pool: "forks",
    // One fork PER FILE, run sequentially. `singleFork: true` put all 23 files in ONE
    // process, so a single NATIVE crash (node-pty, or a child that takes the process
    // down) killed the whole run: CI reported "Worker exited unexpectedly / 7 passed (8)"
    // with the remaining 15 files never executed and NOTHING naming the culprit — a red
    // required gate nobody could diagnose. Per-file forks contain the blast radius and
    // attribute the failure; `fileParallelism: false` keeps files SEQUENTIAL, which is the
    // property the PTY tests actually needed (not a shared process).
    poolOptions: { forks: { singleFork: false } },
    fileParallelism: false,
    // A private, always-alive tmux server for the run (see the file for the race it removes).
    globalSetup: ["./test/tmux-global-setup.ts"],
    // CI runners sit at a low CPU weight beside live pod VMs and can stall for seconds; the real-PTY
    // tests wait on conditions, so a longer ceiling there costs nothing when they pass.
    testTimeout: process.env.CI ? 60_000 : 15_000,
    hookTimeout: process.env.CI ? 60_000 : 15_000,
  },
});
