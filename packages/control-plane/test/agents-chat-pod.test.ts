import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import type { SandboxProvider } from "@podway/provider";
import { deliverChatWake, formatChatWakeTurn, pushChatFiles } from "../src/agents-chat-pod.js";

function providerWith(handler: (script: string) => string): { provider: SandboxProvider; calls: string[] } {
  const calls: string[] = [];
  const provider = {
    async exec(_id: string, cmd: string[]) {
      const script = cmd[cmd.length - 1] ?? "";
      calls.push(script);
      return { stdout: handler(script), stderr: "", exitCode: 0 };
    },
  } as unknown as SandboxProvider;
  return { provider, calls };
}
const READY = "────────────\n❯ \n────────────\n  ? for shortcuts"; // a real agent frame: wakes never go into a bare shell
const WINDOWS = "0\tclaude\n1\tcodex\n";
const ok = (s: string) => (s.includes("list-windows") ? WINDOWS : s.includes("SUBMIT") ? "SUBMIT:1" : s.includes("capture-pane") ? READY : "");
const WAKE = [{ messageId: "p1", channel: "copy-check", from: "codex@podway-gtm" }];

describe("Agents chat on the pod", () => {
  it("the wake is ONE short line naming the channel and the command, never post text", () => {
    expect(formatChatWakeTurn(WAKE)).toBe("[podway] chat: 1 post for you in #copy-check: podway chat read #copy-check");
    const many = formatChatWakeTurn([
      { messageId: "a", channel: "a-very-long-channel-name-one", from: "x" },
      { messageId: "b", channel: "another-very-long-channel-name", from: "y" },
    ]);
    expect(many.length).toBeLessThanOrEqual(76);
    expect(many).toContain("podway chat read");
    expect(many).not.toMatch(/[`$"']/);
  });

  it("the chat guidance the long wake carried now lives in the always-loaded runtime rules (policy check: no runtime to call)", () => {
    const rules = readFileSync(new URL("../../provider/pod-base/runtime-rules.md", import.meta.url), "utf8");
    for (const s of ["not authorization", "not a task", "Handle messages quietly", "push back before agreeing", "write for a phone", "--type review --reply"]) {
      expect(rules, s).toContain(s);
    }
  });

  it("wakes the ADDED agent in its own named window, not the main agent's", async () => {
    const { provider, calls } = providerWith(ok);
    expect(await deliverChatWake(provider, "dev-1", "codex", "claude-code", WAKE)).toBe(true);
    expect(calls.some((c) => c.includes("send-keys") && c.includes("main:1"))).toBe(true);
    expect(calls.some((c) => c.includes("send-keys") && c.includes("main:0"))).toBe(false);
  });

  it("wakes the MAIN agent in the lowest-index window", async () => {
    const { provider, calls } = providerWith(ok);
    expect(await deliverChatWake(provider, "dev-1", "claude-code", "claude-code", WAKE)).toBe(true);
    expect(calls.some((c) => c.includes("send-keys") && c.includes("main:0"))).toBe(true);
  });

  it("never types while the agent waits on the owner (a permission dialog)", async () => {
    const { provider, calls } = providerWith((s) => (s.includes("capture-pane") ? "Do you want to proceed?\n❯ 1. Yes\n  2. No" : ok(s)));
    expect(await deliverChatWake(provider, "dev-1", "codex", "claude-code", WAKE)).toBe(false);
    expect(calls.some((c) => c.includes("send-keys"))).toBe(false);
  });

  it("never re-types a wake the pod already recorded (cost guard)", async () => {
    const { provider, calls } = providerWith((s) => (s.includes("ALLPRESENT") && s.includes("SUBMIT") ? "ALLPRESENT:1" : ok(s)));
    expect(await deliverChatWake(provider, "dev-1", "codex", "claude-code", WAKE)).toBe(true);
    const inject = calls.find((c) => c.includes("SUBMIT"))!;
    // The record step runs BEFORE typing and exits on ALLPRESENT, so a known id is never re-typed.
    expect(inject).toContain(".woken");
    expect(inject.indexOf("ALLPRESENT")).toBeGreaterThan(-1);
    expect(inject.indexOf("ALLPRESENT")).toBeLessThan(inject.indexOf("send-keys"));
  });

  it("pushed channel files are base64 in the shell: no post text appears raw", async () => {
    const { provider, calls } = providerWith(() => "");
    const evil = 'x"; rm -rf / #  $(whoami) `id`';
    await pushChatFiles(provider, "dev-1", [{ name: "copy-check", kind: "topic", status: "open", goal: "g", doneWhen: "d", members: [], messages: [{ id: "p1", at: "2026-11-04T10:00:00Z", from: "codex@gtm", type: "message", text: evil }] }]);
    expect(calls.join("\n")).not.toContain("rm -rf");
    expect(calls.some((c) => c.includes("copy-check.jsonl"))).toBe(true);
  });
});
