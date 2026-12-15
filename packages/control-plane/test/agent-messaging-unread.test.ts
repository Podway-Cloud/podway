import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { unreadCountShell } from "../src/agent-messaging.js";

/** 2026-10-27: an alert the agent never saw was only caught because a LATER alert existed — and that
 * one said "1 new" while 2 were unread. Every alert now carries the inbox's real unread total. */
const line = (id: string) => JSON.stringify({ id, from: "gtm", body: "x", at: "2026-10-27T11:16:35.000Z" });

function count(inbox: string, done: string): string {
  return execFileSync("sh", ["-c", unreadCountShell(inbox, done)], { encoding: "utf8" }).trim();
}

describe("unread total in the delivery alert", () => {
  it("counts inbox ids not in msg-done, once each", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "msg-"));
    const inbox = path.join(dir, "inbox.jsonl");
    const done = path.join(dir, "done");
    writeFileSync(inbox, [line("a"), line("b"), line("c"), line("c")].join("\n") + "\n");
    writeFileSync(done, "a\n");
    expect(count(inbox, done)).toBe("2");
  });

  it("treats a missing msg-done as nothing read, and a missing inbox as zero", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "msg-"));
    const inbox = path.join(dir, "inbox.jsonl");
    writeFileSync(inbox, [line("a"), line("b")].join("\n") + "\n");
    expect(count(inbox, path.join(dir, "nope"))).toBe("2");
    expect(count(path.join(dir, "none.jsonl"), path.join(dir, "nope"))).toBe("0");
  });
  // The typed wake no longer carries the total (one short line since 2026-11-12): `podway msg inbox`
  // opens with "N open · M done", which is the real unread total.
});
