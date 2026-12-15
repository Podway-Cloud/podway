import { beforeEach, describe, expect, it, vi } from "vitest";

// The Cloudflare OAuth callback's ?error= handling: a real Cancel (access_denied) reads "declined"; any
// other error (invalid_scope, 2026-11-30) is Cloudflare refusing — "cferror" with the code, plus a log line.
vi.mock("server-only", () => ({}));
const jar = { get: () => ({ value: JSON.stringify({ state: "s", verifier: "v", slug: "p", host: "shop.example.com", returnPath: "/dashboard/pods/p" }) }), delete: () => {} };
vi.mock("next/headers", () => ({ cookies: async () => jar }));
vi.mock("@/lib/session", () => ({ editionOss: () => false, getCurrentUser: async () => ({ id: "u1" }) }));
vi.mock("@/lib/custom-domain-service", () => ({
  customDomainService: () => ({
    listForPod: async () => [{ id: "d1", hostname: "shop.example.com" }],
    dnsRecordsFor: () => [{ type: "A", name: "shop.example.com", value: "203.0.113.7" }],
    verify: async () => {},
    refreshCert: async () => {},
  }),
}));
const write = vi.fn(async (): Promise<unknown> => ({ ok: true }));
vi.mock("@/lib/cloudflare-dns", () => ({ writeCustomDomainRecords: () => write() }));
vi.mock("@/lib/cloudflare-connection", () => ({ storeCloudflareConnection: async () => {} }));
vi.mock("@/lib/cloudflare-oauth", async (orig) => ({
  ...(await orig<object>()),
  exchangeCodeForToken: async () => ({ accessToken: "tok" }),
}));
const warn = vi.fn();
vi.mock("@podway/shared/log", () => ({ createLogger: () => ({ info: vi.fn(), warn, error: vi.fn() }) }));
const { GET } = await import("../app/api/cloudflare/oauth/callback/route");

const call = async (qs: string) => new URL((await GET(new Request(`https://podway.io/api/cloudflare/oauth/callback?${qs}`))).headers.get("location")!);

describe("GET /api/cloudflare/oauth/callback — Cloudflare errors", () => {
  beforeEach(() => warn.mockClear());

  it("maps access_denied (the owner cancelled) to declined, without an error log", async () => {
    const loc = await call("error=access_denied&state=s");
    expect(loc.searchParams.get("cf")).toBe("declined");
    expect(warn).not.toHaveBeenCalled();
  });

  it("maps invalid_scope to cferror with the code, and logs it", async () => {
    const loc = await call(`error=invalid_scope&error_description=${encodeURIComponent("The OAuth 2.0 Client is not allowed to request scope 'openid'.")}&state=s`);
    expect(loc.pathname).toBe("/dashboard/pods/p");
    expect(loc.searchParams.get("cf")).toBe("cferror");
    expect(loc.searchParams.get("cfreason")).toBe("invalid_scope");
    expect(warn).toHaveBeenCalledWith("cloudflare_oauth_error", {
      error: "invalid_scope",
      error_description: "The OAuth 2.0 Client is not allowed to request scope 'openid'.",
      hostname: "shop.example.com",
    });
  });

  it("a write blocked by a Worker bounces with structured params, and the log keeps Cloudflare's reason", async () => {
    write.mockResolvedValueOnce({
      ok: false,
      reason: "blocked",
      message: 'shop.example.com is used by your Cloudflare Worker "shop". …',
      block: { reason: "worker_domain", names: ["shop.example.com"], worker: "shop" },
    });
    const loc = await call("code=c&state=s");
    expect(loc.searchParams.get("cf")).toBe("blocked");
    expect(loc.searchParams.get("cfreason")).toBe("worker_domain");
    expect(loc.searchParams.get("cfname")).toBe("shop.example.com");
    expect(loc.searchParams.get("cfworker")).toBe("shop");
    expect(warn).toHaveBeenCalledWith("cf_oauth_write_failed", expect.objectContaining({ reason: "blocked", message: expect.stringContaining("Worker") }));
  });

  it("a plain API error carries Cloudflare's message (cfmsg), never a bare 'error'", async () => {
    write.mockResolvedValueOnce({ ok: false, reason: "api_error", message: "Content for A record is invalid." });
    const loc = await call("code=c&state=s");
    expect(loc.searchParams.get("cf")).toBe("error");
    expect(loc.searchParams.get("cfmsg")).toBe("Content for A record is invalid.");
    expect(warn).toHaveBeenCalledWith("cf_oauth_write_failed", expect.objectContaining({ reason: "api_error", message: "Content for A record is invalid." }));
  });
});
