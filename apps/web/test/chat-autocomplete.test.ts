import { describe, it, expect } from "vitest";
import { APPROVE_WORDS, acInsert, acQuery, memberPods, parseCommand } from "../lib/chat-autocomplete";

describe("chat composer autocomplete", () => {
  it("opens the pod list on @ and the agent list after the pod and /", () => {
    expect(acQuery("Can you check the hero copy, @gt")).toEqual({ kind: "pod", q: "gt", start: 29 });
    expect(acQuery("@")).toEqual({ kind: "pod", q: "", start: 0 });
    expect(acQuery("check it, @podway-gtm/c")).toEqual({ kind: "agent", pod: "podway-gtm", q: "c", start: 10 });
    expect(acQuery("check it, @podway-gtm/")).toEqual({ kind: "agent", pod: "podway-gtm", q: "", start: 10 });
  });

  it("opens channels on # and commands only at the start", () => {
    expect(acQuery("see #cr")).toEqual({ kind: "channel", q: "cr", start: 4 });
    expect(acQuery("/de")).toEqual({ kind: "command", q: "de", start: 0 });
    expect(acQuery("not /de")).toBeNull();
  });

  it("stays closed inside a word, an e-mail address, or after a space", () => {
    expect(acQuery("mail me at a@b")).toBeNull();
    expect(acQuery("@podway-gtm/claude ")).toBeNull();
    expect(acQuery("plain text")).toBeNull();
  });

  it("replaces only the token before the caret", () => {
    expect(acInsert("hi @gt there", 6, 3, "@podway-gtm/")).toEqual({ text: "hi @podway-gtm/ there", caret: 15 });
  });

  it("parses the four slash commands", () => {
    expect(parseCommand("/decision Drop the claim")).toEqual({ command: "decision", rest: "Drop the claim" });
    expect(parseCommand("/invite @podway-dev/codex reviews copy")).toEqual({ command: "invite", rest: "@podway-dev/codex reviews copy" });
    expect(parseCommand("/nope x")).toBeNull();
    expect(parseCommand("hello")).toBeNull();
  });
});

describe("memberPods — '@' lists only the channel's members (owner, 2026-11-04)", () => {
  const pods = [
    { id: "t2", agents: [{ key: "t2/claude-code" }, { key: "t2/codex" }] },
    { id: "dev", agents: [{ key: "dev/claude-code" }] },
  ];
  it("drops agents and pods outside the channel", () => {
    expect(memberPods(pods, ["t2/codex"])).toEqual([{ id: "t2", agents: [{ key: "t2/codex" }] }]);
  });
  it("#fleet (null) lists every agent", () => {
    expect(memberPods(pods, null)).toEqual(pods);
  });
});

describe("APPROVE_WORDS — the composer hint for a typed approval", () => {
  it("catches a plain yes, not a sentence that merely contains one", () => {
    for (const t of ["Approve", "approved", "ok", "Yes please", "LGTM", "ship it"]) expect(APPROVE_WORDS.test(t)).toBe(true);
    for (const t of ["Okra recipes", "Why not approve X?", "go-live plan", "yesterday's run"]) expect(APPROVE_WORDS.test(t)).toBe(false);
  });
});
