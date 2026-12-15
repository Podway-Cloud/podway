import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createTestDb, user } from "@podway/db";
import { FakeProvider } from "@podway/provider";
import { generateCredKey } from "@podway/shared/crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PodService, SECRET_PUSH_PER_MIN } from "../src/service.js";
import { DrizzlePodStore } from "../src/drizzle-store.js";
import { AgentMessages } from "../src/agent-messages.js";
import { DrizzleSecretStore, SecretVault } from "../src/secret-vault.js";

const envRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "environments");
const VALUE = "sk-live-VERY-SECRET-7f3a";

let svc: PodService;
let provider: FakeProvider;
let msgs: AgentMessages;
let vault: SecretVault;
let store: DrizzlePodStore;
let close: () => Promise<void>;
let alerts: { from: string; to: string; key: string; replaced: boolean }[];
let logs: string[];
let outbox: Record<string, unknown>[];
let results: { id: string; ok: boolean; message: string }[];

beforeEach(async () => {
  const t = await createTestDb();
  close = t.close;
  await t.db.insert(user).values({ id: "u", name: "u", email: "u@example.com" });
  await t.db.insert(user).values({ id: "v", name: "v", email: "v@example.com" });
  provider = new FakeProvider();
  msgs = new AgentMessages(t.db);
  vault = new SecretVault(new DrizzleSecretStore(t.db), Buffer.from(generateCredKey(), "base64"));
  store = new DrizzlePodStore(t.db);
  alerts = [];
  logs = [];
  const log = (level: string) => (msg: string, meta?: unknown) => void logs.push(`${level} ${msg} ${JSON.stringify(meta ?? {})}`);
  svc = new PodService(provider, store, {
    environmentsRoot: envRoot,
    agentMessages: msgs,
    secretVault: vault,
    logger: { info: log("info"), warn: log("warn"), error: log("error"), debug: log("debug") } as never,
    onSecretPushed: async ({ from, to, key, replaced }) => void alerts.push({ from: from.id, to: to.id, key, replaced }),
  });
  outbox = [];
  results = [];
  // The pod side: the push outbox drains once (mv + cat), and the result write is decoded from its base64.
  provider.execHandler = (script) => {
    if (script.includes("secret-push-outbox.jsonl.draining")) {
      const out = outbox.map((l) => JSON.stringify(l)).join("\n");
      outbox = [];
      return out;
    }
    if (script.includes("secret-push-results.jsonl")) {
      const b64 = /printf %s '([A-Za-z0-9+/=]+)'/.exec(script)?.[1];
      if (b64) results.push(JSON.parse(Buffer.from(b64, "base64").toString("utf8")));
    }
    return "";
  };
});
afterEach(async () => close());

async function twoPods(owner2 = "u") {
  const a = await svc.launchPod("u", "nextjs-starter");
  const b = await svc.launchPod(owner2, "nextjs-starter");
  await svc.provisionPending();
  await vault.set(a.id, "OPENAI_API_KEY", VALUE);
  return { a, b };
}

const push = async (from: string, line: Record<string, unknown>) => {
  outbox.push(line);
  await svc.reconcile(from);
  return results.find((r) => r.id === line.id);
};

describe("podway secrets push (vault → vault, source = the drained pod)", () => {
  it("copies the value, logs both pods' events, alerts ops — and the value appears nowhere else", async () => {
    const { a, b } = await twoPods();
    const r = await push(a.id, { id: "p1", key: "OPENAI_API_KEY", to: b.id });
    expect(r).toMatchObject({ ok: true });
    expect(r!.message).toMatch(new RegExp(`Pushed OPENAI_API_KEY to ${b.id}`));
    expect(r!.message).toMatch(/source <\(podway secrets env\)/);
    expect(await vault.retrieve(b.id, "OPENAI_API_KEY")).toBe(VALUE);

    const ev = (id: string) => store.listEvents(id);
    expect((await ev(a.id)).find((e) => e.type === "secret_pushed")?.meta).toMatchObject({ key: "OPENAI_API_KEY", to: b.id, replaced: false });
    expect((await ev(b.id)).find((e) => e.type === "secret_received")?.meta).toMatchObject({ key: "OPENAI_API_KEY", from: a.id, replaced: false });
    expect(alerts).toEqual([{ from: a.id, to: b.id, key: "OPENAI_API_KEY", replaced: false }]);
    // The answer also lands as a podway message for when the CLI stopped waiting.
    expect((await msgs.pendingFor("u", a.id)).map((m) => m.id)).toContain("secretpush_p1");

    const everywhere = JSON.stringify([await ev(a.id), await ev(b.id), logs, results, await msgs.pendingFor("u", a.id)]);
    expect(everywhere).not.toContain(VALUE);
  });

  it("refuses a pod of ANOTHER owner, even named by its exact slug", async () => {
    const { a, b } = await twoPods("v");
    const r = await push(a.id, { id: "p2", key: "OPENAI_API_KEY", to: b.id });
    expect(r).toMatchObject({ ok: false });
    expect(r!.message).toMatch(/none of your other pods matches/);
    expect(await vault.retrieve(b.id, "OPENAI_API_KEY")).toBeNull();
    expect(alerts).toEqual([]);
  });

  it("refuses a key the source does not hold (push only what you have)", async () => {
    const { a, b } = await twoPods();
    const r = await push(a.id, { id: "p3", key: "STRIPE_KEY", to: b.id });
    expect(r).toMatchObject({ ok: false });
    expect(r!.message).toMatch(/does not have STRIPE_KEY/);
    expect(await vault.listKeys(b.id)).toEqual([]);
  });

  it("refuses an existing key without replace; overwrites with replace", async () => {
    const { a, b } = await twoPods();
    await vault.set(b.id, "OPENAI_API_KEY", "b-own-value");
    const r = await push(a.id, { id: "p4", key: "OPENAI_API_KEY", to: b.id });
    expect(r).toMatchObject({ ok: false });
    expect(r!.message).toMatch(/already has OPENAI_API_KEY.*--replace/);
    expect(await vault.retrieve(b.id, "OPENAI_API_KEY")).toBe("b-own-value");

    const r2 = await push(a.id, { id: "p5", key: "OPENAI_API_KEY", to: b.id, replace: true });
    expect(r2).toMatchObject({ ok: true });
    expect(r2!.message).toMatch(/replacing its value/);
    expect(await vault.retrieve(b.id, "OPENAI_API_KEY")).toBe(VALUE);
    expect(alerts.at(-1)).toMatchObject({ replaced: true });
  });

  it("refuses pushing to itself, reserved keys, and past the per-minute cap", async () => {
    const { a, b } = await twoPods();
    expect((await push(a.id, { id: "s1", key: "OPENAI_API_KEY", to: a.id }))!.message).toMatch(/none of your other pods/);
    expect((await push(a.id, { id: "s2", key: "PODWAY_GH_CLONE_TOKEN", to: b.id }))!.message).toMatch(/reserved/);
    for (let i = 3; i <= SECRET_PUSH_PER_MIN; i++) await push(a.id, { id: `s${i}`, key: "NOPE", to: b.id });
    const r = await push(a.id, { id: "over", key: "OPENAI_API_KEY", to: b.id });
    expect(r!.message).toMatch(/rate limit/);
    expect(await vault.retrieve(b.id, "OPENAI_API_KEY")).toBeNull();
  });

  it("handles a re-drained line once (at-least-once outbox)", async () => {
    const { a, b } = await twoPods();
    await push(a.id, { id: "p6", key: "OPENAI_API_KEY", to: b.id });
    await push(a.id, { id: "p6", key: "OPENAI_API_KEY", to: b.id });
    expect(results.filter((r) => r.id === "p6")).toHaveLength(1);
    expect(alerts).toHaveLength(1);
  });
});
