import { describe, expect, it, beforeEach } from "vitest";
import path from "node:path";
import os from "node:os";
import { promises as fs } from "node:fs";
import { PodService } from "../src/index.js";
import { InMemoryPodStore } from "../src/store.js";
import { MockProvider } from "./mock-provider.js";

// The PodService side of automatic app updates: which pods the weekly sweep sees, and the owner switch.
async function envRoot(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pb-autoupd-"));
  await fs.mkdir(path.join(root, "kuma"), { recursive: true });
  await fs.writeFile(
    path.join(root, "kuma", "podway.yaml"),
    'apiVersion: podway/v0\nname: kuma\nkind: app\napp:\n  title: "Uptime Kuma"\nbase:\n  image: ubuntu:24.04\n',
  );
  await fs.writeFile(path.join(root, "kuma", "app.manifest"), "APP_PROJECT=kuma\n");
  return root;
}

describe("automatic app updates — PodService", () => {
  let provider: MockProvider;
  let store: InMemoryPodStore;
  let svc: PodService;
  let id: string;

  beforeEach(async () => {
    provider = new MockProvider();
    store = new InMemoryPodStore();
    svc = new PodService(provider, store, { environmentsRoot: await envRoot() });
    id = (await svc.launchPod("u1", "kuma")).id;
    await svc.provisionPending();
    await store.update(id, { status: "running" });
  });

  it("lists a running app pod (on by default), even with Watch app off", async () => {
    await svc.setAppWatch("u1", id, false);
    expect(await svc.listAutoUpdateAppPods()).toEqual([
      expect.objectContaining({ id, app: "Uptime Kuma", checkedAt: null, busy: false }),
    ]);
  });

  it("the owner's switch off removes it; another owner cannot flip it", async () => {
    await expect(svc.setAppAutoUpdate("intruder", id, false)).rejects.toThrow();
    expect(await svc.listAutoUpdateAppPods()).toHaveLength(1);
    await svc.setAppAutoUpdate("u1", id, false);
    expect(await svc.listAutoUpdateAppPods()).toEqual([]);
  });

  it("an update or resize in flight marks it busy; a suspended pod is not listed", async () => {
    await store.update(id, { updatingSince: new Date().toISOString(), maintenanceKind: "resize" });
    expect((await svc.listAutoUpdateAppPods())[0]!.busy).toBe(true);
    await store.update(id, { status: "suspended" });
    expect(await svc.listAutoUpdateAppPods()).toEqual([]);
  });

  it("runs the engine as dev with each argument single-quoted", async () => {
    provider.execCalls = [];
    await svc.appAdmin(id, ["safe-upgrade", "louislam/uptime-kuma:2.0.2", "weekly automatic update"]);
    const cmd = provider.execCalls[0]!;
    expect(cmd.slice(0, 4)).toEqual(["su", "-", "dev", "-c"]);
    expect(cmd[4]).toContain("bin/app-admin.sh 'safe-upgrade' 'louislam/uptime-kuma:2.0.2' 'weekly automatic update'");
  });
});
