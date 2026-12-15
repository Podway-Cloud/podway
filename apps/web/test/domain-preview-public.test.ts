import { describe, it, expect, vi, beforeEach } from "vitest";

/** Owner, 2026-10-27: a custom domain is a public address — a private preview turned it into a 404 for
 * every visitor. Adding a domain makes the preview public; making it private is refused while a domain
 * is attached. */
const setPreviewPublic = vi.fn(async () => ({}));
let attached: { id: string; hostname: string; redirectTo: string | null }[] = [];
const domainSvc = {
  listForPod: vi.fn(async () => attached),
  remove: vi.fn(async () => undefined),
  add: vi.fn(async (_o: string, _s: string, hostname: string) => ({ ok: true as const, domain: { id: "d1", hostname, redirectTo: null } })),
  dnsRecordsFor: () => [],
  checkRecords: async () => null,
};

vi.mock("@/lib/session", () => ({
  editionOss: () => false,
  requireUser: async () => ({ id: "u1", email: "u1@example.com" }),
  getCurrentUser: async () => null,
}));

vi.mock("@/lib/pod-service", () => ({
  getPodService: () => ({ setPreviewPublic, getPod: async () => ({ id: "pod-1" }) }),
  isProvisioningEnabled: () => true,
  localPreviewUrl: () => null,
}));
vi.mock("@/lib/custom-domain-config", () => ({ customDomainsProvisioned: () => true }));
vi.mock("@/lib/custom-domain-service", () => ({ customDomainService: () => domainSvc }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const { setPodPreviewPublic } = await import("@/lib/actions");
const { addCustomDomain } = await import("@/lib/custom-domain-actions");

describe("a custom domain keeps the preview public", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    attached = [];
  });

  it("adding a domain makes the preview public", async () => {
    const r = await addCustomDomain("pod-1", "app.acme.com");
    expect(r.ok).toBe(true);
    expect(setPreviewPublic).toHaveBeenCalledWith("u1", "pod-1", true);
  });

  it("refuses to make the preview private while a domain is attached", async () => {
    attached = [{ id: "d1", hostname: "app.acme.com", redirectTo: null }];
    const r = await setPodPreviewPublic("pod-1", false);
    expect(r).toEqual({ error: "Remove app.acme.com first. A custom domain needs a public preview." });
    expect(setPreviewPublic).not.toHaveBeenCalled();
  });

  it("still allows private when no domain is attached, and public always", async () => {
    expect(await setPodPreviewPublic("pod-1", false)).toBeUndefined();
    attached = [{ id: "d1", hostname: "app.acme.com", redirectTo: null }];
    expect(await setPodPreviewPublic("pod-1", true)).toBeUndefined();
    expect(setPreviewPublic).toHaveBeenCalledTimes(2);
  });
});
