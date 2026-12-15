import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createTestDb, user } from "@podway/db";
import { FakeProvider } from "@podway/provider";
import type { SandboxProvider } from "@podway/provider";
import { PodService } from "../src/service.js";
import { DrizzlePodStore } from "../src/drizzle-store.js";
import { AgentMessages } from "../src/agent-messages.js";
import { deliverMessages, formatDeliveryTurn, hookWillDeliver, remindOpenMessages, wakeShell } from "../src/agent-messaging.js";
import path from "node:path";
import { fileURLToPath } from "node:url";

const envRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "environments");

/** A provider whose exec is scripted by matching on the command string. The inject
 * script echoes SUBMIT:0/1 — the fake returns SUBMIT:1 to model a turn that submitted. */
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
const BODY = 'do `rm -rf /` $(whoami) — an evil "body" with shell metachars';
const inbound = [{ id: "m1", fromPod: "afisha-crawler", body: BODY, createdAt: "2026-08-06T10:00:00.000Z" }];

/** Default handler: find a ready window, and report the injected turn as submitted. */
const okHandler = (s: string): string => {
  if (s.includes("list-windows")) return "0\n";
  if (s.includes("SUBMIT")) return "SUBMIT:1"; // the inject+verify script (checked before capture-pane)
  if (s.includes("capture-pane")) return READY; // the target-finding probe
  return "";
};

describe("deliverMessages routes to the pod's MAIN agent (codex-first-class)", () => {
  it("a codex pod posts into the OPEN app session first, and records the inbox only once it landed", async () => {
    const { provider, calls } = providerWith((s) => {
      if (s.includes("__codex-turn")) return "CODEX:1";
      return okHandler(s);
    });
    expect(await deliverMessages(provider, "beta", inbound, undefined, "codex")).toEqual(["m1"]);
    const codex = calls.find((c) => c.includes("__codex-turn"))!;
    expect(codex).toContain("msg-inbox.jsonl");
    expect(calls.some((c) => c.includes("send-keys"))).toBe(false); // no terminal typing needed
  });

  it("never wakes a helper agent: a main window on a dialog defers, even when Codex in window 1 is ready", async () => {
    const { provider, calls } = providerWith((s) => {
      if (s.includes("list-windows")) return "0\n1\n";
      if (s.includes("SUBMIT")) return "SUBMIT:1";
      if (s.includes("capture-pane") && s.includes("main:0")) return "Do you want to proceed?\n❯ 1. Yes";
      if (s.includes("capture-pane")) return "› Ask Codex to do anything";
      return "";
    });
    expect(await deliverMessages(provider, "dev", inbound)).toEqual([]);
    expect(calls.some((c) => c.includes("send-keys"))).toBe(false);
  });

  it("never types into a bare shell: a main window at a bash prompt defers the message", async () => {
    const { provider, calls } = providerWith((s) => {
      if (s.includes("list-windows")) return "0\tbash\n";
      if (s.includes("SUBMIT")) return "SUBMIT:1";
      if (s.includes("capture-pane")) return "✗ 127 dev@test-2 ~/work (master)\n$ ";
      return "";
    });
    expect(await deliverMessages(provider, "dev", inbound, undefined, "codex")).toEqual([]);
    expect(calls.some((c) => c.includes("send-keys"))).toBe(false);
  });

  it("targets the window named after the main agent, not a sign-in window at index 0", async () => {
    const { provider, calls } = providerWith((s) => {
      if (s.includes("list-windows")) return "0\tbash\n1\tclaude-code\n";
      if (s.includes("SUBMIT")) return "SUBMIT:1";
      if (s.includes("capture-pane")) return READY;
      return "";
    });
    expect(await deliverMessages(provider, "dev", inbound)).toEqual(["m1"]);
    const inject = calls.find((c) => c.includes("SUBMIT"))!;
    expect(inject).toContain("main:1");
    expect(inject).not.toContain("main:0");
  });

  it("a codex pod with NO open app session falls back to its terminal", async () => {
    const { provider, calls } = providerWith((s) => {
      if (s.includes("__codex-turn")) return "CODEX:0";
      return okHandler(s);
    });
    expect(await deliverMessages(provider, "beta", inbound, undefined, "codex")).toEqual(["m1"]);
    expect(calls.some((c) => c.includes("send-keys") && c.includes("main:0"))).toBe(true);
  });

  it("a codex pod whose app session is mid-turn defers (retried on the next poll)", async () => {
    const { provider, calls } = providerWith((s) => {
      if (s.includes("__codex-turn")) return "CODEX:BUSY";
      return okHandler(s);
    });
    expect(await deliverMessages(provider, "beta", inbound, undefined, "codex")).toEqual([]);
    expect(calls.some((c) => c.includes("send-keys"))).toBe(false);
  });
});

describe("deliverMessages (the wake inject)", () => {
  it("injects a verified turn into a ready window and writes the inbox", async () => {
    const { provider, calls } = providerWith(okHandler);
    const delivered = await deliverMessages(provider, "beta", inbound);
    expect(delivered).toEqual(["m1"]);
    // Types LITERALLY (-l) — the fix for the unsubmitted-draft bug — and confirms submit.
    expect(calls.some((c) => c.includes("send-keys") && c.includes("-l") && c.includes("SUBMIT"))).toBe(true);
    // Inbox written (base64 body appended, id-guarded, to the inbox file).
    expect(calls.some((c) => c.includes("base64 -d") && c.includes("msg-inbox.jsonl"))).toBe(true);
  });

  /**
   * THE BILLED-TURN LOOP. The inbox append is id-guarded, but the notification typing was not — so a
   * false-negative from the submit check left the message pending and the NEXT poll re-typed the same
   * notification, waking the agent again. Every wake is a billed turn and the loop was unbounded:
   * 6 notifications for ONE message, inbox showing a single copy (nursing-gull-2e54 "issue 9",
   * 2026-09-04, reproduced on a second pod). Once the message is in the pod's inbox it is durably
   * delivered — the agent reads it with `podway msg inbox` — so the script reports ALLPRESENT before
   * typing anything, and we must accept that as delivered. Otherwise it stays pending forever.
   */
  it("marks delivered (no re-wake) when the message is ALREADY in the pod's inbox", async () => {
    const { provider } = providerWith((s) => {
      if (s.includes("list-windows")) return "0\n";
      // A prior attempt already appended m1, so the id-guard finds it, NEW stays 0, and the
      // script exits with ALLPRESENT before any tmux typing — no wake, no billed turn.
      if (s.includes("ALLPRESENT")) return "ALLPRESENT:1";
      if (s.includes("capture-pane")) return READY;
      return "";
    });
    const delivered = await deliverMessages(provider, "beta", inbound);
    // Delivered WITHOUT a submitted turn — this is what ends the re-notify loop.
    expect(delivered).toEqual(["m1"]);
  });

  it("does NOT mark delivered when the turn never submitted (stays pending for a retry)", async () => {
    // Model a stuck draft: the inject script reports SUBMIT:0.
    const { provider } = providerWith((s) => {
      if (s.includes("list-windows")) return "0\n";
      if (s.includes("SUBMIT")) return "SUBMIT:0";
      if (s.includes("capture-pane")) return READY;
      return "";
    });
    expect(await deliverMessages(provider, "beta", inbound)).toEqual([]);
  });

  it("NEVER puts the message body into the injected shell command (injection safety)", async () => {
    const { provider, calls } = providerWith(okHandler);
    await deliverMessages(provider, "beta", inbound);
    const script = calls.find((c) => c.includes("SUBMIT"))!;
    // The dangerous body and its metacharacters never appear in the tmux/exec command…
    expect(script).not.toContain("rm -rf");
    expect(script).not.toContain("whoami");
    // …it travels ONLY as base64 into the inbox (the first printf is the inbox append).
    const b64 = script.match(/printf %s '([A-Za-z0-9+/=]+)'/)![1]!;
    expect(Buffer.from(b64, "base64").toString("utf8")).toContain("rm -rf");
  });

  it("DEFERS on a blocking gate — nothing injected, nothing written", async () => {
    const { provider, calls } = providerWith((s) => {
      if (s.includes("list-windows")) return "0\n";
      if (s.includes("capture-pane")) return "❯ 1. No, exit\nBypass Permissions mode";
      return "";
    });
    expect(await deliverMessages(provider, "beta", inbound)).toEqual([]);
    expect(calls.some((c) => c.includes("SUBMIT"))).toBe(false); // never reached the inject
  });

  it("DEFERS when the agent has exited to a shell", async () => {
    const { provider } = providerWith((s) => {
      if (s.includes("list-windows")) return "0\n";
      if (s.includes("capture-pane")) return "PODWAY-AGENT-EXITED - the agent is NOT running.";
      return "";
    });
    expect(await deliverMessages(provider, "beta", inbound)).toEqual([]);
  });

  it("DEFERS when there is no tmux window, and never throws when exec fails", async () => {
    const { provider } = providerWith((s) => (s.includes("list-windows") ? "" : ""));
    expect(await deliverMessages(provider, "beta", inbound)).toEqual([]);
    const boom = { async exec() { throw new Error("unreachable"); } } as unknown as SandboxProvider;
    await expect(deliverMessages(boom, "beta", inbound)).resolves.toEqual([]);
  });

  it("keys the submit-verify on both agent prompts (Claude ❯ and Codex ›)", async () => {
    const { provider, calls } = providerWith(okHandler);
    await deliverMessages(provider, "beta", inbound);
    // The verify loop must accept EITHER prompt marker, or a Codex (›) window would look
    // like a permanently-stuck draft and retry forever.
    const script = calls.find((c) => c.includes("SUBMIT"))!;
    expect(script).toContain("❯");
    expect(script).toContain("›");
  });

  it("the wake is one short line that names the sender and the command, without the body", () => {
    const turn = formatDeliveryTurn(inbound);
    expect(turn).toBe("[podway] 1 new message from afisha-crawler: podway msg inbox");
    expect(turn).not.toContain("rm -rf"); // body never in the typed line
  });

  it("leaves a BUSY Claude to its Stop hook (no typing) once the pod has the inbox hook", async () => {
    const { provider, calls } = providerWith((s) => {
      if (s.includes("list-windows")) return "0\tclaude-code\n";
      if (s.includes("HOOKWAIT")) return "HOOKWAIT:1";
      if (s.includes("capture-pane")) return READY + "\n✻ Working… (esc to interrupt)\nHOOK:1";
      return "";
    });
    expect(await deliverMessages(provider, "dev", inbound)).toEqual([]);
    const script = calls.find((c) => c.includes("HOOKWAIT"))!;
    expect(script).toContain("msg-inbox.jsonl"); // the body still lands in the inbox, for the hook to see
    expect(script.indexOf("HOOKWAIT")).toBeLessThan(script.indexOf("send-keys")); // and it exits before typing
  });
});

describe("step 2 routing: native channels first, the typed line last", () => {
  it("an IDLE Claude with a live inbox watch (WATCH:1) is left to the watch hook: nothing typed", async () => {
    expect(hookWillDeliver(READY + "\nHOOK:1\nWATCH:1", true)).toBe(true);
    expect(hookWillDeliver(READY + "\nHOOK:1", true)).toBe(false); // idle, no watch → the typed line
    const { provider, calls } = providerWith((s) => {
      if (s.includes("list-windows")) return "0\tclaude-code\n";
      if (s.includes("HOOKWAIT")) return "HOOKWAIT:1";
      if (s.includes("capture-pane")) return READY + "\nHOOK:1\nWATCH:1";
      return "";
    });
    expect(await deliverMessages(provider, "dev", inbound)).toEqual([]);
    const script = calls.find((c) => c.includes("HOOKWAIT"))!;
    expect(script.indexOf("HOOKWAIT")).toBeLessThan(script.indexOf("send-keys"));
  });

  it("a Codex window gets the line through codex queue, and is typed only when queueing fails", () => {
    const sh = wakeShell("1", "────\n› Ask Codex to do anything\n  ? for shortcuts");
    expect(sh).toContain("podway __codex-queue");
    expect(sh.indexOf("__codex-queue")).toBeLessThan(sh.indexOf("send-keys"));
    expect(wakeShell("0", READY)).not.toContain("__codex-queue"); // Claude: the typed short line
  });
});

/** Reconcile-level: the full send → wake → deliver-once path through the poll. */
describe("agent-messaging delivery on reconcile", () => {
  let svc: PodService;
  let provider: FakeProvider;
  let msgs: AgentMessages;
  let close: () => Promise<void>;

  beforeEach(async () => {
    const t = await createTestDb();
    close = t.close;
    await t.db.insert(user).values({ id: "u", name: "u", email: "u@example.com" });
    provider = new FakeProvider();
    msgs = new AgentMessages(t.db);
    svc = new PodService(provider, new DrizzlePodStore(t.db), { environmentsRoot: envRoot, agentMessages: msgs });
  });
  afterEach(async () => close());

  /** Drive the drain (per-pod outbox), a READY pane, and a submitted inject. */
  function wire(outboxByPod: Record<string, object[]>, submit = "SUBMIT:1"): { injects: () => number } {
    let injects = 0;
    provider.execHandler = (script, _cmd, id) => {
      if (script.includes("msg-outbox.jsonl.draining")) {
        const lines = outboxByPod[id] ?? [];
        outboxByPod[id] = []; // mv + rm cleared it
        return lines.map((l) => JSON.stringify(l)).join("\n");
      }
      if (script.includes("SUBMIT")) { injects++; return submit; } // the inject+verify script
      if (script.includes("list-windows")) return "0\n";
      if (script.includes("capture-pane")) return READY;
      return "";
    };
    return { injects: () => injects };
  }

  it("delivers to an idle recipient exactly once and never re-injects", async () => {
    const alpha = await svc.launchPod("u", "nextjs-starter");
    const beta = await svc.launchPod("u", "nextjs-starter");
    await svc.provisionPending();
    const { injects } = wire({ [alpha.id]: [{ id: "m1", to: beta.id, body: "regenerate the sitemap" }] });

    // Deliver-on-route: the sender's reconcile drains, routes AND delivers to a ready recipient in
    // the same pass — so it's already delivered, not left pending for beta's own cycle.
    await svc.reconcile(alpha.id);
    expect(await msgs.pendingFor("u", beta.id)).toHaveLength(0);
    expect(injects()).toBe(1);

    // beta's own reconcile finds nothing pending → no re-inject (at-most-once holds).
    await svc.reconcile(beta.id);
    expect(await msgs.pendingFor("u", beta.id)).toHaveLength(0);
    expect(injects()).toBe(1);
  });

  it("keeps a message pending when the wake did not submit, and delivers on a later poll", async () => {
    const alpha = await svc.launchPod("u", "nextjs-starter");
    const beta = await svc.launchPod("u", "nextjs-starter");
    await svc.provisionPending();
    // The deliver-on-route attempt in the sender's pass fails to submit (stuck draft) → must stay
    // pending, not be marked delivered.
    const outbox = { [alpha.id]: [{ id: "m1", to: beta.id, body: "hi" }] };
    const w = wire(outbox, "SUBMIT:0");
    await svc.reconcile(alpha.id);
    expect(await msgs.pendingFor("u", beta.id)).toHaveLength(1); // NOT lost
    expect(w.injects()).toBe(1);

    // A later poll whose pane submits → delivered.
    provider.execHandler = (script) => (script.includes("SUBMIT") ? "SUBMIT:1"
      : script.includes("list-windows") ? "0\n"
      : script.includes("capture-pane") ? READY : "");
    await svc.reconcile(beta.id);
    expect(await msgs.pendingFor("u", beta.id)).toHaveLength(0);
  });

  it("holds a message for a SUSPENDED recipient and delivers it on wake", async () => {
    const alpha = await svc.launchPod("u", "nextjs-starter");
    const beta = await svc.launchPod("u", "nextjs-starter");
    await svc.provisionPending();
    const { injects } = wire({ [alpha.id]: [{ id: "m1", to: beta.id, body: "later" }] });

    // Suspend beta BEFORE the message is sent, so its store status is 'suspended' when alpha routes.
    await provider.sleep(beta.id);
    await svc.reconcile(beta.id); // sync store status → suspended (exchangeMessages skipped)
    expect(injects()).toBe(0);

    // deliver-on-route sees the recipient is not running → skips it; the message is held.
    await svc.reconcile(alpha.id);
    expect(await msgs.pendingFor("u", beta.id)).toHaveLength(1);
    expect(injects()).toBe(0);

    await provider.wake(beta.id);
    await svc.reconcile(beta.id); // running again → delivered on wake
    expect(await msgs.pendingFor("u", beta.id)).toHaveLength(0);
    expect(injects()).toBe(1);
  });
});

describe("deliverMessages — concurrent deliveries never empty the inbox", () => {
  // Deliver-on-route and reconcile can overlap for one pod. A shared "$INBOX.tmp" let one run mv
  // the other's just-truncated tmp into place and the other then tail'd that EMPTY inbox: the whole
  // inbox went to 0 bytes (makore.app prod, 2026-09-27). Capture the REAL generated script, then
  // start 6 copies at once from bash against a temp inbox. Messages are pre-seeded, so every copy
  // takes the ALLPRESENT exit (no tmux) — the rewrite before it is what raced.
  it("keeps every line across 60 rounds of 6 simultaneous deliveries", async () => {
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { execFileSync } = await import("node:child_process");
    let script = "";
    const { provider } = providerWith((s) => {
      if (s.includes("INBOX=")) script = s;
      return okHandler(s);
    });
    await deliverMessages(provider, "p", inbound);
    expect(script).toContain("INBOX=");
    const dir = mkdtempSync(path.join(tmpdir(), "inbox-race-"));
    writeFileSync(path.join(dir, "run.sh"), script.replaceAll("/home/dev/.podway", dir));
    const seed = Array.from({ length: 200 }, (_, i) => JSON.stringify({ id: `s${i}` })).join("\n") + '\n{"id":"m1"}\n';
    writeFileSync(path.join(dir, "seed"), seed);
    writeFileSync(path.join(dir, "msg-woken"), "m1\n"); // m1 was announced before → ALLPRESENT exit
    const out = execFileSync("bash", ["-c",
      `bad=0; for r in $(seq 1 60); do cp seed msg-inbox.jsonl; ` +
      `for i in 1 2 3 4 5 6; do bash run.sh >/dev/null 2>&1 & done; wait; ` +
      `[ "$(wc -l < msg-inbox.jsonl)" = 201 ] || bad=$((bad+1)); done; echo $bad`,
    ], { cwd: dir, encoding: "utf8" });
    expect(out.trim()).toBe("0");
  }, 60_000);
});

describe("deliverMessages — a handled message is never news again (ogo.co.il growth, 2026-11-26)", () => {
  // The bug: m1 was read and marked done through `podway msg inbox` before any wake recorded it as woken.
  // The gateway judged "new" from the woken record alone, so m1 read as new on every poll: the whole pending
  // batch was held for the watch hook (which rightly skips done ids) for 11 hours, and when the watch lapsed
  // one typed line said "26 new messages" for 26 old, handled ones. These run the REAL generated scripts in
  // bash against a temp ~/.podway; only the tmux probes are faked (and tmux is stubbed out).
  async function realPod(files: Record<string, string>, pane: string) {
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { execFileSync } = await import("node:child_process");
    const dir = mkdtempSync(path.join(tmpdir(), "wake-count-"));
    for (const [n, c] of Object.entries(files)) writeFileSync(path.join(dir, n), c);
    const typed: string[] = [];
    const { provider } = providerWith((s) => {
      if (s.includes("list-windows")) return "0\tclaude-code\n";
      if (s.includes("capture-pane") && !s.includes("INBOX=")) return pane; // the target probe
      const out = execFileSync("bash", ["-c", "tmux() { :; }\n" + s.replaceAll("/home/dev/.podway", dir)], { encoding: "utf8" });
      const m = s.match(/T="\$\(printf %s '([^']+)' \| base64 -d\)"/);
      if (m) typed.push(Buffer.from(m[1]!, "base64").toString("utf8"));
      return out;
    });
    return { provider, typed };
  }
  const msg = (id: string, from = "dual-bear-fb14") => ({ id, fromPod: from, body: "b", createdAt: "2026-11-26T08:00:00.000Z" });
  const inboxOf = (...ids: string[]) => ids.map((id) => JSON.stringify({ id, from: "dual-bear-fb14", body: "b", at: "2026-11-26T08:00:00.000Z" })).join("\n") + "\n";

  it("a batch that is all done-or-woken is delivered without a wake, even while the watch would hold it", async () => {
    // m1 done but never woken; m2, m3 woken by the hook (and done). The watch is alive.
    const { provider, typed } = await realPod(
      { "msg-inbox.jsonl": inboxOf("m1", "m2", "m3"), "msg-done": "m1\nm2\nm3\n", "msg-woken": "m2\nm3\n" },
      READY + "\nHOOK:1\nWATCH:1",
    );
    expect(await deliverMessages(provider, "growth", [msg("m1"), msg("m2"), msg("m3")])).toEqual(["m1", "m2", "m3"]);
    expect(typed).toEqual([]);
  });

  it("the typed line counts only the never-seen messages, not the whole pending batch", async () => {
    // m1 done (never woken), m2 woken, m3 genuinely new from another pod. The watch is NOT alive.
    const { provider, typed } = await realPod(
      { "msg-inbox.jsonl": inboxOf("m1", "m2"), "msg-done": "m1\n", "msg-woken": "m2\n" },
      READY + "\nHOOK:1",
    );
    await deliverMessages(provider, "growth", [msg("m1"), msg("m2"), msg("m3", "cheerful-donkey-6bc4")]);
    expect(typed).toEqual(["[podway] 1 new message from cheerful-donkey-6bc4: podway msg inbox"]);
  });
});

describe("remindOpenMessages", () => {
  // A reminder typed into a busy agent that the submit check could not confirm used to read "deferred" and
  // retry every 10 minutes, piling reminders up in the agent's queue (podway dev, 2026-11-12).
  const remindHandler = (submit: string) => (s: string): string => {
    if (s.includes("msg-done")) return "2 7200"; // two open messages, the oldest 2 h old
    if (s.includes("list-windows")) return "0\tclaude-code\n";
    if (s.includes("SUBMIT")) return submit;
    if (s.includes("capture-pane")) return READY;
    return "";
  };
  it("reads a typed-but-unconfirmed reminder as unsure, not deferred", async () => {
    expect(await remindOpenMessages(providerWith(remindHandler("SUBMIT:0")).provider, "p")).toBe("unsure");
  });
  it("reads a confirmed reminder as sent", async () => {
    expect(await remindOpenMessages(providerWith(remindHandler("SUBMIT:1")).provider, "p")).toBe("sent");
  });
});
