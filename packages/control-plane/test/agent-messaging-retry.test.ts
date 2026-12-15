import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { SandboxProvider } from "@podway/provider";
import { deliverMessages, openInboxShell, formatReminderTurn } from "../src/agent-messaging.js";

/** GTM → podway dev, 2026-11-10: two messages reached the inbox file but never the agent. The inbox is written
 * BEFORE the wake, so a wake that failed read as "already announced" (ALLPRESENT) on the next poll. These run the
 * REAL generated script in bash, against a temp dir and a fake tmux. */
const inbound = [{ id: "m1", fromPod: "gtm", body: "hi", createdAt: "2026-11-10T07:05:58.000Z" }];

async function capturedScript(): Promise<string> {
  let script = "";
  const provider = {
    async exec(_id: string, cmd: string[]) {
      const s = cmd[cmd.length - 1] ?? "";
      if (s.includes("INBOX=")) script = s;
      const out = s.includes("list-windows") ? "0\n" : s.includes("INBOX=") ? "SUBMIT:0" : s.includes("capture-pane") ? "────────────\n❯ \n────────────\n  ? for shortcuts" : "";
      return { stdout: out, stderr: "", exitCode: 0 };
    },
  } as unknown as SandboxProvider;
  await deliverMessages(provider, "dev", inbound);
  return script;
}

/** A dir holding run.sh (paths rewritten into it) and a fake tmux. TYPE=0 drops typed text (a failed wake). */
async function rig(): Promise<{ dir: string; run: (type: boolean) => string }> {
  const dir = mkdtempSync(path.join(tmpdir(), "msg-retry-"));
  writeFileSync(path.join(dir, "run.sh"), (await capturedScript()).replaceAll("/home/dev/.podway", dir));
  writeFileSync(
    path.join(dir, "tmux"),
    `#!/bin/bash
P="${dir}/pane"; [ -f "$P" ] || printf '❯ ' > "$P"
case "$1" in
  capture-pane) cat "$P" ;;
  send-keys) if [ "$4" = -l ]; then [ "$TYPE" = 1 ] && printf %s "$6" >> "$P"; else printf '\\n  done\\n❯ ' > "$P"; fi ;;
esac
`,
    { mode: 0o755 },
  );
  const run = (type: boolean) =>
    execFileSync("bash", ["run.sh"], { cwd: dir, encoding: "utf8", env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, TYPE: type ? "1" : "0" } });
  return { dir, run };
}

describe("pod message wakes: a failed wake is retried, a verified one never re-typed", () => {
  it("a failed wake is NOT read as announced on the next poll", async () => {
    const { dir, run } = await rig();
    expect(run(false)).toContain("SUBMIT:0");
    expect(readFileSync(path.join(dir, "msg-inbox.jsonl"), "utf8")).toContain('"id":"m1"'); // body is in the inbox
    const second = run(true);
    expect(second).not.toContain("ALLPRESENT:1");
    expect(second).toContain("SUBMIT:1");
  }, 30_000);

  it("a verified wake is recorded and never typed again", async () => {
    const { dir, run } = await rig();
    expect(run(true)).toContain("SUBMIT:1");
    expect(readFileSync(path.join(dir, "msg-woken"), "utf8")).toContain("m1");
    expect(run(true)).toContain("ALLPRESENT:1");
  }, 30_000);

  it("gives up after 3 failed attempts (the hourly reminder takes over)", async () => {
    const { run } = await rig();
    for (let i = 0; i < 3; i++) expect(run(false)).toContain("SUBMIT:0");
    expect(run(false)).toContain("GAVEUP:1");
  }, 60_000);
});

describe("open-inbox reminder", () => {
  it("counts only open messages and reports the oldest age", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "msg-open-"));
    const old = new Date(Date.now() - 3 * 3600_000).toISOString();
    const fresh = new Date(Date.now() - 60_000).toISOString();
    writeFileSync(
      path.join(dir, "inbox"),
      [{ id: "a", body: 'x \\"id\\":\\"z\\"', at: old }, { id: "b", at: fresh }, { id: "c", at: old }].map((o) => JSON.stringify(o)).join("\n") + "\n",
    );
    writeFileSync(path.join(dir, "done"), "c\n");
    const [n, oldest] = execFileSync("bash", ["-c", openInboxShell(path.join(dir, "inbox"), path.join(dir, "done"))], { encoding: "utf8" })
      .trim()
      .split(" ")
      .map(Number);
    expect(n).toBe(2);
    expect(oldest).toBeGreaterThan(3 * 3600 - 60);
    writeFileSync(path.join(dir, "done"), "a\nb\nc\n");
    expect(execFileSync("bash", ["-c", openInboxShell(path.join(dir, "inbox"), path.join(dir, "done"))], { encoding: "utf8" }).trim().split(" ")[0]).toBe("0");
    expect(existsSync(path.join(dir, "inbox"))).toBe(true);
  });

  it("the reminder is one short line with the count, never bodies", () => {
    const t = formatReminderTurn(2, 3 * 3600);
    expect(t).toBe("[podway] 2 messages still open: podway msg inbox");
    expect(t).not.toMatch(/[`$]/);
  });
});
