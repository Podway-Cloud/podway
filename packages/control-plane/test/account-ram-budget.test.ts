import { describe, expect, it, beforeEach } from "vitest";
import path from "node:path";
import os from "node:os";
import { promises as fs } from "node:fs";
import { PodService } from "../src/index.js";
import { InMemoryPodStore } from "../src/store.js";
import { ControlError } from "../src/types.js";
import { MockProvider } from "./mock-provider.js";

/** Minimal env so launch resolves. */
async function envRoot(name: string): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pb-ram-"));
  const dir = path.join(root, name);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(
    path.join(dir, "podway.yaml"),
    `apiVersion: podway/v0\nname: ${name}\nbase:\n  image: ubuntu:24.04\n`,
  );
  return root;
}

/**
 * Per-account RAM budget (replaced the old slot budget). A pod spends its size's RAM (mini 1 · s 2 ·
 * m 4 · l 8 · xl 16 GB); each account has 16 GB. Suspending frees it; resuming/resizing must still
 * fit. Admins pass ramCap: Infinity and are never limited. Over budget ⇒ `capacity_limit`.
 */
describe("account RAM budget", () => {
  let provider: MockProvider;
  let store: InMemoryPodStore;
  let root: string;
  const svc = () => new PodService(provider, store, { environmentsRoot: root });

  beforeEach(async () => {
    provider = new MockProvider();
    store = new InMemoryPodStore();
    root = await envRoot("plain");
  });

  const suspend = (id: string) => store.update(id, { status: "suspended" });

  it("counts RAM by size and excludes suspended pods", async () => {
    const s = svc();
    const small = await s.launchPod("u1", "plain", { size: "s" }); // 2
    await s.launchPod("u1", "plain", { size: "m" }); // 4 → used 6
    expect((await s.accountRamUsage("u1")).usedGb).toBe(6);
    await suspend(small.id);
    expect((await s.accountRamUsage("u1")).usedGb).toBe(4); // small freed
  });

  it("no cap from the caller ⇒ gated by default: past the card cutoff a launch is refused", async () => {
    process.env.PODWAY_FREE_POD_NEEDS_CARD_FROM = "2026-01-01T00:00:00Z";
    try {
      const s = svc();
      await expect(s.launchPod("u1", "plain", { size: "mini" })).rejects.toMatchObject({ code: "capacity_limit" });
      expect((await s.launchPod("u1", "plain", { size: "mini", ramCap: 64 })).id).toBeTruthy(); // the web's real cap
    } finally {
      delete process.env.PODWAY_FREE_POD_NEEDS_CARD_FROM;
    }
  });

  it("refuses a launch that would exceed the 16 GB budget", async () => {
    const s = svc();
    await s.launchPod("u1", "plain", { size: "xl" }); // 16 → full
    await expect(s.launchPod("u1", "plain", { size: "mini" })).rejects.toMatchObject({
      code: "capacity_limit",
    });
    // …and the failed launch wrote nothing.
    expect((await s.accountRamUsage("u1")).usedGb).toBe(16);
  });

  it("two large pods fill the budget; the next is refused", async () => {
    const s = svc();
    await s.launchPod("u1", "plain", { size: "l" }); // 8
    await s.launchPod("u1", "plain", { size: "l" }); // 8 → used 16
    await expect(s.launchPod("u1", "plain", { size: "mini" })).rejects.toBeInstanceOf(ControlError);
  });

  it("suspending a pod frees its RAM for a new one", async () => {
    const s = svc();
    const big = await s.launchPod("u1", "plain", { size: "xl" }); // full
    await expect(s.launchPod("u1", "plain", { size: "s" })).rejects.toMatchObject({ code: "capacity_limit" });
    await suspend(big.id);
    // Now there's room.
    await expect(s.launchPod("u1", "plain", { size: "s" })).resolves.toBeTruthy();
  });

  it("resuming a suspended pod is blocked when the freed RAM got taken", async () => {
    const s = svc();
    const big = await s.launchPod("u1", "plain", { size: "xl" }); // 16
    await suspend(big.id); // freed → used 0
    await s.launchPod("u1", "plain", { size: "xl" }); // another → used 16
    // Resuming the first would need 16 more — no room.
    await expect(s.wake("u1", big.id)).rejects.toMatchObject({ code: "capacity_limit" });
  });

  it("refuses a resize-up that would not fit", async () => {
    const s = svc();
    const small = await s.launchPod("u1", "plain", { size: "m" }); // 4
    await store.update(small.id, { status: "running" });
    await s.launchPod("u1", "plain", { size: "l" }); // 8 → used 12
    // m→xl swaps 4 for 16 → 12-4+16 = 24 > 16.
    await expect(s.startPodResize("u1", small.id, "xl")).rejects.toMatchObject({ code: "capacity_limit" });
  });

  it("is scoped per account — one owner's pods don't spend another's", async () => {
    const s = svc();
    await s.launchPod("u1", "plain", { size: "xl" }); // u1 full
    await expect(s.launchPod("u2", "plain", { size: "xl" })).resolves.toBeTruthy(); // u2 unaffected
  });

  it("admins (Infinity cap) are never limited", async () => {
    const s = svc();
    for (let i = 0; i < 3; i++) await s.launchPod("admin", "plain", { size: "xl", ramCap: Infinity }); // 48
    expect((await s.accountRamUsage("admin")).usedGb).toBe(48);
    await expect(s.launchPod("admin", "plain", { size: "xl", ramCap: Infinity })).resolves.toBeTruthy();
  });
});

/**
 * Box capacity (2026-09-28): account budgets alone let the box be promised 124 GB of its 128, and
 * guests fill their RAM over hours, so the box ran into swap and the OOM killer. `boxRamGb` caps the
 * RAM promised across ALL accounts — admins included, because the hardware is the same for everyone.
 */
describe("box RAM capacity", () => {
  let provider: MockProvider;
  let store: InMemoryPodStore;
  let root: string;
  const svc = (boxRamGb?: number) => new PodService(provider, store, { environmentsRoot: root, boxRamGb });
  const admin = { ramCap: Infinity };

  beforeEach(async () => {
    provider = new MockProvider();
    store = new InMemoryPodStore();
    root = await envRoot("plain");
  });

  it("refuses a launch that would over-promise the box, even for an admin, across accounts", async () => {
    const s = svc(20);
    await s.launchPod("u1", "plain", { size: "xl", ...admin }); // 16
    await s.launchPod("u2", "plain", { size: "m" }); // 4 → box at 20
    await expect(s.launchPod("u3", "plain", { size: "mini", ...admin })).rejects.toMatchObject({
      code: "capacity_limit",
    });
  });

  it("a suspended pod frees box room", async () => {
    const s = svc(20);
    const big = await s.launchPod("u1", "plain", { size: "xl", ...admin }); // 16
    await s.launchPod("u2", "plain", { size: "m" }); // box at 20
    await store.update(big.id, { status: "suspended" });
    const third = await s.launchPod("u3", "plain", { size: "l", ...admin }); // box: 4 + 8 = 12
    expect(third.size).toBe("l");
  });

  it("a resize DOWN on a full box is allowed (it frees room)", async () => {
    const s = svc(20);
    const big = await s.launchPod("u1", "plain", { size: "xl", ...admin }); // 16
    await s.launchPod("u2", "plain", { size: "m" }); // box at 20
    await s.provisionPending();
    await store.update(big.id, { status: "running" });
    await expect(s.resizePod("u1", big.id, "l", admin)).resolves.toMatchObject({ size: "l" }); // 20 - 16 + 8
  });

  it("no boxRamGb (self-host) ⇒ no box gate", async () => {
    const s = svc(undefined);
    await s.launchPod("u1", "plain", { size: "xl", ...admin });
    await s.launchPod("u2", "plain", { size: "xl", ...admin });
    expect((await store.list()).length).toBe(2);
  });
});

/**
 * Multi-box (multi-box-us): each box is a provider ("incus", "incus-phx"); its RAM gate counts only the
 * pods on it, and placement keeps an account on its box while new accounts take the first box with room.
 */
describe("multi-box placement and per-box gate", () => {
  let box1: MockProvider;
  let phx: MockProvider;
  let store: InMemoryPodStore;
  let root: string;
  const admin = { ramCap: Infinity };
  const svc = (caps: Record<string, number>, newPodBoxes?: string[]) =>
    new PodService(box1, store, {
      environmentsRoot: root,
      providers: { incus: box1, "incus-phx": phx },
      defaultProviderName: "incus",
      boxRamGbByProvider: caps,
      newPodBoxes,
    });

  beforeEach(async () => {
    box1 = new MockProvider();
    phx = new MockProvider();
    store = new InMemoryPodStore();
    root = await envRoot("plain");
  });

  it("with no newPodBoxes everything lands on box 1, and a full box 1 refuses (no spill)", async () => {
    const s = svc({ incus: 16, "incus-phx": 100 });
    expect((await s.launchPod("u1", "plain", { size: "xl", ...admin })).provider).toBe("incus");
    await expect(s.launchPod("u2", "plain", { size: "s", ...admin })).rejects.toMatchObject({ code: "capacity_limit" });
  });

  it("a new account takes the first newPodBoxes box with room; the gate counts per box", async () => {
    const s = svc({ incus: 16, "incus-phx": 20 }, ["incus", "incus-phx"]);
    await s.launchPod("u1", "plain", { size: "xl", ...admin }); // box 1 full (16/16)
    const p = await s.launchPod("u2", "plain", { size: "xl", ...admin }); // → phx (16/20): box 1's pods don't count
    expect(p.provider).toBe("incus-phx");
    await s.provisionPending();
    expect(phx.pods.has(p.id)).toBe(true);
    expect(box1.pods.has(p.id)).toBe(false);
    await expect(s.launchPod("u3", "plain", { size: "l", ...admin })).rejects.toMatchObject({ code: "capacity_limit" });
  });

  it("an account with pods stays on its box, even when newPodBoxes prefers another", async () => {
    const s = svc({}, ["incus"]);
    await store.create({ ...(await s.launchPod("u1", "plain", { size: "s", ...admin })), id: "old-phx-pod", provider: "incus-phx", createdAt: "2099-01-01T00:00:00Z" });
    expect((await s.launchPod("u1", "plain", { size: "s", ...admin })).provider).toBe("incus-phx");
    expect((await s.launchPod("u9", "plain", { size: "s", ...admin })).provider).toBe("incus");
  });

  it("an existing account whose box is full gets its new pod on the next box with room", async () => {
    const s = svc({ incus: 16, "incus-phx": 20 }, ["incus", "incus-phx"]);
    await s.launchPod("u1", "plain", { size: "l", ...admin }); // u1 lives on box 1 (8/16)
    await s.launchPod("u2", "plain", { size: "l", ...admin }); // box 1 full (16/16)
    const p = await s.launchPod("u1", "plain", { size: "s", ...admin });
    expect(p.provider).toBe("incus-phx");
  });

  it("an existing account whose box has room stays there, even when newPodBoxes prefers another", async () => {
    const s = svc({ incus: 16, "incus-phx": 20 }, ["incus-phx", "incus"]);
    await s.launchPod("u1", "plain", { size: "s", box: "incus", ...admin }); // u1 on box 1 (2/16)
    expect((await s.launchPod("u1", "plain", { size: "s", ...admin })).provider).toBe("incus");
  });

  it("an existing account with every box full is refused with the capacity error", async () => {
    const s = svc({ incus: 8, "incus-phx": 8 }, ["incus", "incus-phx"]);
    await s.launchPod("u1", "plain", { size: "l", ...admin }); // box 1 full
    await s.launchPod("u2", "plain", { size: "l", ...admin }); // phx full
    await expect(s.launchPod("u1", "plain", { size: "s", ...admin })).rejects.toMatchObject({
      code: "capacity_limit",
      message: "Podway is at capacity right now. Try a smaller size, or try again later.",
    });
  });

  it("resume on a full box stays on that box and says the server is full", async () => {
    const s = svc({ incus: 8, "incus-phx": 20 }, ["incus", "incus-phx"]);
    const p = await s.launchPod("u1", "plain", { size: "l", ...admin }); // box 1 8/8
    await store.update(p.id, { status: "suspended" });
    await s.launchPod("u2", "plain", { size: "l", ...admin }); // box 1 full again
    await expect(s.wake("u1", p.id, admin)).rejects.toMatchObject({
      code: "capacity_limit",
      message: expect.stringContaining("This server is full right now"),
    });
    expect((await store.get(p.id))?.provider).toBe("incus");
  });

  it("resume is gated by the pod's own box", async () => {
    const s = svc({ incus: 4, "incus-phx": 8 }, ["incus-phx"]);
    const p = await s.launchPod("u1", "plain", { size: "l", ...admin }); // phx 8/8
    await store.update(p.id, { status: "suspended" });
    await s.launchPod("u2", "plain", { size: "l", ...admin }); // phx 8/8 again
    await expect(s.wake("u1", p.id, admin)).rejects.toMatchObject({ code: "capacity_limit" }); // box 1 is empty, irrelevant
  });

  it("one box: a row with an unknown provider still counts against box 1 (as before)", async () => {
    const s = new PodService(box1, store, { environmentsRoot: root, boxRamGb: 16 });
    const p = await s.launchPod("u1", "plain", { size: "l", ...admin });
    await store.update(p.id, { provider: "fly" });
    await s.launchPod("u2", "plain", { size: "l", ...admin }); // 16/16
    await expect(s.launchPod("u3", "plain", { size: "mini", ...admin })).rejects.toMatchObject({ code: "capacity_limit" });
  });

  it("promised vCPUs never gate placement: only RAM does (owner, 2026-12-14: most pods are idle)", async () => {
    const s = new PodService(box1, store, { environmentsRoot: root, providers: { incus: box1, "incus-phx": phx },
      defaultProviderName: "incus", boxRamGbByProvider: { incus: 250, "incus-phx": 250 }, newPodBoxes: ["incus", "incus-phx"] });
    for (let i = 0; i < 20; i++) await s.launchPod(`u${i}`, "plain", { size: "xl", ...admin }); // 120 vCPUs, 160 GB on box 1
    expect((await s.launchPod("u99", "plain", { size: "l", ...admin })).provider).toBe("incus");
  });

  it("an admin can pin a launch to a box (test pods on a new box); an unknown box is refused; the box gate still applies", async () => {
    const s = svc({ "incus-phx": 4 }, ["incus"]);
    expect((await s.launchPod("u1", "plain", { size: "s", box: "incus-phx", ...admin })).provider).toBe("incus-phx");
    await expect(s.launchPod("u1", "plain", { size: "s", box: "incus-nope", ...admin })).rejects.toMatchObject({ code: "invalid" });
    await expect(s.launchPod("u2", "plain", { size: "m", box: "incus-phx", ...admin })).rejects.toMatchObject({ code: "capacity_limit" });
  });
});
