import { describe, expect, it, beforeEach, vi } from "vitest";
import path from "node:path";
import os from "node:os";
import { promises as fs } from "node:fs";
import { PodService } from "../src/index.js";
import { InMemoryPodStore } from "../src/store.js";
import { MockProvider } from "./mock-provider.js";

async function envRoot(name: string): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pb-resize-"));
  const dir = path.join(root, name);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, "podway.yaml"), `apiVersion: podway/v0\nname: ${name}\nbase:\n  image: ubuntu:24.04\n`);
  return root;
}

/** A resize cold-restarts the pod exactly like an update, so it must (a) ask the agent for
 * a handoff first and (b) leave a note about the new resources for the resumed agent. */
describe("resize: handoff + new-params note", () => {
  let provider: MockProvider;
  let store: InMemoryPodStore;
  let root: string;
  const svc = () => new PodService(provider, store, { environmentsRoot: root });
  const noteWrite = () => provider.execCalls.map((c) => c[c.length - 1] ?? "").find((s) => s.includes("pod-resized.md"));
  const askedHandoff = () => provider.execCalls.some((c) => (c[c.length - 1] ?? "").includes("tmux list-windows"));

  beforeEach(async () => {
    provider = new MockProvider();
    store = new InMemoryPodStore();
    root = await envRoot("plain");
  });

  it("a RUNNING pod's resize requests a handoff and writes a resize note", async () => {
    const s = svc();
    const pod = await s.launchPod("u1", "plain", { size: "s" });
    await s.provisionPending();
    await store.update(pod.id, { status: "running" });

    await s.resizePod("u1", pod.id, "l");

    expect(askedHandoff(), "resize should request a handoff before restarting").toBe(true);
    const note = noteWrite();
    expect(note, "a resize note should be written").toBeTruthy();
    // The note carries the NEW tier's resources.
    expect(note).toContain("Large");
    expect(note).toContain("4 vCPU");
    expect(note).toContain("8 GB RAM");
    // …and it lands in the handoff dir the resume rule reads.
    expect(note).toContain("/.podway/handoff/pod-resized.md");
    expect(provider.resized.at(-1)).toMatchObject({ cpus: 4, memoryGb: 8 });
  });

  it("disk is grow-only: a resize-DOWN keeps the larger disk in the note", async () => {
    const s = svc();
    const pod = await s.launchPod("u1", "plain", { size: "l" }); // diskGb 48
    await s.provisionPending();
    await store.update(pod.id, { status: "running" });

    await s.resizePod("u1", pod.id, "s"); // CPU/RAM shrink, disk stays 48

    const note = noteWrite() ?? "";
    expect(note).toContain("2 vCPU");
    expect(note).toContain("2 GB RAM");
    expect(note).toContain("48 GB disk"); // NOT small's default 12
    expect(provider.resized.at(-1)).toMatchObject({ cpus: 2, memoryGb: 2, diskGb: 48 });
  });

  it("a SUSPENDED pod's resize skips handoff + note (no live agent, no reachable machine)", async () => {
    const s = svc();
    const pod = await s.launchPod("u1", "plain", { size: "s" });
    await s.provisionPending();
    await store.update(pod.id, { status: "suspended" });

    await s.resizePod("u1", pod.id, "l");

    expect(askedHandoff()).toBe(false);
    expect(noteWrite()).toBeUndefined();
    // …but the resize itself still happens.
    expect(provider.resized.at(-1)).toMatchObject({ cpus: 4, memoryGb: 8 });
  });

  it("records the resize as an ordered step log that never goes backwards (honest-pod-progress, 2026-11-04)", async () => {
    const s = svc();
    const pod = await s.launchPod("u1", "plain", { size: "s" });
    await s.provisionPending();
    await store.update(pod.id, { status: "running" });
    const seen: string[] = [];
    const orig = store.update.bind(store);
    store.update = async (id, patch) => {
      if (id === pod.id && typeof patch.updateStage === "string") seen.push(patch.updateStage);
      return orig(id, patch);
    };

    await s.resizePod("u1", pod.id, "l");

    const op = (await store.get(pod.id))!.operation!;
    expect(op).toMatchObject({ kind: "resize", outcome: "ok" });
    expect(op.steps.map((x) => x.key)).toEqual(["handoff", "stop", "resize", "boot", "agent"]);
    // The mock pod has no agent window: the hand-off is recorded as skipped, with the reason.
    expect(op.steps[0]).toMatchObject({ state: "skipped", reason: "Handoff skipped: no agent window was open" });
    // The stage the old surfaces read only moves forward (it used to go stopping → handoff).
    const order = ["handoff", "stop", "resize", "boot", "agent"];
    expect(seen.map((k) => order.indexOf(k))).toEqual([...seen.map((k) => order.indexOf(k))].sort((a, b) => a - b));
    expect(seen[0]).toBe("handoff");
    expect((await store.get(pod.id))!.updatingSince).toBeNull();
  });

  it("an image update's step log starts with the hand-off (it used to write 'starting' first) and ends ok", async () => {
    const s = svc();
    const pod = await s.launchPod("u1", "plain", { size: "s" });
    await s.provisionPending();
    await store.update(pod.id, { status: "running" });
    const firstStage: string[] = [];
    const orig = store.update.bind(store);
    store.update = async (id, patch) => {
      if (id === pod.id && typeof patch.updateStage === "string" && firstStage.length === 0) firstStage.push(patch.updateStage);
      return orig(id, patch);
    };

    await s.startPodImageUpdate("u1", pod.id, "pod-base");
    await vi.waitFor(async () => expect((await store.get(pod.id))!.operation?.outcome).toBe("ok"));

    expect(firstStage[0]).toBe("handoff");
    const op = (await store.get(pod.id))!.operation!;
    expect(op.steps.map((x) => x.key)).toEqual(["handoff", "recreate"]); // the mock reports only "recreating"
  });
});
