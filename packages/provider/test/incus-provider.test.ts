import { describe, expect, it } from "vitest";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveWithConfig, type ResolvedPod } from "@podway/shared";
import {
  IncusProvider,
  refreshSpecPermissions,
  pickPrimaryIpv4,
  incusSizeBytes,
  type IncusConfig,
} from "../src/incus/provider.js";
import { buildInitFiles } from "../src/pod-init.js";
import { loadIncusConfig } from "../src/incus/config.js";
import type { IncusApi, IncusInstance } from "../src/incus/http-client.js";

const exampleDir = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "environments",
  "nextjs-starter",
);

/**
 * IncusProvider against a scripted fake IncusApi (M1 prep — the REST client
 * itself gets verified on the real box in M0; these tests lock the provider's
 * SEMANTICS: idempotent create, upgrade-keeps-volume, destroy ordering).
 */

const CONFIG: IncusConfig = {
  pool: "podbay",
  imageAlias: "pod-base",
  imageDigest: "sha256:testimage",
  region: "hetzner-fsn1",
  agentPort: 8080,
  cpus: 2,
  memoryGb: 4,
  homeVolumeGb: 10,
};

let RESOLVED: ResolvedPod;
// A real resolved environment (same fixture the Fly tests use) — buildInitFiles
// reads deep into it (lifecycle.default, preview, agents…), so no stub survives.
RESOLVED = await resolveWithConfig(exampleDir);

function fakeIncus() {
  let refuseGracefulStop = false;
  // Models a half-dead instance: the graceful stop fails, and by the time the FORCED stop lands the
  // instance is already down, so incus answers "already stopped" instead of stopping it.
  let alreadyStoppedOnForce = false;
  let failCreate: string | null = null;
  let failSnapshot = false; // e.g. the 2026-09-29 "zfs clone … failed" from a broken image
  const instances = new Map<string, IncusInstance>();
  const volumes = new Set<string>();
  const filesystemVolumes = new Set<string>(); // LEGACY 9p/virtiofs homes (pre block-volume pods)
  const volumeSizes = new Map<string, number>();
  const calls: string[] = [];
  const pushed: { path: string; instance: string }[] = [];

  const api = {
    async createInstance(spec: {
      name: string;
      imageAlias: string;
      config: Record<string, string>;
      devices: Record<string, Record<string, string>>;
    }) {
      calls.push(`create:${spec.name}:${spec.imageAlias}`);
      if (instances.has(spec.name)) throw new Error("already exists");
      if (failCreate) throw new Error(failCreate);
      // Real Incus (verified on the box 2026-09-29): an un-shared block volume attaches to ONE instance.
      for (const d of Object.values(spec.devices)) {
        const held = [...instances.values()].some((i) =>
          Object.values(i.devices ?? {}).some((x) => x.source && x.source === d.source),
        );
        if (d.source && held) throw new Error("Cannot add un-shared custom storage block volume to more than one instance");
      }
      instances.set(spec.name, {
        name: spec.name,
        status: "Stopped",
        status_code: 102,
        config: spec.config,
        devices: spec.devices,
      });
    },
    async getInstance(name: string) {
      return instances.get(name) ?? null;
    },
    async listInstances() {
      return [...instances.values()];
    },
    async instanceState(name: string) {
      const i = instances.get(name);
      if (!i) return null;
      return {
        status: i.status,
        network: i.status === "Running"
          ? { enp5s0: { addresses: [{ family: "inet", address: "10.200.0.5", scope: "global" }] } }
          : {},
      };
    },
    async setState(
      name: string,
      action: "start" | "stop" | "restart",
      opts?: { stateful?: boolean; force?: boolean },
    ) {
      calls.push(
        `state:${name}:${action}${opts?.stateful ? ":stateful" : ""}${opts?.force ? ":force" : ""}`,
      );
      // Lets a test model a guest that will not shut down politely.
      if (action === "stop" && !opts?.force && refuseGracefulStop) throw new Error("stop timed out");
      if (action === "stop" && opts?.force && alreadyStoppedOnForce) {
        const inst = instances.get(name);
        if (inst) inst.status = "Stopped";
        throw new Error("The instance is already stopped");
      }
      const i = instances.get(name);
      if (!i) throw new Error("no instance");
      i.status = action === "start" ? "Running" : "Stopped";
    },
    async deleteInstance(name: string) {
      if (instances.get(name)?.status === "Running") throw new Error("The instance is currently running, stop it first");
      calls.push(`delete-instance:${name}`);
      instances.delete(name);
    },
    async renameInstance(name: string, newName: string) {
      calls.push(`rename:${name}:${newName}`);
      const i = instances.get(name);
      if (!i || instances.has(newName)) throw new Error("rename failed");
      instances.delete(name);
      instances.set(newName, { ...i, name: newName });
    },
    async setDevices(name: string, devices: Record<string, Record<string, string>>) {
      calls.push(`set-devices:${name}:${Object.keys(devices).sort().join(",")}`);
      instances.get(name)!.devices = devices;
    },
    async patchInstance(name: string, patch: { config?: Record<string, string> }) {
      const i = instances.get(name)!;
      Object.assign(i.config, patch.config ?? {});
    },
    async pushFile(instance: string, guestPath: string) {
      pushed.push({ instance, path: guestPath });
      calls.push(`push:${guestPath}`);
    },
    async exec(_id: string, command: string[]) {
      calls.push(`exec:${command.join(" ")}`);
      return { exitCode: 0, stdout: "", stderr: "" };
    },
    async createVolume(_pool: string, name: string, sizeGb: number) {
      calls.push(`create-volume:${name}`);
      volumes.add(name);
      volumeSizes.set(name, sizeGb);
    },
    async getVolume(_pool: string, name: string) {
      return volumes.has(name)
        ? {
            name,
            config: { size: `${volumeSizes.get(name) ?? 0}GiB` },
            ...(filesystemVolumes.has(name) ? { content_type: "filesystem" } : {}),
          }
        : null;
    },
    async deleteVolume(_pool: string, name: string) {
      calls.push(`delete-volume:${name}`);
      volumes.delete(name);
    },
    async snapshotVolume(_pool: string, volume: string, snap: string) {
      calls.push(`snap:${volume}:${snap}`);
      if (failSnapshot) throw new Error("snapshot failed");
    },
    async patchVolumeConfig(_pool: string, volume: string, config: Record<string, string>) {
      calls.push(`vol-config:${volume}:${config["snapshots.schedule"]}`);
    },
    async resizeVolume(_pool: string, volume: string, sizeGb: number) {
      calls.push(`resize-volume:${volume}:${sizeGb}`);
      volumeSizes.set(volume, sizeGb);
    },
  } as unknown as IncusApi;

  return {
    api,
    instances,
    volumes,
    filesystemVolumes,
    volumeSizes,
    calls,
    pushed,
    failSnapshot: (v: boolean) => {
      failSnapshot = v;
    },
    failCreate: (msg: string | null) => {
      failCreate = msg;
    },
    alreadyStoppedOnForce: (v: boolean) => {
      alreadyStoppedOnForce = v;
    },
    refuseGracefulStop: (v: boolean) => {
      refuseGracefulStop = v;
    },
  };
}

const input = (id: string) => ({ id, owner: "u1", resolved: RESOLVED });

/** Build a provider whose post-restart health poll resolves instantly — unit
 * tests have no real pod to curl, so agentReady() must be stubbed or the
 * createPod health-wait would time out. */
function mkProvider(f: ReturnType<typeof fakeIncus>): IncusProvider {
  const prov = new IncusProvider(f.api, CONFIG);
  (prov as unknown as { agentReady: () => Promise<boolean> }).agentReady = async () => true;
  return prov;
}

// suspend-archive step 1. The home volume is the user's data: nothing here may ever delete it.
describe("a suspended pod's machine is removed and built again", () => {
  const suspended = async () => {
    const f = fakeIncus();
    const p = mkProvider(f);
    await p.createPod({ ...input("pod-a"), resources: { cpus: 2, memoryGb: 4, diskGb: 20 } });
    await p.sleep("pod-a");
    f.calls.length = 0;
    return { f, p };
  };
  const deleted = (f: ReturnType<typeof fakeIncus>) => f.calls.filter((c) => c.startsWith("delete-"));

  it("dropMachine deletes the instance only; the home volume stays", async () => {
    const { f, p } = await suspended();
    expect(await p.dropMachine("pod-a")).toBe(true);
    expect(deleted(f)).toEqual(["delete-instance:pod-a"]);
    expect(f.volumes.has("pod-a-home")).toBe(true);
    expect(await p.dropMachine("pod-a")).toBe(true); // already gone: same answer, nothing deleted
    expect(deleted(f)).toHaveLength(1);
  });

  it("a machine that is not stopped is never touched", async () => {
    const { f, p } = await suspended();
    for (const status of ["Running", "Frozen", "Error"]) {
      f.instances.get("pod-a")!.status = status;
      expect(await p.dropMachine("pod-a")).toBe(false);
    }
    expect(deleted(f)).toEqual([]);
  });

  it("no home volume, or a home that is not on its own volume → nothing is deleted", async () => {
    const { f, p } = await suspended();
    f.volumes.delete("pod-a-home");
    expect(await p.dropMachine("pod-a")).toBe(false);
    f.volumes.add("pod-a-home");
    const inst = f.instances.get("pod-a")!;
    const home = inst.devices.home!;
    inst.devices = { root: inst.devices.root! }; // the data would be on the root disk
    expect(await p.dropMachine("pod-a")).toBe(false);
    inst.devices = { home: { ...home, source: "other-home" } };
    expect(await p.dropMachine("pod-a")).toBe(false);
    expect(deleted(f)).toEqual([]);
  });

  it("an extra disk, or a second machine left by an update → nothing is deleted", async () => {
    const { f, p } = await suspended();
    const inst = f.instances.get("pod-a")!;
    const devices = inst.devices;
    inst.devices = { ...devices, data: { type: "disk", pool: "podbay", source: "x", path: "/data" } };
    expect(await p.dropMachine("pod-a")).toBe(false);
    inst.devices = devices;
    f.instances.set("pod-a-prev", { ...inst, name: "pod-a-prev" });
    expect(await p.dropMachine("pod-a")).toBe(false);
    expect(deleted(f)).toEqual([]);
  });

  it("rebuildPod builds a machine on the SAME home, snapshots it first, grows it, and restores the spec and secrets", async () => {
    const { f, p } = await suspended();
    await p.dropMachine("pod-a");
    f.calls.length = 0;
    const stages: string[] = [];
    const info = await p.rebuildPod({
      ...input("pod-a"),
      secrets: { MY_KEY: "v" },
      resources: { cpus: 4, memoryGb: 8, diskGb: 40 },
      onStage: (s) => void stages.push(s),
    });
    expect(info.status).toBe("running");
    expect(f.instances.get("pod-a")!.devices.home!.source).toBe("pod-a-home");
    expect(f.calls.some((c) => c.startsWith("create-volume:"))).toBe(false);
    expect(f.calls.findIndex((c) => c.startsWith("snap:pod-a-home:"))).toBeLessThan(f.calls.findIndex((c) => c.startsWith("create:pod-a:")));
    expect(f.volumeSizes.get("pod-a-home")).toBeGreaterThanOrEqual(40);
    const pushed = f.calls.filter((c) => c.startsWith("push:"));
    expect(pushed).toContain("push:/etc/podway/pod-spec.json");
    expect(pushed.some((c) => c.includes("secrets"))).toBe(true);
    expect(stages[0]).toBe("recreating");
    expect(stages).toEqual(["recreating", "starting", "restarting agent"]);
  });

  it("rebuildPod never makes an empty home: a missing volume is an error", async () => {
    const { f, p } = await suspended();
    await p.dropMachine("pod-a");
    f.volumes.delete("pod-a-home");
    await expect(p.rebuildPod(input("pod-a"))).rejects.toThrow(/home volume/);
    expect(f.volumes.size).toBe(0);
    expect(f.instances.size).toBe(0);
  });

  it("a failed rebuild removes the half-made machine, keeps the home, and the next one works", async () => {
    const { f, p } = await suspended();
    await p.dropMachine("pod-a");
    const push = f.api.pushFile;
    f.api.pushFile = async () => { throw new Error("push failed"); };
    await expect(p.rebuildPod(input("pod-a"))).rejects.toThrow();
    expect(f.instances.has("pod-a")).toBe(false);
    expect(f.volumes.has("pod-a-home")).toBe(true);
    expect(f.calls.some((c) => c.startsWith("delete-volume"))).toBe(false);
    f.api.pushFile = push;
    expect((await p.rebuildPod(input("pod-a"))).status).toBe("running");
  });

  it("a machine that vanishes while it is being started (a delete in flight) gets one fresh build", async () => {
    const { f, p } = await suspended();
    const setState = f.api.setState.bind(f.api);
    let first = true;
    f.api.setState = (async (name: string, action: "start" | "stop") => {
      if (first) { first = false; f.instances.delete(name); }
      return setState(name, action);
    }) as typeof f.api.setState;
    expect((await p.rebuildPod(input("pod-a"))).status).toBe("running");
    expect(f.volumes.has("pod-a-home")).toBe(true);
  });

  it("the rebuilt spec carries what the owner changed after launch", async () => {
    const files = await buildInitFiles({ id: "a", owner: "u", resolved: RESOLVED, specPatch: { previewPublic: true, lifecycle: "always-on" } });
    const spec = JSON.parse(Buffer.from(files.find((x) => x.guest_path.endsWith("pod-spec.json"))!.raw_value, "base64").toString());
    expect(spec).toMatchObject({ previewPublic: true, lifecycle: "always-on" });
  });
});

describe("IncusProvider", () => {
  it("creates volume + instance, pushes init files, starts", async () => {
    const f = fakeIncus();
    const p = mkProvider(f);

    const created: string[] = [];
    const info = await p.createPod({ ...input("pod-a"), onMachineCreated: async (m) => void created.push(m) });

    expect(info.status).toBe("running");
    expect(f.volumes.has("pod-a-home")).toBe(true);
    expect(created).toEqual(["pod-a"]); // machineId == instance name
    expect(f.pushed.some((x) => x.path === "/etc/podway/pod-spec.json")).toBe(true);
    expect(f.calls).toContain("state:pod-a:start");
  });

  it("injects init files AFTER the VM is running, then reloads the agent", async () => {
    // The whole bug: Incus drops file pushes to a STOPPED VM, so the pod-spec must
    // land AFTER start (guest agent up), and the agent must be reloaded to read it.
    const f = fakeIncus();
    const p = mkProvider(f);
    await p.createPod(input("pod-a"));

    const started = f.calls.indexOf("state:pod-a:start");
    const firstPush = f.calls.findIndex((c) => c.startsWith("push:"));
    expect(started).toBeGreaterThanOrEqual(0);
    expect(firstPush).toBeGreaterThan(started); // push strictly after start
    expect(f.calls).toContain("exec:systemctl restart podway-agent");
    expect(f.instances.get("pod-a")!.config["user.podway.configured"]).toBe("true");
  });

  it("clears a boot-time seed marker after pushing, BEFORE reloading the agent", async () => {
    // init.sh runs once at boot — before the pushes above exist. Older base images
    // wrote ~/.podway-seeded on that empty pass, so the reload said "already seeded"
    // and the env's .claude layer (skills + rules) never landed: the byo-project
    // dogfood agent reported /codebase-onboarding "not registered" (2026-07-23).
    const f = fakeIncus();
    const p = mkProvider(f);
    await p.createPod(input("pod-a"));

    const lastPush = f.calls.map((c) => c.startsWith("push:")).lastIndexOf(true);
    const cleared = f.calls.indexOf("exec:rm -f /home/dev/.podway-seeded");
    const reload = f.calls.indexOf("exec:systemctl restart podway-agent");
    expect(cleared).toBeGreaterThan(lastPush); // marker dropped after the files land
    expect(reload).toBeGreaterThan(cleared); // …and before init.sh re-runs
  });

  it("createPod is idempotent — a retry adopts, never builds a second machine or reconfigures", async () => {
    const f = fakeIncus();
    const p = mkProvider(f);
    await p.createPod(input("pod-a"));
    const createsBefore = f.calls.filter((c) => c.startsWith("create:")).length;
    const pushesBefore = f.calls.filter((c) => c.startsWith("push:")).length;

    await p.createPod(input("pod-a")); // the retry

    expect(f.calls.filter((c) => c.startsWith("create:")).length).toBe(createsBefore); // no new create
    expect(f.calls.filter((c) => c.startsWith("push:")).length).toBe(pushesBefore); // no re-push (marker)
    expect(f.instances.size).toBe(1);
  });

  it("sleep is a PLAIN stop (suspend verb; data on the volume persists) and wake cold-boots", async () => {
    const f = fakeIncus();
    const p = mkProvider(f);
    await p.createPod(input("pod-a"));

    const slept = await p.sleep("pod-a");
    expect(slept.status).toBe("suspended");
    // NOT stateful — a filesystem home volume is incompatible with stateful stop
    // (verified on the box), and cold-restore + `claude --continue` is the model.
    expect(f.calls).toContain("state:pod-a:stop");
    expect(f.calls).not.toContain("state:pod-a:stop:stateful");

    const woke = await p.wake("pod-a");
    expect(woke.status).toBe("running");
  });

  it("updateImage recreates the instance but NEVER touches the home volume", async () => {
    const f = fakeIncus();
    const p = mkProvider(f);
    await p.createPod(input("pod-a"));

    const info = await p.updateImage("pod-a", "pod-base-v2");

    // Old VM parked (never deleted first), new one created, parked copy removed only after success.
    const order = ["rename:pod-a:pod-a-prev", "create:pod-a:pod-base-v2", "delete-instance:pod-a-prev"];
    expect(order.map((c) => f.calls.indexOf(c)).every((i, k, a) => i >= 0 && (k === 0 || i > a[k - 1]!))).toBe(true);
    expect(f.calls).not.toContain("delete-instance:pod-a");
    expect(f.instances.has("pod-a-prev")).toBe(false);
    expect(f.calls.filter((c) => c.startsWith("delete-volume:"))).toEqual([]); // volume untouched
    expect(f.volumes.has("pod-a-home")).toBe(true);
    expect(info.status).toBe("running"); // was running → restarted
    // keepAwake + owner survive the recreation
    expect(f.instances.get("pod-a")!.config["user.podway.owner"]).toBe("u1");
  });

  describe("root disk: explicit 20 GiB, kept across update, never shrunk", () => {
    it("createPod gives the root device an explicit size (not the profile's 10 GiB)", async () => {
      const f = fakeIncus();
      await mkProvider(f).createPod(input("pod-a"));
      expect(f.instances.get("pod-a")!.devices.root).toEqual({ type: "disk", path: "/", pool: "podbay", size: "20GiB" });
    });

    it("an update of a profile-root (10 GiB) pod recreates it at 20 GiB", async () => {
      const f = fakeIncus();
      const p = mkProvider(f);
      await p.createPod(input("pod-a"));
      delete f.instances.get("pod-a")!.devices.root; // a pre-change pod: root inherited from the profile
      await p.updateImage("pod-a", "pod-base-v2");
      expect(f.instances.get("pod-a")!.devices.root?.size).toBe("20GiB");
    });

    it("an update keeps a root that was already grown past the default", async () => {
      const f = fakeIncus();
      const p = mkProvider(f);
      await p.createPod(input("pod-a"));
      f.instances.get("pod-a")!.devices.root!.size = "40GiB"; // manual `device override … size=40GiB`
      await p.updateImage("pod-a", "pod-base-v2");
      expect(f.instances.get("pod-a")!.devices.root?.size).toBe("40GiB");
    });

    it("rootDiskGb from config wins over the default; a smaller current root is raised to it", async () => {
      const f = fakeIncus();
      const p = new IncusProvider(f.api, { ...CONFIG, rootDiskGb: 30 });
      (p as unknown as { agentReady: () => Promise<boolean> }).agentReady = async () => true;
      await p.createPod(input("pod-a"));
      f.instances.get("pod-a")!.devices.root!.size = "21474836480"; // 20 GiB in bytes
      await p.updateImage("pod-a", "pod-base-v2");
      expect(f.instances.get("pod-a")!.devices.root?.size).toBe("30GiB");
    });

    it("incusSizeBytes reads Incus size strings", () => {
      expect(incusSizeBytes("20GiB")).toBe(20 * 1024 ** 3);
      expect(incusSizeBytes("10GB")).toBe(10e9);
      expect(incusSizeBytes("21474836480")).toBe(20 * 1024 ** 3);
      expect(incusSizeBytes(undefined)).toBe(0);
      expect(incusSizeBytes("lots")).toBe(0);
    });

    it("loadIncusConfig: PODWAY_INCUS_POD_ROOT_GB, default 20, floor 10", () => {
      const env = { PODWAY_INCUS_URL: "x" };
      expect(loadIncusConfig(env).rootDiskGb).toBe(20);
      expect(loadIncusConfig({ ...env, PODWAY_INCUS_POD_ROOT_GB: "32" }).rootDiskGb).toBe(32);
      expect(loadIncusConfig({ ...env, PODWAY_INCUS_POD_ROOT_GB: "5" }).rootDiskGb).toBe(10);
      expect(loadIncusConfig({ ...env, PODWAY_INCUS_POD_ROOT_GB: "junk" }).rootDiskGb).toBe(20);
    });
  });

  describe("an update can NEVER leave a pod gone (outage 2026-09-29)", () => {
    it("create fails on a broken image → the old VM comes back, running, with its home volume", async () => {
      const f = fakeIncus();
      const p = mkProvider(f);
      await p.createPod(input("pod-a"));
      const before = f.instances.get("pod-a")!;
      f.failCreate("zfs clone … dataset does not exist");
      await expect(p.updateImage("pod-a", "pod-base-v2")).rejects.toThrow(/restored on its previous image/);
      const after = f.instances.get("pod-a")!;
      expect(after).toBeDefined();
      expect(after.status).toBe("Running");
      expect(after.devices.home?.source).toBe("pod-a-home");
      expect(after.config["user.podway.owner"]).toBe(before.config["user.podway.owner"]);
      expect(f.instances.has("pod-a-prev")).toBe(false);
      expect(f.volumes.has("pod-a-home")).toBe(true);
    });

    it("snapshots the home volume BEFORE stopping, and a failed snapshot changes nothing", async () => {
      const f = fakeIncus();
      const p = mkProvider(f);
      await p.createPod(input("pod-a"));
      await p.updateImage("pod-a", "pod-base-v2");
      const snap = f.calls.findIndex((c) => c.startsWith("snap:pod-a-home:pre-update-"));
      const stop = f.calls.findIndex((c) => c.startsWith("state:pod-a:stop"));
      expect(snap).toBeGreaterThanOrEqual(0);
      expect(snap).toBeLessThan(stop);
      expect(f.calls).toContain("vol-config:pod-a-home:@daily");

      f.failSnapshot(true);
      const before = f.calls.length;
      await expect(p.updateImage("pod-a", "pod-base-v3")).rejects.toThrow(/nothing was changed/);
      expect(f.calls.slice(before).some((c) => c.startsWith("state:") || c.startsWith("rename:"))).toBe(false);
      expect(f.instances.get("pod-a")!.status).toBe("Running");
    });

    it("a crash that left ONLY <id>-prev is healed by the next update, not answered 'not found'", async () => {
      const f = fakeIncus();
      const p = mkProvider(f);
      await p.createPod(input("pod-a"));
      // Simulate the crash window: parked + home detached, new VM never created.
      const i = f.instances.get("pod-a")!;
      f.instances.delete("pod-a");
      const { home: _h, ...rest } = i.devices;
      f.instances.set("pod-a-prev", { ...i, name: "pod-a-prev", status: "Stopped", devices: rest });
      await p.updateImage("pod-a", "pod-base-v2");
      expect(f.instances.get("pod-a")?.devices.home?.source).toBe("pod-a-home");
      expect(f.instances.has("pod-a-prev")).toBe(false);
    });
  });

  it("updateImage delivers the CURRENT .claude layer and clears the seed marker", async () => {
    // The recreate wipes /etc/podway/claude (ephemeral rootfs) while the home volume
    // keeps ~/.podway-seeded — so before this behavior, an update NEVER refreshed
    // skills/rules and a skill shipped after pod-creation was unreachable by update
    // (found live 2026-07-28). The provider must push the fresh layer, clear the
    // marker, and restart the agent so init.sh re-seeds.
    const f = fakeIncus();
    // preservedSpec is read via `cat pod-spec.json` — return one so the re-push
    // branch (where the layer delivery lives) actually runs.
    const origExec = f.api.exec.bind(f.api);
    f.api.exec = async (id: string, command: string[]) => {
      if (command.join(" ").includes("cat /etc/podway/pod-spec.json")) {
        f.calls.push("exec:cat-spec");
        return { exitCode: 0, stdout: '{"podId":"pod-a"}', stderr: "" };
      }
      return origExec(id, command);
    };
    const p = mkProvider(f);
    await p.createPod(input("pod-a"));
    f.pushed.length = 0; // only count update-time pushes

    await p.updateImage("pod-a", "pod-base-v2", undefined, {
      claudeFiles: [
        {
          guest_path: "/etc/podway/claude/skills/handoff/SKILL.md",
          raw_value: Buffer.from("skill").toString("base64"),
        },
        {
          guest_path: "/etc/podway/claude/rules/resume-from-handoff.md",
          raw_value: Buffer.from("rule").toString("base64"),
        },
      ],
    });

    const updatePushes = f.pushed.map((x) => x.path);
    expect(updatePushes).toContain("/etc/podway/pod-spec.json");
    expect(updatePushes).toContain("/etc/podway/claude/skills/handoff/SKILL.md");
    expect(updatePushes).toContain("/etc/podway/claude/rules/resume-from-handoff.md");
    // parent dirs are created (Incus push 404s into a missing dir)
    expect(f.calls.some((c) => c.startsWith("exec:mkdir -p /etc/podway/claude/"))).toBe(true);
    // the volume's seed marker is cleared so init.sh re-seeds on the restart…
    const rmIdx = f.calls.indexOf("exec:rm -f /home/dev/.podway-seeded");
    expect(rmIdx).toBeGreaterThan(-1);
    // …and the agent restart comes AFTER the marker clear (ordering is the fix)
    const restartIdx = f.calls.lastIndexOf("exec:systemctl restart podway-agent");
    expect(restartIdx).toBeGreaterThan(rmIdx);
  });

  it("updateImage without claudeFiles behaves exactly as before (no layer push, no marker clear)", async () => {
    const f = fakeIncus();
    const origExec = f.api.exec.bind(f.api);
    f.api.exec = async (id: string, command: string[]) => {
      if (command.join(" ").includes("cat /etc/podway/pod-spec.json")) {
        return { exitCode: 0, stdout: '{"podId":"pod-a"}', stderr: "" };
      }
      return origExec(id, command);
    };
    const p = mkProvider(f);
    await p.createPod(input("pod-a"));
    const markerClearsBefore = f.calls.filter((c) => c.includes("rm -f /home/dev/.podway-seeded")).length;
    f.pushed.length = 0; // only count update-time pushes

    await p.updateImage("pod-a", "pod-base-v2");

    const markerClearsAfter = f.calls.filter((c) => c.includes("rm -f /home/dev/.podway-seeded")).length;
    expect(markerClearsAfter).toBe(markerClearsBefore); // createPod's clear only — update added none
    // only the preserved pod-spec is re-pushed; no claude-layer files
    expect(f.pushed.map((x) => x.path)).toEqual(["/etc/podway/pod-spec.json"]);
  });

  it("destroy removes instance THEN volume; getPod on gone id reports gone", async () => {
    const f = fakeIncus();
    const p = mkProvider(f);
    await p.createPod(input("pod-a"));

    await p.destroy("pod-a");

    const iDel = f.calls.indexOf("delete-instance:pod-a");
    const vDel = f.calls.indexOf("delete-volume:pod-a-home");
    expect(iDel).toBeGreaterThanOrEqual(0);
    expect(vDel).toBeGreaterThan(iDel); // volume strictly after instance
    expect((await p.getPod("pod-a")).status).toBe("gone");
  });

  it("createPod honors a per-pod tier (limits + volume size) over the config defaults", async () => {
    const f = fakeIncus();
    const p = mkProvider(f);
    await p.createPod({ ...input("pod-a"), resources: { cpus: 8, memoryGb: 16, diskGb: 40 } });
    expect(f.calls).toContain("create-volume:pod-a-home");
    expect(f.volumeSizes.get("pod-a-home")).toBe(44); // 40 disk + 4 swap reserve (min(RAM 16, 4)), on top of quota
    const inst = f.instances.get("pod-a")!;
    expect(inst.config["limits.cpu"]).toBe("8");
    expect(inst.config["limits.memory"]).toBe("16GiB");
  });

  it("resize suspends, patches CPU/RAM, grows the volume, then restarts a running pod", async () => {
    const f = fakeIncus();
    const p = mkProvider(f);
    await p.createPod(input("pod-a")); // ends Running

    const info = await p.resize("pod-a", { cpus: 8, memoryGb: 16, diskGb: 40 });

    expect(f.calls).toContain("state:pod-a:stop"); // brief suspend
    expect(f.calls).toContain("resize-volume:pod-a-home:44"); // 40 disk + 4 swap reserve, on top of quota
    expect(f.calls).toContain("state:pod-a:start"); // was running → back up
    const inst = f.instances.get("pod-a")!;
    expect(inst.config["limits.cpu"]).toBe("8");
    expect(inst.config["limits.memory"]).toBe("16GiB");
    expect(info.status).toBe("running");
  });

  it("resize reports its stages in order and returns only once the agent is ready (honest-pod-progress)", async () => {
    const f = fakeIncus();
    const p = mkProvider(f);
    await p.createPod(input("pod-a"));
    let checks = 0;
    (p as unknown as { agentReady: () => Promise<boolean> }).agentReady = async () => ++checks >= 2; // ready on the 2nd poll
    const stages: string[] = [];
    await p.resize("pod-a", { cpus: 8, memoryGb: 16, diskGb: 40 }, (s) => stages.push(s));
    expect(stages).toEqual(["stopping", "resizing", "starting", "waiting for agent"]);
    expect(checks).toBeGreaterThanOrEqual(2); // it waited for the agent instead of returning after `start`
  });

  describe("guest memory: private + mergeable RAM for block homes, free-page reporting always", () => {
    const BALLOON = '[device "qemu_balloon"]\nfree-page-reporting = "on"\n';
    const PRIVATE =
      '[object "mem0"]\nqom-type = "memory-backend-ram"\nshare = "off"\nmerge = "on"\n\n' + BALLOON;
    it("create, resize and updateImage give a block-home pod anonymous mergeable RAM", async () => {
      const f = fakeIncus();
      const p = mkProvider(f);
      await p.createPod(input("pod-a"));
      expect(f.instances.get("pod-a")!.config["raw.qemu.conf"]).toBe(PRIVATE);
      await p.resize("pod-a", { cpus: 2, memoryGb: 4, diskGb: 20 });
      expect(f.instances.get("pod-a")!.config["raw.qemu.conf"]).toBe(PRIVATE);
      await p.updateImage("pod-a", "pod-base-v2");
      expect(f.instances.get("pod-a")!.config["raw.qemu.conf"]).toBe(PRIVATE);
    });
    it("never a memfd with share=off (it doubled pod memory, 2026-09-27)", async () => {
      const f = fakeIncus();
      const p = mkProvider(f);
      await p.createPod(input("pod-a"));
      f.instances.get("pod-a")!.config["raw.qemu.conf"] = '[object "mem0"]\nshare = "off"\n';
      await p.resize("pod-a", { cpus: 2, memoryGb: 4, diskGb: 20 });
      expect(f.instances.get("pod-a")!.config["raw.qemu.conf"]).toBe(PRIVATE);
    });
    it("a legacy filesystem home keeps the default backing (its share needs shared memory)", async () => {
      const f = fakeIncus();
      const p = mkProvider(f);
      await p.createPod(input("pod-a"));
      f.filesystemVolumes.add("pod-a-home");
      await p.resize("pod-a", { cpus: 2, memoryGb: 4, diskGb: 20 });
      expect(f.instances.get("pod-a")!.config["raw.qemu.conf"]).toBe(BALLOON);
    });
  });

  it("adds the swap reserve on top of the disk quota, and keeps the volume grow-only", async () => {
    const f = fakeIncus();
    const p = mkProvider(f);
    // Mini: 12 disk + min(RAM 1, 4) = 1 swap → 13 GiB volume (user still gets 12 usable).
    await p.createPod({ ...input("mini"), resources: { cpus: 1, memoryGb: 1, diskGb: 12 } });
    expect(f.volumeSizes.get("mini-home")).toBe(13);
    // XL: 180 disk + 4 swap → 184.
    await p.createPod({ ...input("xl"), resources: { cpus: 6, memoryGb: 16, diskGb: 180 } });
    expect(f.volumeSizes.get("xl-home")).toBe(184);
    // Resize XL down to 1 GB RAM (disk stays high-water 180): want = 180 + 1 = 181, but a block
    // volume can't shrink — grow-only keeps it at 184.
    await p.resize("xl", { cpus: 1, memoryGb: 1, diskGb: 180 });
    expect(f.calls).toContain("resize-volume:xl-home:184");
    expect(f.volumeSizes.get("xl-home")).toBe(184);
    // Resize the disk up: 200 + 4 = 204.
    await p.resize("xl", { cpus: 6, memoryGb: 16, diskGb: 200 });
    expect(f.volumeSizes.get("xl-home")).toBe(204);
  });

  it("podAddress resolves the bridge IPv4 for a running pod", async () => {
    const f = fakeIncus();
    const p = mkProvider(f);
    await p.createPod(input("pod-a"));
    expect(await p.podAddress("pod-a", 3000)).toBe("http://10.200.0.5:3000");
  });

  it("podAddress caches the IP briefly instead of fetching Incus state per preview request", async () => {
    const f = fakeIncus();
    const p = mkProvider(f);
    await p.createPod(input("pod-c"));
    let fetches = 0;
    const orig = f.api.instanceState.bind(f.api);
    f.api.instanceState = async (...a: Parameters<typeof orig>) => (fetches++, orig(...a));
    for (let i = 0; i < 5; i++) expect(await p.podAddress("pod-c", 3000)).toBe("http://10.200.0.5:3000");
    expect(fetches).toBe(1);
  });

  it("podAddress keeps serving the last known IP while Incus hangs (2026-12-11 outage)", async () => {
    // Every /state call hung for ~20 min; the preview awaited the refresh, so every preview went dark.
    const f = fakeIncus();
    const p = mkProvider(f);
    await p.createPod(input("pod-h"));
    expect(await p.podAddress("pod-h", 3000)).toBe("http://10.200.0.5:3000");
    let fetches = 0;
    f.api.instanceState = () => (fetches++, new Promise(() => {})); // never answers
    const realNow = Date.now;
    Date.now = () => realNow() + 60_000; // past the TTL
    try {
      const got = await Promise.race([
        Promise.all([1, 2, 3].map(() => p.podAddress("pod-h", 3000))),
        new Promise((r) => setTimeout(() => r("hung"), 500)),
      ]);
      expect(got).toEqual(["http://10.200.0.5:3000", "http://10.200.0.5:3000", "http://10.200.0.5:3000"]);
      expect(fetches).toBe(1); // one refresh in flight per pod, not one per request
    } finally {
      Date.now = realNow;
    }
  });

  it("podAddress drops the cached IP once Incus says the pod has no address", async () => {
    const f = fakeIncus();
    const p = mkProvider(f);
    await p.createPod(input("pod-s"));
    await p.podAddress("pod-s", 3000);
    f.api.instanceState = async () => null; // stopped / gone
    const realNow = Date.now;
    Date.now = () => realNow() + 60_000;
    try {
      expect(await p.podAddress("pod-s", 3000)).toBe("http://10.200.0.5:3000"); // stale, refresh starts
      await new Promise((r) => setTimeout(r, 0));
      await expect(p.podAddress("pod-s", 3000)).rejects.toThrow(/no address/);
    } finally {
      Date.now = realNow;
    }
  });

  it("updating a pod flushes and shuts the guest down CLEANLY, never power-cutting it", async () => {
    // An owner's pod came back from an update with 20 of 23 node_modules/.bin shims
    // at ZERO BYTES, timestamped minutes earlier (2026-07-29). Cause: the update
    // stopped the VM with force, which for a VM is a power cut — ext4 keeps the
    // metadata of recently written files and loses their data. We promise files
    // survive an update, so this path may not cut power while data is unflushed.
    const f = fakeIncus();
    const p = mkProvider(f);
    await p.createPod(input("pod-u"));
    f.calls.length = 0;

    await p.updateImage("pod-u", "pod-base", { resolved: RESOLVED, owner: "u1" });

    const stops = f.calls.filter((c) => c.startsWith("state:pod-u:stop"));
    expect(stops, "update must not force-stop a healthy pod").toEqual(["state:pod-u:stop"]);
    // …and the flush must come BEFORE the stop, or it protects nothing.
    expect(f.calls.indexOf("exec:sync")).toBeGreaterThanOrEqual(0);
    expect(f.calls.indexOf("exec:sync")).toBeLessThan(f.calls.indexOf("state:pod-u:stop"));
  });

  it("still stops a pod that refuses to shut down — after the flush", async () => {
    // A wedged guest must not block an update forever. Force stays as the FALLBACK,
    // by which point the sync has already narrowed the damage window.
    const f = fakeIncus();
    const p = mkProvider(f);
    await p.createPod(input("pod-w"));
    f.calls.length = 0;
    f.refuseGracefulStop(true);

    await p.updateImage("pod-w", "pod-base", { resolved: RESOLVED, owner: "u1" });

    expect(f.calls.filter((c) => c.startsWith("state:pod-w:stop"))).toEqual([
      "state:pod-w:stop",
      "state:pod-w:stop:force",
    ]);
  });

  it("an instance that is ALREADY stopped does not fail the update", async () => {
    // The half-dead case, and the reason this test exists: the graceful stop fails (the guest's
    // monitor socket is gone), and by the time the forced stop lands the instance is already down,
    // so incus answers "The instance is already stopped". That is the state we WANTED — rethrowing
    // it aborted the update and left the owner's pod powered OFF with nothing to turn it back on
    // (life-architect, 2026-09-06). The update must complete.
    const f = fakeIncus();
    const p = mkProvider(f);
    await p.createPod(input("pod-z"));
    f.calls.length = 0;
    f.refuseGracefulStop(true);
    f.alreadyStoppedOnForce(true);

    await expect(
      p.updateImage("pod-z", "pod-base", { resolved: RESOLVED, owner: "u1" }),
    ).resolves.toBeDefined();

    // It still TRIED both stops — the tolerance is about the outcome, not about skipping the work.
    expect(f.calls.filter((c) => c.startsWith("state:pod-z:stop"))).toEqual([
      "state:pod-z:stop",
      "state:pod-z:stop:force",
    ]);
  });

  it("resize stops cleanly too — it is the same power cut on the same volume", async () => {
    const f = fakeIncus();
    const p = mkProvider(f);
    await p.createPod(input("pod-r"));
    f.calls.length = 0;

    await p.resize("pod-r", { cpus: 4, memoryGb: 8, diskGb: 20 });

    expect(f.calls.filter((c) => c.startsWith("state:pod-r:stop"))).toEqual(["state:pod-r:stop"]);
  });
});
describe("refreshSpecPermissions", () => {
  it("PODWAY_AGENTS_ON_CONNECT=0 on the control plane reaches an existing pod's spec, and unsetting it does too", () => {
    try {
      process.env.PODWAY_AGENTS_ON_CONNECT = "0";
      const off = refreshSpecPermissions("{}", undefined);
      expect(JSON.parse(off)).toEqual({ agentsOnConnect: false });
      delete process.env.PODWAY_AGENTS_ON_CONNECT;
      expect(JSON.parse(refreshSpecPermissions(off, undefined))).toEqual({});
    } finally {
      delete process.env.PODWAY_AGENTS_ON_CONNECT;
    }
  });

  it("re-syncs the relentless switch from the DB (the spec is otherwise preserved verbatim)", () => {
    // podway dev, 2026-10-06: dashboard ON, but the pod kept the pre-update spec's hold:false — so the
    // gate stripped the rules and the owner's switch silently did nothing.
    const stale = JSON.stringify({ slug: "p1", relentless: { hold: false, wake: false } });
    const out = JSON.parse(refreshSpecPermissions(stale, undefined, undefined, undefined, { hold: true, wake: false }));
    expect(out.relentless).toEqual({ hold: true, wake: false });
    expect(refreshSpecPermissions(stale, undefined)).toBe(stale); // not passed ⇒ untouched
  });
  const stale = JSON.stringify({
    slug: "dual-bear-fb14",
    envName: "byo-project",
    permissions: { preset: "guarded-open", mode: "acceptEdits", rules: { ask: ["Bash(git push*)"] } },
    other: { nodeModules: "/x", kickoff: "do stuff" },
  });
  const fresh = { preset: "guarded-open", mode: "acceptEdits", rules: { ask: [], deny: ["Bash(git push --force*)"] } };

  it("replaces ONLY permissions, preserving every other field", () => {
    const out = JSON.parse(refreshSpecPermissions(stale, fresh));
    expect(out.permissions.rules.ask).toEqual([]); // the frozen git-push prompt is gone
    expect(out.permissions.rules.deny).toContain("Bash(git push --force*)");
    expect(out.other).toEqual({ nodeModules: "/x", kickoff: "do stuff" }); // untouched
    expect(out.slug).toBe("dual-bear-fb14");
  });
  it("returns the spec unchanged when permissions is nullish (never break an update)", () => {
    expect(refreshSpecPermissions(stale, undefined)).toBe(stale);
    expect(refreshSpecPermissions(stale, null)).toBe(stale);
  });
  it("returns an unparseable spec unchanged", () => {
    expect(refreshSpecPermissions("{not json", fresh)).toBe("{not json");
  });

  // agentAuth: the drift that survived EVERY update, because the spec is preserved verbatim.
  //
  // t3tt carried "subscription" while the DB and the dashboard both said "setup-token". Claude
  // therefore took the subscription boot path, found no credentials file, and parked on a /login
  // screen — with a perfectly valid CLAUDE_CODE_OAUTH_TOKEN already sitting in its secrets.env.
  // Every update faithfully carried the wrong value forward (owner report, 2026-09-07).
  it("refreshes a DRIFTED agentAuth from the pod record", () => {
    const drifted = JSON.stringify({ slug: "t3tt", agentAuth: "subscription", other: { keep: 1 } });
    const out = JSON.parse(refreshSpecPermissions(drifted, undefined, undefined, "setup-token"));
    expect(out.agentAuth).toBe("setup-token");
    expect(out.other).toEqual({ keep: 1 }); // nothing else disturbed
  });

  it("leaves agentAuth alone when the caller passes none", () => {
    // A live config-refresh passes no agentAuth; it must never blank the pod's mode.
    const spec = JSON.stringify({ agentAuth: "setup-token" });
    expect(JSON.parse(refreshSpecPermissions(spec, undefined, undefined, undefined)).agentAuth).toBe("setup-token");
    expect(JSON.parse(refreshSpecPermissions(spec, undefined, undefined, null)).agentAuth).toBe("setup-token");
  });

  it("is a no-op when the spec already agrees", () => {
    const spec = JSON.stringify({ agentAuth: "setup-token" });
    expect(refreshSpecPermissions(spec, undefined, undefined, "setup-token")).toBe(spec);
  });

  // cockpitUrl's ORIGIN. The dashboard moved to podway.io; previews and the gateway stayed on
  // podway.cloud. A spec is preserved verbatim, so 9 of 15 pods still handed their owner a
  // podway.cloud cockpit link, and the 6 with NO cockpitUrl had the on-pod CLI derive the same
  // wrong host by stripping the preview label. It only looked fine because the podway.cloud apex
  // redirects (owner: "This is invalid", 2026-09-07).
  it("rehomes a cockpitUrl left on the old domain", () => {
    process.env.PODWAY_APP_ORIGIN = "https://podway.io";
    const stale = JSON.stringify({ slug: "p1", cockpitUrl: "https://podway.cloud/dashboard/pods/p1" });
    const out = JSON.parse(refreshSpecPermissions(stale, undefined));
    expect(out.cockpitUrl).toBe("https://podway.io/dashboard/pods/p1");
  });

  it("ADDS a cockpitUrl when the spec predates the field", () => {
    process.env.PODWAY_APP_ORIGIN = "https://podway.io";
    const old = JSON.stringify({ slug: "p2", previewUrl: "https://p2.preview.podway.cloud" });
    const out = JSON.parse(refreshSpecPermissions(old, undefined));
    expect(out.cockpitUrl).toBe("https://podway.io/dashboard/pods/p2");
    // and carries the origin, so the on-pod CLI never guesses it from an infrastructure host
    expect(out.appOrigin).toBe("https://podway.io");
  });

  it("leaves the spec alone when no app origin is configured (local/dev)", () => {
    delete process.env.PODWAY_APP_ORIGIN;
    delete process.env.PODWAY_PREVIEW_BASE;
    const spec = JSON.stringify({ slug: "p3", cockpitUrl: "https://elsewhere.test/dashboard/pods/p3" });
    expect(refreshSpecPermissions(spec, undefined)).toBe(spec);
  });

  it("re-stamps a previewUrl left on the OLD preview domain onto the current base", () => {
    const prev = process.env.PODWAY_PREVIEW_BASE;
    process.env.PODWAY_PREVIEW_BASE = "podway.site";
    try {
      // Pod created before the preview-domain move — its stamped previewUrl is the dead host.
      const stale = JSON.stringify({ slug: "p4", previewUrl: "https://p4.preview.podway.cloud" });
      const out = JSON.parse(refreshSpecPermissions(stale, undefined));
      expect(out.previewUrl).toBe("https://p4.podway.site"); // was preview.podway.cloud before the heal
    } finally {
      if (prev === undefined) delete process.env.PODWAY_PREVIEW_BASE;
      else process.env.PODWAY_PREVIEW_BASE = prev;
    }
  });

  it("does NOT invent a previewUrl for a pod that never had one", () => {
    const prev = process.env.PODWAY_PREVIEW_BASE;
    process.env.PODWAY_PREVIEW_BASE = "podway.site";
    try {
      const spec = JSON.stringify({ slug: "p5" }); // no previewUrl (a no-preview pod)
      const out = JSON.parse(refreshSpecPermissions(spec, undefined));
      expect(out.previewUrl).toBeUndefined();
    } finally {
      if (prev === undefined) delete process.env.PODWAY_PREVIEW_BASE;
      else process.env.PODWAY_PREVIEW_BASE = prev;
    }
  });

  // A dashboard rename updates the DB but the on-pod spec is preserved verbatim across an update, so
  // the greeter re-applied the STALE podName as the Claude-app session title on every fresh session —
  // reverting the user's rename after each update (owner report 2026-08-30). Refresh it from the DB.
  it("refreshes podName from the current pod record", () => {
    const named = JSON.stringify({ slug: "x", podName: "first10", other: 1 });
    const out = JSON.parse(refreshSpecPermissions(named, undefined, "podway first10"));
    expect(out.podName).toBe("podway first10");
    expect(out.other).toBe(1); // everything else preserved
  });
  it("leaves podName untouched when no name is passed (e.g. live config-refresh)", () => {
    const named = JSON.stringify({ podName: "first10" });
    expect(refreshSpecPermissions(named, undefined)).toBe(named); // unchanged
  });
  it("clears podName when the name is null (dashboard name removed → greeter falls back to slug)", () => {
    const named = JSON.stringify({ podName: "first10" });
    const out = JSON.parse(refreshSpecPermissions(named, undefined, null));
    expect(out.podName).toBeNull();
  });

  // buildInitFiles wrote `<origin>/pods/<slug>` — the bare web TERMINAL — as cockpitUrl for every
  // pod on every provider until 2026-08-27. Fixing the builder only helps NEW pods, because
  // updateImage preserves the spec verbatim (the very reason this function exists). Heal it here so
  // an existing pod picks up the right link on its next update.
  const withBadUrl = (extra: Record<string, unknown> = {}) =>
    JSON.stringify({
      slug: "partial-canidae-a766",
      cockpitUrl: "https://podway.cloud/pods/partial-canidae-a766",
      other: { kickoff: "do stuff" },
      ...extra,
    });

  it("heals a cockpitUrl that points at the terminal, preserving everything else", () => {
    const out = JSON.parse(refreshSpecPermissions(withBadUrl(), fresh));
    expect(out.cockpitUrl).toBe("https://podway.cloud/dashboard/pods/partial-canidae-a766");
    expect(out.other).toEqual({ kickoff: "do stuff" });
    expect(out.slug).toBe("partial-canidae-a766");
  });

  it("heals the url even when permissions are nullish — the update is the only chance to fix it", () => {
    const out = JSON.parse(refreshSpecPermissions(withBadUrl(), undefined));
    expect(out.cockpitUrl).toBe("https://podway.cloud/dashboard/pods/partial-canidae-a766");
  });

  it("leaves an ALREADY-correct cockpitUrl exactly as it is (no double-prefixing)", () => {
    const good = JSON.stringify({ cockpitUrl: "https://podway.cloud/dashboard/pods/x" });
    expect(refreshSpecPermissions(good, undefined)).toBe(good);
    expect(JSON.parse(refreshSpecPermissions(good, fresh)).cockpitUrl).toBe(
      "https://podway.cloud/dashboard/pods/x",
    );
  });

  it("does not touch an absent url, or a shape it does not recognise", () => {
    const noUrl = JSON.stringify({ slug: "x" });
    expect(refreshSpecPermissions(noUrl, undefined)).toBe(noUrl);
    // A deeper path is not the bug being fixed — never rewrite something we didn't produce.
    const deeper = JSON.stringify({ cockpitUrl: "https://podway.cloud/pods/a/b/c" });
    expect(refreshSpecPermissions(deeper, undefined)).toBe(deeper);
  });
});

describe("pickPrimaryIpv4 — skip docker/bridge interfaces", () => {
  const g = (address: string) => ({ addresses: [{ family: "inet", address, scope: "global" }] });

  it("returns the real NIC even when docker bridges sort BEFORE it (the stuck-waking bug)", () => {
    // Object key order as Incus returns it: br-<hex> and docker0 come alphabetically before enp5s0.
    // An unfiltered 'first global v4' returned 172.18.0.1 (a docker bridge, unreachable from the
    // gateway) → health probe fails → pod stuck "waking". Must pick enp5s0's 10.200.0.222.
    const net = {
      "br-b696634eb0fb": g("172.18.0.1"),
      docker0: g("172.17.0.1"),
      enp5s0: g("10.200.0.222"),
    };
    expect(pickPrimaryIpv4(net)).toBe("10.200.0.222");
  });

  it("skips loopback and veth, still finds the primary NIC", () => {
    const net = {
      lo: { addresses: [{ family: "inet", address: "127.0.0.1", scope: "local" }] },
      vethabc123: g("172.19.0.1"),
      eth0: g("10.200.0.9"),
    };
    expect(pickPrimaryIpv4(net)).toBe("10.200.0.9");
  });

  it("returns null when only virtual interfaces have addresses", () => {
    expect(pickPrimaryIpv4({ docker0: g("172.17.0.1") })).toBeNull();
  });
});
