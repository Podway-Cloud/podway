import { describe, it, expect, vi, beforeEach } from "vitest";

// The admin route that applies a NAMED bundle runs only on test:* pods, never a retired bundle.
vi.mock("server-only", () => ({}));
const started: string[] = [];
const pods: Record<string, { id: string; ownerId: string; name: string; imageDigest?: string; bundleId?: string | null }> = {
  "icy-hare-19dc": { id: "icy-hare-19dc", ownerId: "u1", name: "test:2", imageDigest: "sha256:" + "1".repeat(64), bundleId: null },
  "owner-pod": { id: "owner-pod", ownerId: "u1", name: "my app" },
  // test:3 runs image 0.8.123 — newer than candidate 0.8.79.
  "new-image": { id: "new-image", ownerId: "u1", name: "test:3", imageDigest: "sha256:" + "2".repeat(64), bundleId: null },
};
vi.mock("@/lib/pod-service", () => ({
  getPodService: () => ({
    adminGetPod: async (id: string) => pods[id] ?? Promise.reject(new Error("no pod")),
    startPodBundleUpdate: async (_o: string, id: string) => void started.push(id),
  }),
}));
const rows: Record<string, unknown> = {
  "0123456789abcdef": { id: "0123456789abcdef", version: "0.8.79", status: "candidate", coreSha256: "a".repeat(64), parts: [] },
  fedcba9876543210: { id: "fedcba9876543210", version: "0.8.80", status: "retired", coreSha256: "b".repeat(64), parts: [] },
};
vi.mock("@/lib/bundle-manifest", async () => {
  const { bundleBehind } = await import("@podway/control-plane");
  return { bundleById: async (id: string) => rows[id] ?? null, listBundles: async () => Object.values(rows), bundleBehind };
});
vi.mock("@/lib/image-manifest", () => ({
  listImages: async () => [
    { digest: "sha256:" + "1".repeat(64), version: "0.8.78", bundleId: "aaaaaaaaaaaaaaaa" },
    { digest: "sha256:" + "2".repeat(64), version: "0.8.123", bundleId: "bbbbbbbbbbbbbbbb" },
  ],
}));
const { POST } = await import("../app/api/admin/pods/apply-bundle/route");

const call = (body: unknown) =>
  POST(new Request("http://x/api/admin/pods/apply-bundle", { method: "POST", headers: { authorization: "Bearer t" }, body: JSON.stringify(body) }));

describe("POST /api/admin/pods/apply-bundle", () => {
  beforeEach(() => {
    started.length = 0;
    process.env.ADMIN_API_TOKEN = "t";
    process.env.PODWAY_BUNDLE_BASE_URL = "http://10.200.0.1:8444";
  });
  it("applies a candidate bundle to a test pod through startPodBundleUpdate", async () => {
    const r = await call({ ids: ["icy-hare-19dc"], bundleId: "0123456789abcdef" });
    expect(r.status).toBe(200);
    expect(started).toEqual(["icy-hare-19dc"]);
  });
  it("refuses any pod that is not a test pod, and starts nothing", async () => {
    const r = await call({ ids: ["icy-hare-19dc", "owner-pod"], bundleId: "0123456789abcdef" });
    expect(r.status).toBe(403);
    expect(started).toEqual([]);
  });
  it("refuses a bundle older than the pod's image (never a downgrade), and starts nothing", async () => {
    const r = await call({ ids: ["new-image"], bundleId: "0123456789abcdef" });
    expect(r.status).toBe(409);
    expect(started).toEqual([]);
  });
  it("refuses a retired bundle", async () => {
    expect((await call({ ids: ["icy-hare-19dc"], bundleId: "fedcba9876543210" })).status).toBe(409);
    expect(started).toEqual([]);
  });
  it("refuses without the bundle server setting, and without the admin token", async () => {
    delete process.env.PODWAY_BUNDLE_BASE_URL;
    expect((await call({ ids: ["icy-hare-19dc"], bundleId: "0123456789abcdef" })).status).toBe(503);
    process.env.PODWAY_BUNDLE_BASE_URL = "http://10.200.0.1:8444";
    const r = await POST(new Request("http://x", { method: "POST", headers: { authorization: "Bearer nope" }, body: "{}" }));
    expect(r.status).toBe(401);
    expect(started).toEqual([]);
  });
});
