import { describe, expect, it } from "vitest";
import { PodService } from "../src/index.js";
import { InMemoryPodStore } from "../src/store.js";
import { MockProvider } from "./mock-provider.js";

/** A box with a base-image store (Incus's `incus image list` / `delete`). */
function box(fps: string[]) {
  const p = new MockProvider() as MockProvider & { images: string[] };
  p.images = [...fps];
  Object.assign(p, {
    listBaseImages: async () => p.images.map((fingerprint, i) => ({ fingerprint, createdAt: `2026-12-${String(10 + i).padStart(2, "0")}` })),
    deleteBaseImage: async (fp: string) => void (p.images = p.images.filter((f) => f !== fp)),
  });
  return p;
}

describe("pruneImages over every box (multi-box-us D7)", () => {
  it("each box keeps its newest + protected images and deletes the rest", async () => {
    const box1 = box(["a", "b", "c", "d"]);
    const phx = box(["b", "c", "d"]);
    const svc = new PodService(box1, new InMemoryPodStore(), {
      environmentsRoot: "/nonexistent",
      providers: { incus: box1, "incus-phx": phx },
      defaultProviderName: "incus",
    });
    const r = await svc.pruneImages({ keepRecent: 1, protect: ["b"] });
    expect(box1.images).toEqual(["b", "d"]);
    expect(phx.images).toEqual(["b", "d"]);
    expect(r.deleted.sort()).toEqual(["a", "c"]);
  });

  it("one box: unchanged rule", async () => {
    const box1 = box(["a", "b", "c"]);
    const svc = new PodService(box1, new InMemoryPodStore(), { environmentsRoot: "/nonexistent", providers: { incus: box1 }, defaultProviderName: "incus" });
    expect((await svc.pruneImages({ keepRecent: 2, protect: [] })).deleted).toEqual(["a"]);
    expect(box1.images).toEqual(["b", "c"]);
  });
});
