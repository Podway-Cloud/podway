import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const HOOK = new URL("../pod-base/hooks/relentless-stop.py", import.meta.url).pathname;
const now = () => new Date().toISOString();

/** A throwaway HOME with the pod's message/chat files; the Stop hook runs against it. */
function home(o: { agents?: string[]; inbox?: { id: string; at?: string }[]; done?: string[]; woken?: string[]; chat?: object[] } = {}) {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), "inbox-hook-"));
  const p = path.join(h, ".podway");
  fs.mkdirSync(path.join(p, "chat"), { recursive: true });
  fs.writeFileSync(path.join(h, "spec.json"), JSON.stringify({ agents: o.agents ?? ["claude-code"] }));
  fs.writeFileSync(path.join(p, "msg-inbox.jsonl"), (o.inbox ?? []).map((m) => JSON.stringify({ id: m.id, at: m.at ?? now(), body: "x" })).join("\n") + "\n");
  if (o.done) fs.writeFileSync(path.join(p, "msg-done"), o.done.join("\n") + "\n");
  if (o.woken) fs.writeFileSync(path.join(p, "msg-woken"), o.woken.join("\n") + "\n");
  if (o.chat) fs.writeFileSync(path.join(p, "chat", "sail-club.jsonl"), o.chat.map((c) => JSON.stringify(c)).join("\n") + "\n");
  return h;
}

function stop(h: string, extra: object = {}): string {
  return execFileSync("python3", [HOOK], {
    input: JSON.stringify({ last_assistant_message: "done", transcript_path: path.join(h, "none.jsonl"), ...extra }),
    encoding: "utf8",
    env: { ...process.env, HOME: h, PODWAY_SPEC: path.join(h, "spec.json") },
  });
}
const blocked = (out: string) => out.includes('"decision": "block"');

describe("Stop hook: surfaces unannounced pod messages and chat posts ONCE (inbox nudge)", () => {
  it("blocks once with a short reason, records the ids, and lets the next stop through", () => {
    const h = home({ inbox: [{ id: "m1" }, { id: "m2" }] });
    const first = stop(h);
    expect(blocked(first)).toBe(true);
    expect(first).toContain("2 new messages from your pods: podway msg inbox");
    expect(fs.readFileSync(path.join(h, ".podway", "msg-woken"), "utf8").split("\n")).toEqual(expect.arrayContaining(["m1", "m2"]));
    expect(blocked(stop(h))).toBe(false); // same ids: never twice
  });

  it("stays quiet with nothing new: done, already announced, too old, or no inbox", () => {
    expect(blocked(stop(home()))).toBe(false);
    expect(blocked(stop(home({ inbox: [{ id: "m1" }], done: ["m1"] })))).toBe(false);
    expect(blocked(stop(home({ inbox: [{ id: "m1" }], woken: ["m1"] })))).toBe(false);
    expect(blocked(stop(home({ inbox: [{ id: "m1", at: "2026-01-01T00:00:00Z" }] })))).toBe(false);
  });

  it("leaves pod messages to the MAIN agent: Claude as Codex's helper is not nudged", () => {
    expect(blocked(stop(home({ agents: ["codex", "claude-code"], inbox: [{ id: "m1" }] })))).toBe(false);
  });

  it("surfaces a recent chat post addressed to Claude once, and records it like the gateway", () => {
    const h = home({ inbox: [], chat: [{ id: "c1", at: now(), for: ["claude-code"] }, { id: "c2", at: now(), for: ["codex"] }] });
    const out = stop(h);
    expect(out).toContain("chat: 1 post for you in #sail-club: podway chat read #sail-club");
    expect(fs.readFileSync(path.join(h, ".podway", "chat", ".woken"), "utf8").trim()).toBe("claude-code:c1");
    expect(blocked(stop(h))).toBe(false);
  });

  it("never fights the runtime's loop-breaker", () => {
    expect(blocked(stop(home({ inbox: [{ id: "m1" }] }), { stop_hook_active: true }))).toBe(false);
  });

  it("never nudges a headless `claude -p` run, and leaves the ids for the interactive agent (2026-11-12)", () => {
    const h = home({ inbox: [{ id: "m9" }] });
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), "fakeclaude-"));
    fs.writeFileSync(path.join(bin, "claude"), `#!/bin/bash\npython3 '${HOOK}'\n`, { mode: 0o755 });
    const out = execFileSync(path.join(bin, "claude"), ["--print", "say hi"], {
      input: JSON.stringify({ last_assistant_message: "done", transcript_path: path.join(h, "none.jsonl") }),
      encoding: "utf8",
      env: { ...process.env, HOME: h, PODWAY_SPEC: path.join(h, "spec.json") },
    });
    expect(blocked(out)).toBe(false);
    expect(fs.existsSync(path.join(h, ".podway", "msg-woken")) ? fs.readFileSync(path.join(h, ".podway", "msg-woken"), "utf8") : "").not.toContain("m9");
  });
});

