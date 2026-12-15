import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const HOOK = new URL("../pod-base/hooks/relentless-stop.py", import.meta.url).pathname;

interface Opts {
  /** Unticked items in the agent's register. Empty = a legal, reachable idle. */
  items?: string[];
  /** `hold` switch. Undefined writes NO config at all — the off-by-default case. */
  hold?: boolean;
  /** Lines of THIS turn's transcript (tool calls the hook inspects). */
  turn?: string[];
  /** Lines of earlier turns, to prove scoping. */
  prior?: string[];
  /** The owner's dashboard switch, as delivered in the pod spec. */
  specHold?: boolean;
}

/**
 * Every run gets a THROWAWAY HOME.
 *
 * The hook reads its switches and register from the home directory, so without this a test would
 * read the developer's real config and pass or fail on machine state — the same trap that made the
 * greeter suite depend on machine history (2026-09-06).
 */
function run(lastMessage: string, o: Opts = {}): { home: string; out: string } {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "relentless-home-"));
  fs.mkdirSync(path.join(home, ".podway"), { recursive: true });
  if (o.hold !== undefined) {
    fs.writeFileSync(path.join(home, ".podway", "relentless.json"), JSON.stringify({ hold: o.hold }));
  }
  if (o.specHold !== undefined) {
    fs.writeFileSync(path.join(home, "spec.json"), JSON.stringify({ relentless: { hold: o.specHold, wake: false } }));
  }
  if (o.items?.length) {
    fs.writeFileSync(
      path.join(home, ".podway", "register.md"),
      o.items.map((i) => `- [ ] ${i}`).join("\n") + "\n",
    );
  }
  const t = path.join(home, "t.jsonl");
  fs.writeFileSync(
    t,
    [...(o.prior ?? []), JSON.stringify({ role: "user", content: "go" }), ...(o.turn ?? [])].join("\n") + "\n",
  );
  const out = execFileSync("python3", [HOOK], {
    input: JSON.stringify({ last_assistant_message: lastMessage, transcript_path: t }),
    encoding: "utf8",
    // Never read this machine's real /etc spec: point the live spec into the throwaway home.
    env: { ...process.env, HOME: home, PODWAY_SPEC: path.join(home, "spec.json") },
  });
  return { home, out };
}

const blocked = (out: string) => out.includes('"decision": "block"');

/**
 * The hook is the ONLY enforcing part of relentless — everything else is advisory text that loses to
 * the model's prior to yield after answering. Measured on a live session (2026-09-06): 748 of ~1508
 * turns ended as plain stops, so the default flipped from allow to BLOCK-UNLESS-EARNED.
 */
describe("relentless stop hook — a stop must be EARNED", () => {
  it("the owner's dashboard switch (spec) beats a stale LOCAL file, both ways", () => {
    // podway dev, 2026-10-05: switch OFF in the dashboard, a Sep-6 LOCAL hold:true kept blocking stops.
    expect(blocked(run("All done.", { hold: true, specHold: false, items: ["open thing"] }).out)).toBe(false);
    expect(blocked(run("All done.", { hold: false, specHold: true, items: ["open thing"] }).out)).toBe(true);
  });

  it("is OFF when no config exists — a pod never inherits a wall by accident", () => {
    expect(blocked(run("Done.", { items: ["something open"] }).out)).toBe(false);
  });

  it("is OFF when hold is explicitly false", () => {
    expect(blocked(run("Done.", { hold: false, items: ["something open"] }).out)).toBe(false);
  });

  it("BLOCKS a plain stop while work is open, and NAMES the next item", () => {
    const { out } = run("All done, tests pass.", {
      hold: true,
      items: ["Deploy podway-web", "Add the relay token"],
    });
    expect(blocked(out)).toBe(true);
    // A generic "keep working" is the exact gap the agent fills with another status report.
    expect(out).toContain("Deploy podway-web");
    expect(out).toContain("1 more open");
  });

  // GTM pod, 2026-10-24: no register file, so "nothing actionable" allowed EVERY stop — the hook never
  // blocked once on that pod. A message that PROMISES later work while nothing runs to wake the agent
  // is an escape, register or not (the banned closing lines of the relentless rules).
  it("BLOCKS a 'later' promise with nothing running — even with NO register", () => {
    for (const msg of [
      "Batch 2 is queued. I report back when the batch finishes.",
      "I'll check the replies when you are back.",
      "Next time I'm active I will send the follow-ups.",
      "Let me know and I'll draft the next batch.",
      "Want me to send the follow-ups?",
      "Shall I open the PR?",
    ]) {
      const { out } = run(msg, { hold: true });
      expect(blocked(out), msg).toBe(true);
      expect(out, msg).toMatch(/promises later work/);
    }
  });

  it("ALLOWS the same promise while a background task really runs (that pod IS working)", () => {
    const turn = [JSON.stringify({ role: "assistant", input: { run_in_background: true } })];
    expect(blocked(run("I report back when the batch finishes.", { hold: true, turn }).out)).toBe(false);
  });

  it("does not flag an honest finished report with no promise", () => {
    expect(blocked(run("Done: 20 emails sent, 3 replies, all logged in leads.md.", { hold: true }).out)).toBe(false);
  });

  it("ALLOWS when the register is empty — idle is reachable, never assumed", () => {
    expect(blocked(run("Done.", { hold: true }).out)).toBe(false);
  });

  it("ALLOWS when a background task is running in THIS turn", () => {
    const turn = [JSON.stringify({ role: "assistant", input: { run_in_background: true } })];
    expect(blocked(run("Started it.", { hold: true, items: ["x"], turn }).out)).toBe(false);
  });

  it("ALLOWS when AskUserQuestion was used in THIS turn", () => {
    const turn = [JSON.stringify({ role: "assistant", content: "AskUserQuestion" })];
    expect(blocked(run("Which one?", { hold: true, items: ["x"], turn }).out)).toBe(false);
  });

  it("BLOCKS even though an EARLIER turn used AskUserQuestion", () => {
    // The hole that made it "sometimes work": a flat tail scan let one AskUserQuestion anywhere in
    // ~400KB excuse every later stop. A live session's tail held 18 of them.
    const prior = [JSON.stringify({ role: "assistant", content: "AskUserQuestion earlier" })];
    expect(blocked(run("Fixed it.", { hold: true, items: ["x"], prior }).out)).toBe(true);
  });

  it("YIELDS after repeated blocks with no reply, and STAYS yielded", () => {
    // A wall that cannot be escaped is worse than no wall: the owner may have stepped away, and a
    // pod cannot argue its way out of a loop. Resetting the streak on yield made it OSCILLATE —
    // three blocks, a yield, three more — which is a loop wearing an escape's clothes.
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "relentless-yield-"));
    fs.mkdirSync(path.join(home, ".podway"), { recursive: true });
    fs.writeFileSync(path.join(home, ".podway", "relentless.json"), JSON.stringify({ hold: true }));
    fs.writeFileSync(path.join(home, ".podway", "register.md"), "- [ ] still open\n");
    const t = path.join(home, "t.jsonl");
    fs.writeFileSync(t, JSON.stringify({ role: "user", content: "go" }) + "\n");
    const once = () =>
      execFileSync("python3", [HOOK], {
        input: JSON.stringify({ last_assistant_message: "Done.", transcript_path: t }),
        encoding: "utf8",
        env: { ...process.env, HOME: home, PODWAY_SPEC: path.join(home, "spec.json") },
      });
    const seen = [once(), once(), once(), once(), once()];
    expect(seen.slice(0, 3).every(blocked)).toBe(true);
    expect(seen[3]).toContain("YIELDING");
    expect(blocked(seen[4])).toBe(false); // stays yielded until the user speaks
  });

  it("ALLOWS when the runtime's own loop-breaker has engaged", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "relentless-active-"));
    fs.mkdirSync(path.join(home, ".podway"), { recursive: true });
    fs.writeFileSync(path.join(home, ".podway", "relentless.json"), JSON.stringify({ hold: true }));
    fs.writeFileSync(path.join(home, ".podway", "register.md"), "- [ ] open\n");
    const t = path.join(home, "t.jsonl");
    fs.writeFileSync(t, JSON.stringify({ role: "user", content: "go" }) + "\n");
    const out = execFileSync("python3", [HOOK], {
      input: JSON.stringify({ last_assistant_message: "Done.", transcript_path: t, stop_hook_active: true }),
      encoding: "utf8",
      env: { ...process.env, HOME: home, PODWAY_SPEC: path.join(home, "spec.json") },
    });
    expect(blocked(out)).toBe(false);
  });

  it("FAILS SAFE on an unreadable register rather than wedging the session", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "relentless-bad-"));
    fs.mkdirSync(path.join(home, ".podway"), { recursive: true });
    fs.writeFileSync(path.join(home, ".podway", "relentless.json"), JSON.stringify({ hold: true }));
    fs.writeFileSync(path.join(home, ".podway", "register.md"), Buffer.from([0xff, 0xfe, 0x00, 0x01]));
    const t = path.join(home, "t.jsonl");
    fs.writeFileSync(t, JSON.stringify({ role: "user", content: "go" }) + "\n");
    const out = execFileSync("python3", [HOOK], {
      input: JSON.stringify({ last_assistant_message: "Done.", transcript_path: t }),
      encoding: "utf8",
      env: { ...process.env, HOME: home, PODWAY_SPEC: path.join(home, "spec.json") },
    });
    expect(blocked(out)).toBe(false);
  });

  it("ignores ticked and struck-through items", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "relentless-ticked-"));
    fs.mkdirSync(path.join(home, ".podway"), { recursive: true });
    fs.writeFileSync(path.join(home, ".podway", "relentless.json"), JSON.stringify({ hold: true }));
    fs.writeFileSync(
      path.join(home, ".podway", "register.md"),
      "- [x] already done\n- [ ] ~~cancelled~~\n",
    );
    const t = path.join(home, "t.jsonl");
    fs.writeFileSync(t, JSON.stringify({ role: "user", content: "go" }) + "\n");
    const out = execFileSync("python3", [HOOK], {
      input: JSON.stringify({ last_assistant_message: "Done.", transcript_path: t }),
      encoding: "utf8",
      env: { ...process.env, HOME: home, PODWAY_SPEC: path.join(home, "spec.json") },
    });
    expect(blocked(out)).toBe(false);
  });
});
