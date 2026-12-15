import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PODWAY = new URL("../pod-base/podway", import.meta.url).pathname;
const ID = "01a1be18-20f7-70e1-9b04-3f0b6ae4af57";

/** HOME with one Codex session file and a fake `codex` that records its args and answers like codex 0.167. */
function setup(answer: string) {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), "codex-queue-"));
  const day = path.join(h, ".codex", "sessions", "2026", "11", "12");
  fs.mkdirSync(day, { recursive: true });
  fs.writeFileSync(path.join(day, `rollout-2026-11-12T08-00-00-${ID}.jsonl`), "{}\n");
  const bin = path.join(h, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "codex"), `#!/bin/bash\nprintf '%s\\n' "$@" > '${h}/args'\necho '${answer}'\n`, { mode: 0o755 });
  return { h, bin };
}

function queue(h: string, bin: string, text: string) {
  return spawnSync("bash", [PODWAY, "__codex-queue"], {
    input: text,
    encoding: "utf8",
    env: { ...process.env, HOME: h, PATH: `${bin}:${process.env.PATH}` },
  }).stdout.trim();
}

describe("podway __codex-queue: a wake line into the terminal Codex session, no typing", () => {
  it("queues the text for the newest session and reports QUEUED:1", () => {
    const { h, bin } = setup(`Queued message abc for thread ${ID}`);
    expect(queue(h, bin, "[podway] 1 new message: podway msg inbox")).toBe("QUEUED:1");
    expect(fs.readFileSync(path.join(h, "args"), "utf8").split("\n")).toEqual(
      expect.arrayContaining(["queue", "--thread", ID, "--message", "[podway] 1 new message: podway msg inbox"]),
    );
  });

  it("reports QUEUED:0 when codex refuses or there is no session (the caller types the line instead)", () => {
    const { h, bin } = setup("error: no such thread");
    expect(queue(h, bin, "x")).toBe("QUEUED:0");
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), "codex-queue-"));
    expect(queue(empty, bin, "x")).toBe("QUEUED:0");
  });
});
