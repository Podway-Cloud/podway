import { describe, it, expect, vi, beforeEach } from "vitest";

/** Bulk "Update idle pods" (owner, 2026-11-05 + 2026-11-12): ONE server plan covers image AND Quick
 * (bundle-only) pods, and the action reports which pods it started and which it left, by name and why. */
const svc = {
  startBulkUpdate: vi.fn(async () => ({
    started: ["full-pod", "quick-a"],
    skipped: [{ id: "crawler", name: "afisha crawler", reason: "busy" as const }],
  })),
};
const target = { delivery: { id: "b1", baseUrl: "http://x", coreSha256: "c", parts: [] }, behind: () => true };

vi.mock("@/lib/session", async (orig) => ({
  ...(await orig<typeof import("@/lib/session")>()),
  requireUser: async () => ({ id: "u1" }),
  editionOss: () => false,
}));
vi.mock("@/lib/pod-service", async (orig) => ({
  ...(await orig<typeof import("@/lib/pod-service")>()),
  getPodService: () => svc,
}));
vi.mock("@/lib/bundle-update", async (orig) => ({
  ...(await orig<typeof import("@/lib/bundle-update")>()),
  bulkBundleTarget: async () => target,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const { updateIdlePods } = await import("@/lib/actions");
const { bulkResultLine } = await import("@/lib/pod-copy");

beforeEach(() => {
  vi.clearAllMocks();
  process.env.PODWAY_BASE_IMAGE = "img@sha256:abc";
  process.env.PODWAY_INCUS_IMAGE_DIGEST = "pin";
});

describe("bulk idle update — one plan, honest result", () => {
  it("starts from the server plan with the bundle target, and returns started + skipped", async () => {
    expect(await updateIdlePods()).toEqual({
      started: 2,
      slugs: ["full-pod", "quick-a"],
      skipped: [{ id: "crawler", name: "afisha crawler", reason: "busy" }],
    });
    expect(svc.startBulkUpdate).toHaveBeenCalledWith("u1", "pin", expect.any(Number), "img@sha256:abc", { bundle: target });
  });
});

describe("bulkResultLine — the line under the button", () => {
  it("names a busy pod and says it catches up", () => {
    expect(bulkResultLine(3, [{ name: "afisha crawler", reason: "busy" }])).toBe(
      "Updating 3 pods. afisha crawler is busy — it updates as soon as it's idle.",
    );
  });
  it("several waiting pods share one sentence; nothing at all says so", () => {
    expect(bulkResultLine(1, [{ name: "a", reason: "busy" }, { name: "b", reason: "waiting for you" }])).toBe(
      "Updating 1 pod. a, b are busy — they update as soon as they're idle.",
    );
    expect(bulkResultLine(0, [])).toBe("No idle pods were eligible just now.");
    expect(bulkResultLine(0, [{ name: "x", reason: "a job holds updates" }])).toBe(
      "No pod started. x has a job running — it updates as soon as it's idle.",
    );
  });
});
