import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const WATCH = new URL("../pod-base/hooks/inbox-watch.py", import.meta.url).pathname;

/** A throwaway HOME with the pod's message files; the asyncRewake watch runs against it. */
function home(inbox: string[], woken: string[] = []) {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), "inbox-watch-"));
  const p = path.join(h, ".podway");
  fs.mkdirSync(path.join(p, "chat"), { recursive: true });
  fs.writeFileSync(path.join(h, "spec.json"), JSON.stringify({ agents: ["claude-code"] }));
  const at = new Date().toISOString();
  fs.writeFileSync(path.join(p, "msg-inbox.jsonl"), inbox.map((id) => JSON.stringify({ id, at, body: "x" })).join("\n") + "\n");
  fs.writeFileSync(path.join(p, "msg-woken"), woken.join("\n") + "\n");
  return h;
}

function watch(h: string, maxSec = 4) {
  return spawnSync("python3", [WATCH], {
    input: "{}",
    encoding: "utf8",
    env: { ...process.env, HOME: h, PODWAY_SPEC: path.join(h, "spec.json"), PODWAY_INBOX_WATCH_MAX_SEC: String(maxSec) },
  });
}

describe("inbox watch (asyncRewake): wakes an idle Claude once per new message", () => {
  it("exits 2 with one short line for a new message, records it, and stays quiet for the same id", () => {
    const h = home(["m1"]);
    const first = watch(h);
    expect(first.status).toBe(2);
    expect(first.stderr.trim()).toContain("1 new message from your pods: podway msg inbox");
    expect(first.stderr.trim().split("\n")).toHaveLength(1);
    expect(fs.readFileSync(path.join(h, ".podway", "msg-woken"), "utf8")).toContain("m1");
    const again = watch(h, 4);
    expect(again.status).toBe(0); // nothing new: ends quietly at its time limit
  }, 30_000);

  it("writes a heartbeat while it watches and removes it when it times out", () => {
    const h = home([], []);
    const beat = path.join(h, ".podway", "inbox-watch.beat");
    const child = spawnSync("bash", ["-c", `( sleep 1.5; test -f '${beat}' && echo BEAT ) & python3 '${WATCH}' </dev/null; wait`], {
      encoding: "utf8",
      env: { ...process.env, HOME: h, PODWAY_SPEC: path.join(h, "spec.json"), PODWAY_INBOX_WATCH_MAX_SEC: "4" },
    });
    expect(child.stdout).toContain("BEAT");
    expect(fs.existsSync(beat)).toBe(false);
  }, 30_000);

  it("does nothing under a headless `claude -p` run: exits 0 at once, never takes over the watch (test:2, 2026-11-12)", () => {
    const h = home(["m2"]);
    // A fake `claude` launcher in the parent chain, run with -p like a scheduled --prompt-file job.
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), "fakeclaude-"));
    fs.writeFileSync(path.join(bin, "claude"), `#!/bin/bash\npython3 '${WATCH}' </dev/null\n`, { mode: 0o755 });
    const t0 = Date.now();
    const r = spawnSync(path.join(bin, "claude"), ["-p", "say hi"], {
      encoding: "utf8",
      env: { ...process.env, HOME: h, PODWAY_SPEC: path.join(h, "spec.json"), PODWAY_INBOX_WATCH_MAX_SEC: "20" },
    });
    expect(r.status).toBe(0);
    expect(Date.now() - t0).toBeLessThan(5_000);
    expect(fs.readFileSync(path.join(h, ".podway", "msg-woken"), "utf8")).not.toContain("m2"); // not stolen
    expect(fs.existsSync(path.join(h, ".podway", "inbox-watch.pid"))).toBe(false);
  });
});

