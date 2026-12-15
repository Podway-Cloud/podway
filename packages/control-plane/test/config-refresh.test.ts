import { describe, expect, it, beforeEach } from "vitest";
import path from "node:path";
import os from "node:os";
import { promises as fs } from "node:fs";
import { PodService } from "../src/index.js";
import { InMemoryPodStore } from "../src/store.js";
import { MockProvider } from "./mock-provider.js";
import { ControlError } from "../src/types.js";

// Live config-refresh (docs/plans/live-config-refresh.md): refreshPodConfig delivers the current
// env layer to a RUNNING pod via provider.refreshConfig (no recreate) and records a config_refreshed
// event — the software-orchestration contract. The in-pod re-apply is verified on a real pod.

async function envRoot(name: string): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pb-cfgrefresh-"));
  const dir = path.join(root, name);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(
    path.join(dir, "podway.yaml"),
    `apiVersion: podway/v0\nname: ${name}\nbase:\n  image: ubuntu:24.04\n`,
  );
  return root;
}

describe("refreshPodConfig — live config refresh", () => {
  let provider: MockProvider;
  let store: InMemoryPodStore;
  let svc: PodService;

  beforeEach(async () => {
    provider = new MockProvider();
    store = new InMemoryPodStore();
    svc = new PodService(provider, store, { environmentsRoot: await envRoot("plain") });
  });

  async function runningPod(owner = "u1"): Promise<string> {
    const p = await svc.launchPod(owner, "plain", { size: "s" });
    await store.update(p.id, { status: "running" as never, sessionUrl: "wss://mock/session" });
    return p.id;
  }

  it("delivers via provider.refreshConfig and emits config_refreshed", async () => {
    const id = await runningPod();
    const result = await svc.refreshPodConfig("u1", id);

    expect(result.refreshed).toBe(true);
    expect(provider.refreshConfigCalls).toHaveLength(1);
    expect(provider.refreshConfigCalls[0].id).toBe(id);

    const events = await store.listEvents(id);
    const ev = events.find((e) => e.type === "config_refreshed");
    expect(ev).toBeTruthy();
    expect(ev?.meta?.refreshed).toBe(true);
  });

  it("flipping the relentless hold refreshes the running pod's config (codex-first-class)", async () => {
    // Until 2026-10-03 the switch only patched the spec, so the rule + skill files stayed on both agents.
    const id = await runningPod();
    await svc.setAgenticBehavior("u1", id, { hold: true, wake: false });
    expect(provider.refreshConfigCalls).toHaveLength(1);
    await svc.setAgenticBehavior("u1", id, { hold: true, wake: true }); // wake only → no refresh
    expect(provider.refreshConfigCalls).toHaveLength(1);
    await svc.setAgenticBehavior("u1", id, { hold: false, wake: true });
    expect(provider.refreshConfigCalls).toHaveLength(2);
  });

  it("wake schedule + question setting: stored, validated, delivered with the old switches an old pod-agent reads", async () => {
    const id = await runningPod();
    // Never saved → the spec carries only the old switches (the pod-agent keeps the old behaviour).
    await svc.setAgenticBehavior("u1", id, { hold: false, wake: true, autopick: false });
    expect(provider.specPatches.get(id)?.relentless).toEqual({ hold: false, wake: true, autopick: false });
    const schedule = { steps: [20, 60, 240], afterLast: "repeat", days: [1, 2, 3, 4, 5], quiet: { from: "22:00", to: "08:00" }, tz: "Europe/Paris" };
    await svc.setAgenticBehavior("u1", id, { hold: false, wake: true, schedule, questions: { mode: "pick", pickAfterMin: 10, asksAfterMin: 20 } });
    const rec = await store.get(id);
    expect(rec?.relentlessSettings).toEqual({ schedule, questions: { mode: "pick", pickAfterMin: 10, asksAfterMin: 20 } });
    expect(rec?.relentlessAutopick).toBe(true); // "pick" ⇒ autopick, so an old pod-agent still picks
    expect(provider.specPatches.get(id)?.relentless).toEqual({ hold: false, wake: true, autopick: true, schedule, questions: rec?.relentlessSettings?.questions });
    // Garbage is never stored: the saved schedule stays, autopick follows the (valid) new mode.
    await svc.setAgenticBehavior("u1", id, { hold: false, wake: true, schedule: { steps: "x" }, questions: { mode: "wait", pickAfterMin: 10, asksAfterMin: 20 } });
    const after = await store.get(id);
    expect(after?.relentlessSettings?.schedule).toEqual(schedule);
    expect(after?.relentlessAutopick).toBe(false);
  });

  it("surfaces an older-image note (refreshed:false) without throwing", async () => {
    const id = await runningPod();
    provider.refreshConfigResult = { refreshed: false, note: "refresh script not present" };
    const result = await svc.refreshPodConfig("u1", id);
    expect(result.refreshed).toBe(false);
    expect(result.note).toMatch(/not present/);
    const ev = (await store.listEvents(id)).find((e) => e.type === "config_refreshed");
    expect(ev?.meta?.note).toMatch(/not present/);
  });

  it("refuses on a non-running pod", async () => {
    const p = await svc.launchPod("u1", "plain", { size: "s" });
    await store.update(p.id, { status: "suspended" as never });
    await expect(svc.refreshPodConfig("u1", p.id)).rejects.toBeInstanceOf(ControlError);
    expect(provider.refreshConfigCalls).toHaveLength(0);
  });

  it("never crosses tenants", async () => {
    const id = await runningPod("u1");
    await expect(svc.refreshPodConfig("u2", id)).rejects.toBeTruthy();
    expect(provider.refreshConfigCalls).toHaveLength(0);
  });
});
