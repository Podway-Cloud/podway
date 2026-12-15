import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createTestDb, user, pods, eq, agentMessages as agentMessagesTable, type Database } from "@podway/db";
import { FakeProvider } from "@podway/provider";
import { PodService } from "../src/service.js";
import { DrizzlePodStore } from "../src/drizzle-store.js";
import { AgentMessages } from "../src/agent-messages.js";
import { AgentsChat } from "../src/agents-chat.js";
import path from "node:path";
import { fileURLToPath } from "node:url";

const envRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "environments");

let db: Database;
let svc: PodService;
let provider: FakeProvider;
let chat: AgentsChat;
let close: () => Promise<void>;
beforeEach(async () => {
  const t = await createTestDb();
  db = t.db;
  close = t.close;
  await db.insert(user).values({ id: "u", name: "u", email: "u@example.com" });
  provider = new FakeProvider();
  chat = new AgentsChat(db);
  svc = new PodService(provider, new DrizzlePodStore(db), { environmentsRoot: envRoot, agentMessages: new AgentMessages(db), agentsChat: chat });
});
afterEach(async () => close());

describe("Agents chat on the reconcile poll", () => {
  it("drains a pod's chat outbox, attributes the sender, pushes channel files, and wakes the addressed agent on another pod", async () => {
    const dev = await svc.launchPod("u", "nextjs-starter");
    const gtm = await svc.launchPod("u", "nextjs-starter");
    await svc.provisionPending();
    await db.update(pods).set({ agents: ["claude-code", "codex"], name: "podway dev" }).where(eq(pods.id, dev.id));
    await db.update(pods).set({ agents: ["codex"], name: "podway GTM" }).where(eq(pods.id, gtm.id));

    let outbox = [
      { id: "c1", op: "create", agent: "claude-code", channel: "copy-check", goal: "No unprovable claims", doneWhen: "PR merged", ownerTask: 'owner: "check the copy with GTM"', invite: [{ ref: "@podway-gtm/codex", reason: "wrote the copy" }] },
      // A line claiming an agent this pod does not run is refused, not posted.
      { id: "c2", op: "post", agent: "evil", channel: "copy-check", text: "hi" },
      // Two plain posts in a row are fine (no turn rule); a bad type is refused, and the refusal names the post.
      { id: "c3", op: "post", agent: "claude-code", channel: "copy-check", text: "first look: 3 claims lack a source" },
      { id: "c3b", op: "post", agent: "claude-code", channel: "copy-check", text: "second plain post" },
      { id: "c4", op: "post", agent: "claude-code", channel: "copy-check", type: "task", text: "a task post", at: "2026-11-06T09:13:00+00:00" },
    ];
    const scripts: { id: string; s: string }[] = [];
    provider.execHandler = (script, _cmd, id) => {
      scripts.push({ id, s: script });
      if (script.includes("chat-outbox.jsonl.draining")) {
        const out = outbox.map((l) => JSON.stringify(l)).join("\n");
        outbox = [];
        return out;
      }
      if (script.includes("__codex-turn")) return "CODEX:1"; // GTM's open Codex app session took the turn
      return "";
    };

    await svc.reconcile(dev.id);

    const ch = await chat.channel("u", "copy-check");
    expect(ch?.createdBy).toBe(`${dev.id}/claude-code`);
    // GTM's Codex was invited → woken in the same pass, through its app session.
    expect(scripts.some((x) => x.id === gtm.id && x.s.includes("__codex-turn"))).toBe(true);
    expect(await chat.pendingWakes("u", gtm.id)).toEqual([]);
    // No channel per pod (v2); dev got its channel files.
    expect(await chat.channel("u", `pod-${dev.id}`)).toBeNull();
    expect(scripts.some((x) => x.id === dev.id && x.s.includes("copy-check.jsonl"))).toBe(true);
    // The forged agent got a refusal in its inbox, and posted nothing.
    expect((await chat.messages("u", ch!.id)).some((m) => m.text === "hi")).toBe(false);
    const bounces = (await db.select().from(agentMessagesTable)).map((r) => r.body).filter((b) => b.startsWith("Agents chat refused"));
    expect((await chat.messages("u", ch!.id)).some((m) => m.text === "second plain post")).toBe(true);
    expect(bounces.some((b) => b.includes('refused your post in #copy-check "a task post" (queued 09:13)') && b.includes('unknown type "task"'))).toBe(true);
  });

  it("note ops ride the outbox; a task op is refused with the shared-room message; a busy → idle agent gets ONE digest line, then none without news", async () => {
    const dev = await svc.launchPod("u", "nextjs-starter");
    const gtm = await svc.launchPod("u", "nextjs-starter");
    await svc.provisionPending();
    await db.update(pods).set({ agents: ["claude-code"], name: "podway dev" }).where(eq(pods.id, dev.id));
    await db.update(pods).set({ agents: ["claude-code"], name: "podway GTM" }).where(eq(pods.id, gtm.id));
    const fleet = [
      { id: dev.id, name: "podway dev", agents: ["claude-code"] },
      { id: gtm.id, name: "podway GTM", agents: ["claude-code"] },
    ];
    const made = await chat.createTopic("u", "owner", { name: "faq", goal: "Ship the FAQ", invite: [{ ref: "@podway-dev/claude", reason: "" }, { ref: "@podway-gtm/claude", reason: "" }] }, fleet);
    if (!made.ok) throw new Error(made.reason);

    let status = "busy";
    const orig = provider.podHealth.bind(provider);
    provider.podHealth = async (id: string, o?: { timeoutMs?: number }) => ({ ...(await orig(id, o)), agentStatus: id === dev.id ? status : "idle" });
    let outbox: Record<string, unknown>[] = [
      { id: "k1", op: "note", agent: "claude-code", channel: "faq", part: "working", text: "FAQ draft" },
      { id: "k2", op: "task", action: "claim", agent: "claude-code", task: 1 },
    ];
    const scripts: { id: string; s: string }[] = [];
    provider.execHandler = (script, _cmd, id) => {
      scripts.push({ id, s: script });
      if (id === dev.id && script.includes("chat-outbox.jsonl.draining")) {
        const out = outbox.map((l) => JSON.stringify(l)).join("\n");
        outbox = [];
        return out;
      }
      if (script.includes("SUBMIT")) return "SUBMIT:1";
      if (script.includes("list-windows")) return "0\tclaude";
      if (script.includes("capture-pane")) return "────────────\n❯ \n────────────";
      return "";
    };
    await svc.reconcile(dev.id); // dev writes its "working on" line; dev is busy
    expect(chat.work.note((await chat.channel("u", "faq"))!).working).toEqual({ [`${dev.id}/claude-code`]: "FAQ draft" });
    const bounces = (await db.select().from(agentMessagesTable)).map((r) => r.body);
    expect(bounces.some((b) => b.includes("shared-room mode"))).toBe(true);
    // GTM posts twice (no mention) while dev works: no wake for dev.
    await chat.post("u", `${gtm.id}/claude-code`, { channel: "faq", type: "status", text: "draft up" }, fleet, Date.now() + 1000);
    await chat.post("u", `${gtm.id}/claude-code`, { channel: "faq", type: "status", text: "draft 2 up" }, fleet, Date.now() + 2000);
    await svc.reconcile(dev.id);
    expect(scripts.some((x) => x.id === dev.id && x.s.includes("digest-claude-code.txt"))).toBe(false);
    status = "idle";
    scripts.length = 0;
    await svc.reconcile(dev.id); // busy → idle with news: one digest
    expect(scripts.filter((x) => x.id === dev.id && x.s.includes("digest-claude-code.txt"))).toHaveLength(1);
    scripts.length = 0;
    await svc.reconcile(dev.id); // idle again, nothing new: no digest
    expect(scripts.some((x) => x.id === dev.id && x.s.includes("digest-claude-code.txt"))).toBe(false);
  });
  it("card, quiet and post --due ride the outbox; the pushed file marks each post for the agents it names", async () => {
    const dev = await svc.launchPod("u", "nextjs-starter");
    const gtm = await svc.launchPod("u", "nextjs-starter");
    await svc.provisionPending();
    await db.update(pods).set({ agents: ["claude-code", "codex"], name: "podway dev" }).where(eq(pods.id, dev.id));
    await db.update(pods).set({ agents: ["claude-code"], name: "podway GTM" }).where(eq(pods.id, gtm.id));
    const fleet = [
      { id: dev.id, name: "podway dev", agents: ["claude-code", "codex"] },
      { id: gtm.id, name: "podway GTM", agents: ["claude-code"] },
    ];
    const made = await chat.createTopic("u", "owner", { name: "faq", goal: "Ship the FAQ", invite: [{ ref: "@podway-dev/claude", reason: "" }, { ref: "@podway-dev/codex", reason: "" }, { ref: "@podway-gtm/claude", reason: "" }] }, fleet);
    if (!made.ok) throw new Error(made.reason);
    await chat.post("u", `${gtm.id}/claude-code`, { channel: "faq", text: "@podway-dev/codex can you check the prices?" }, fleet, Date.now() + 1000);
    let outbox: Record<string, unknown>[] = [
      { id: "q1", op: "card", agent: "claude-code", channel: "faq", name: "FAQ page", status: "on-track", metric: "3 of 5 answers", next: "Fri — Codex checks", owner: "nothing" },
      { id: "q2", op: "quiet", agent: "codex", channel: "faq", until: new Date(Date.now() + 3600_000).toISOString() },
      { id: "q3", op: "post", agent: "claude-code", channel: "faq", type: "review-request", text: "check the prices?", due: "2026-11-20T10:00:00Z" },
    ];
    const scripts: { id: string; s: string }[] = [];
    provider.execHandler = (script, _cmd, id) => {
      scripts.push({ id, s: script });
      if (id === dev.id && script.includes("chat-outbox.jsonl.draining")) {
        const out = outbox.map((l) => JSON.stringify(l)).join("\n");
        outbox = [];
        return out;
      }
      return "";
    };
    await svc.reconcile(dev.id);
    const note = chat.work.note((await chat.channel("u", "faq"))!);
    expect(note.cards?.["FAQ page"]?.status).toBe("on-track");
    expect(note.quiet?.[`${dev.id}/codex`]).toBeTruthy();
    const rr = (await chat.messages("u", made.channel.id)).find((m) => m.type === "review-request")!;
    expect((rr.meta as { due?: string }).due).toBe("2026-11-20T10:00:00.000Z");
    // The last push to dev: the jsonl line of GTM's post is "for" codex only (not claude, which shares the pod).
    const push = scripts.filter((x) => x.id === dev.id && x.s.includes("faq.jsonl")).at(-1)!.s;
    const body = /printf %s '([^']+)' \| base64 -d > '[^']*faq\.jsonl'/.exec(push)![1]!;
    const lines = Buffer.from(body, "base64").toString("utf8").trim().split("\n").map((l) => JSON.parse(l) as { text: string; for?: string[] });
    expect(lines.find((l) => l.text.includes("check the prices?") && l.text.startsWith("@"))?.for).toEqual(["codex"]);
  });

  it("a pod whose CLI has no 'podway chat' (older release) gets no chat files or wakes; a capable pod still does", async () => {
    const old = await svc.launchPod("u", "nextjs-starter");
    const dev = await svc.launchPod("u", "nextjs-starter");
    await svc.provisionPending();
    await db.update(pods).set({ agents: ["claude-code"], name: "ogo prod" }).where(eq(pods.id, old.id));
    await db.update(pods).set({ agents: ["claude-code"], name: "podway dev" }).where(eq(pods.id, dev.id));
    const fleet = [
      { id: old.id, name: "ogo prod", agents: ["claude-code"] },
      { id: dev.id, name: "podway dev", agents: ["claude-code"] },
    ];
    // The owner opens a channel with both pods: every invited agent is woken.
    const made = await chat.createTopic("u", "owner", { name: "faq", goal: "Ship the FAQ", invite: [{ ref: "@ogo-prod/claude", reason: "" }, { ref: "@podway-dev/claude", reason: "" }] }, fleet);
    if (!made.ok) throw new Error(made.reason);
    const scripts: { id: string; s: string }[] = [];
    provider.execHandler = (script, _cmd, id) => {
      scripts.push({ id, s: script });
      if (id === old.id && script.includes("cmd_chat_channels")) return "NOCHAT"; // the v0.8.57 CLI
      return "";
    };
    await svc.reconcile(old.id);
    await svc.reconcile(dev.id);
    const typed = (id: string) => scripts.some((x) => x.id === id && (x.s.includes("send-keys") || x.s.includes("faq.jsonl")));
    expect(typed(old.id)).toBe(false);
    expect(typed(dev.id)).toBe(true);
    // The old pod's wake is not lost: it stays pending until the pod updates.
    expect((await chat.pendingWakes("u", old.id)).length).toBeGreaterThan(0);
  });
});
