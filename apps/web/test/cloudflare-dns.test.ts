import { afterEach, describe, expect, it, vi } from "vitest";
import { writeCustomDomainRecords } from "@/lib/cloudflare-dns";
import { cloudflareBlockFromParams } from "@/lib/cloudflare-dns-copy";

/**
 * The Cloudflare DNS write client. We fake `fetch` and assert: zone resolve (hit/miss/co.uk),
 * upsert (create vs update), CNAME written DNS-only (proxied:false), a 403 → typed `scope` error, and
 * that the bearer token never appears in any returned error message.
 */

const TOKEN = "cf-secret-token-do-not-leak";
const CNAME = { type: "CNAME", name: "app.acme.com", value: "cname.podway.site" };
const TXT = { type: "TXT", name: "_podway-challenge.app.acme.com", value: "podway-verify=abc123" };

type Handler = (url: string, init?: RequestInit) => { status?: number; body: unknown };

function mockFetch(handler: Handler) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      const { status = 200, body } = handler(url, init);
      return { status, ok: status < 400, json: async () => body } as unknown as Response;
    }),
  );
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe("writeCustomDomainRecords", () => {
  it("resolves the zone, creates both records, and writes the CNAME DNS-only", async () => {
    const calls = mockFetch((url, init) => {
      if (url.includes("/zones?name=")) {
        // Only acme.com is a real zone; the 3-label candidate misses.
        return url.includes("name=acme.com")
          ? { body: { success: true, result: [{ id: "zone1", name: "acme.com" }] } }
          : { body: { success: true, result: [] } };
      }
      if (init?.method === "PUT" || init?.method === "POST") return { body: { success: true, result: { id: "rec" } } };
      return { body: { success: true, result: [] } }; // list-by-name → none exist yet
    });

    const r = await writeCustomDomainRecords(TOKEN, "app.acme.com", [CNAME, TXT]);
    expect(r).toEqual({ ok: true, zone: "acme.com", written: 2 });

    const writes = calls.filter((c) => c.init?.method === "POST" || c.init?.method === "PUT");
    expect(writes).toHaveLength(2);
    const cnameBody = JSON.parse(writes.find((w) => String(w.init?.body).includes("CNAME"))!.init!.body as string);
    expect(cnameBody.proxied).toBe(false); // critical: a proxied CNAME breaks HTTPS issuance
    const txtBody = JSON.parse(writes.find((w) => String(w.init?.body).includes("TXT"))!.init!.body as string);
    expect(txtBody).not.toHaveProperty("proxied"); // proxied is meaningless for TXT
  });

  it("updates an existing record in place (PUT, not a duplicate POST)", async () => {
    const calls = mockFetch((url, init) => {
      if (url.includes("/zones?name=")) {
        return url.includes("name=acme.com")
          ? { body: { success: true, result: [{ id: "zone1", name: "acme.com" }] } }
          : { body: { success: true, result: [] } };
      }
      if (init?.method === "PUT") return { body: { success: true, result: { id: "rec1" } } };
      // list-by-name → the CNAME already exists.
      return { body: { success: true, result: [{ id: "rec1", type: "CNAME", name: "app.acme.com", content: "old" }] } };
    });

    const r = await writeCustomDomainRecords(TOKEN, "app.acme.com", [CNAME]);
    expect(r.ok).toBe(true);
    expect(calls.some((c) => c.init?.method === "PUT" && c.url.includes("/dns_records/rec1"))).toBe(true);
    expect(calls.some((c) => c.init?.method === "POST")).toBe(false);
  });

  it("resolves a multi-label (co.uk) zone via the longer suffix candidate", async () => {
    mockFetch((url, init) => {
      if (url.includes("/zones?name=")) {
        return url.includes("name=acme.co.uk")
          ? { body: { success: true, result: [{ id: "z", name: "acme.co.uk" }] } }
          : { body: { success: true, result: [] } };
      }
      if (init?.method === "POST" || init?.method === "PUT") return { body: { success: true, result: { id: "r" } } };
      return { body: { success: true, result: [] } };
    });
    const r = await writeCustomDomainRecords(TOKEN, "app.acme.co.uk", [
      { type: "CNAME", name: "app.acme.co.uk", value: "cname.podway.site" },
    ]);
    expect(r).toMatchObject({ ok: true, zone: "acme.co.uk" });
  });

  it("returns not_on_cloudflare when no zone matches (domain not on this account)", async () => {
    mockFetch((url) => {
      if (url.includes("/zones?name=")) return { body: { success: true, result: [] } };
      return { body: { success: true, result: [] } };
    });
    const r = await writeCustomDomainRecords(TOKEN, "app.acme.com", [CNAME]);
    expect(r).toEqual({ ok: false, reason: "not_on_cloudflare", message: expect.stringContaining("acme.com") });
  });

  it("maps a 403 on zone lookup to a scope error", async () => {
    mockFetch((url) => {
      if (url.includes("/zones?name="))
        return { status: 403, body: { success: false, errors: [{ code: 9109, message: "Unauthorized" }] } };
      return { body: { success: true, result: [] } };
    });
    const r = await writeCustomDomainRecords(TOKEN, "app.acme.com", [CNAME]);
    expect(r).toMatchObject({ ok: false, reason: "scope" });
  });

  it("never leaks the bearer token in an error message", async () => {
    mockFetch((url, init) => {
      if (url.includes("/zones?name="))
        return url.includes("name=acme.com")
          ? { body: { success: true, result: [{ id: "z", name: "acme.com" }] } }
          : { body: { success: true, result: [] } };
      if (init?.method === "POST") return { status: 400, body: { success: false, errors: [{ message: "bad record" }] } };
      return { body: { success: true, result: [] } };
    });
    const r = await writeCustomDomainRecords(TOKEN, "app.acme.com", [CNAME]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).not.toContain(TOKEN);
  });
});

/**
 * What blocks a write (2026-12-02, dedistock.com): the names are Worker Custom Domains, whose DNS records
 * are read-only, so POST/PUT fails. Detect it BEFORE writing, write nothing, and name the blocker.
 */
describe("writeCustomDomainRecords — blocked names", () => {
  const APEX_A = { type: "A", name: "dedistock.com", value: "203.0.113.7" };
  const APEX_TXT = { type: "TXT", name: "_podway-challenge.dedistock.com", value: "podway-verify=x" };
  const WWW_CNAME = { type: "CNAME", name: "www.dedistock.com", value: "cname.podway.site" };
  const WWW_TXT = { type: "TXT", name: "_podway-challenge.www.dedistock.com", value: "podway-verify=y" };
  const workerRec = (name: string) => ({
    id: `w-${name}`,
    type: "AAAA",
    name,
    content: "100::",
    proxied: true,
    meta: { read_only: true, origin_worker_id: "abc123" },
  });

  /** Zone dedistock.com on account acc1; `existing` is what the zone already holds; `workers` answers the Workers API. */
  function zone(existing: Array<Record<string, unknown>>, workers: { status: number; body: unknown }) {
    return mockFetch((url, init) => {
      if (url.includes("/zones?name=")) {
        return url.includes("name=dedistock.com")
          ? { body: { success: true, result: [{ id: "z", name: "dedistock.com", account: { id: "acc1" } }] } }
          : { body: { success: true, result: [] } };
      }
      if (url.includes("/workers/domains")) return workers;
      if (init?.method === "POST" || init?.method === "PUT")
        return { status: 400, body: { success: false, errors: [{ code: 1000, message: "read only record" }] } };
      const name = new URL(url).searchParams.get("name");
      return { body: { success: true, result: existing.filter((e) => e.name === name) } };
    });
  }

  it("a read-only Worker record on both names → worker_domain naming the Worker, and nothing written", async () => {
    const calls = zone([workerRec("dedistock.com"), workerRec("www.dedistock.com")], {
      status: 200,
      body: { success: true, result: [{ hostname: "dedistock.com", service: "dedistock" }, { hostname: "www.dedistock.com", service: "dedistock" }] },
    });
    const r = await writeCustomDomainRecords(TOKEN, "dedistock.com", [APEX_A, APEX_TXT, WWW_CNAME, WWW_TXT]);
    expect(r).toEqual({
      ok: false,
      reason: "blocked",
      block: { reason: "worker_domain", names: ["dedistock.com", "www.dedistock.com"], worker: "dedistock" },
      message:
        'dedistock.com and www.dedistock.com are used by your Cloudflare Worker "dedistock". In Cloudflare, open Workers → dedistock → Settings → Domains & Routes, remove dedistock.com and www.dedistock.com, then click Add records now.',
    });
    expect(calls.some((c) => c.init?.method === "POST" || c.init?.method === "PUT")).toBe(false);
    expect(calls.some((c) => c.url.includes("/accounts/acc1/workers/domains?hostname=dedistock.com"))).toBe(true);
  });

  it("without Workers permission it still says a Worker owns the name (from the record meta)", async () => {
    zone([workerRec("dedistock.com")], { status: 403, body: { success: false, errors: [{ code: 10000, message: "Authentication error" }] } });
    const r = await writeCustomDomainRecords(TOKEN, "dedistock.com", [APEX_A, APEX_TXT]);
    expect(r).toMatchObject({ ok: false, reason: "blocked", block: { reason: "worker_domain", names: ["dedistock.com"] } });
    if (!r.ok) {
      expect(r.block?.worker).toBeUndefined();
      expect(r.message).toContain("used by one of your Cloudflare Workers");
    }
  });

  it("a read-only record of another product → managed", async () => {
    zone([{ id: "m", type: "CNAME", name: "www.dedistock.com", content: "x", meta: { read_only: true } }], { status: 403, body: {} });
    const r = await writeCustomDomainRecords(TOKEN, "www.dedistock.com", [WWW_CNAME]);
    expect(r).toMatchObject({ ok: false, reason: "blocked", block: { reason: "managed", names: ["www.dedistock.com"] } });
  });

  it("an A record where the CNAME goes (proxied or not) → conflict naming the type", async () => {
    zone([{ id: "a", type: "A", name: "www.dedistock.com", content: "1.2.3.4", proxied: true }], { status: 403, body: {} });
    const r = await writeCustomDomainRecords(TOKEN, "www.dedistock.com", [WWW_CNAME, WWW_TXT]);
    expect(r).toMatchObject({ ok: false, reason: "blocked", block: { reason: "conflict", type: "A", names: ["www.dedistock.com"] } });
    if (!r.ok) expect(r.message).toBe("www.dedistock.com already has an A record. Delete it in Cloudflare DNS, then click Add records now.");
  });

  it("a CNAME where the A record goes → conflict", async () => {
    zone([{ id: "c", type: "CNAME", name: "dedistock.com", content: "elsewhere.example" }], { status: 403, body: {} });
    const r = await writeCustomDomainRecords(TOKEN, "dedistock.com", [APEX_A]);
    expect(r).toMatchObject({ ok: false, block: { reason: "conflict", type: "CNAME" } });
    if (!r.ok) expect(r.message).toBe("dedistock.com already has a CNAME record. Delete it in Cloudflare DNS, then click Add records now.");
  });

  it("a proxied record of the SAME type is not a conflict: updated in place, DNS only", async () => {
    const calls = mockFetch((url, init) => {
      if (url.includes("/zones?name=")) return { body: { success: true, result: [{ id: "z", name: "dedistock.com" }] } };
      if (init?.method === "PUT") return { body: { success: true, result: { id: "c" } } };
      return { body: { success: true, result: [{ id: "c", type: "CNAME", name: "www.dedistock.com", content: "old", proxied: true }] } };
    });
    const r = await writeCustomDomainRecords(TOKEN, "www.dedistock.com", [WWW_CNAME]);
    expect(r.ok).toBe(true);
    const put = calls.find((c) => c.init?.method === "PUT")!;
    expect(JSON.parse(put.init!.body as string).proxied).toBe(false);
  });

  it("an API error keeps Cloudflare's own message", async () => {
    mockFetch((url, init) => {
      if (url.includes("/zones?name=")) return { body: { success: true, result: [{ id: "z", name: "dedistock.com" }] } };
      if (init?.method === "POST") return { status: 400, body: { success: false, errors: [{ code: 9005, message: "Content for A record is invalid." }] } };
      return { body: { success: true, result: [] } };
    });
    const r = await writeCustomDomainRecords(TOKEN, "dedistock.com", [APEX_A]);
    expect(r).toEqual({ ok: false, reason: "api_error", message: "Content for A record is invalid." });
  });
});

describe("cloudflareBlockFromParams", () => {
  it("rebuilds a block from the callback params and drops anything malformed", () => {
    const p = new URLSearchParams("cfreason=worker_domain&cfname=dedistock.com,www.dedistock.com,<b>x</b>&cfworker=dedi%20stock");
    expect(cloudflareBlockFromParams(p)).toEqual({ reason: "worker_domain", names: ["dedistock.com", "www.dedistock.com"] });
    expect(cloudflareBlockFromParams(new URLSearchParams("cfreason=whatever&cfname=a.com"))).toBeNull();
  });
});

describe("deleteCustomDomainRecords (cloudflare-stay-connected)", () => {
  it("deletes only the records whose content is Podway's, and leaves a hand-changed one alone", async () => {
    const { deleteCustomDomainRecords } = await import("@/lib/cloudflare-dns");
    const calls = mockFetch((url, init) => {
      if (url.includes("/zones?name=")) {
        return url.includes("name=acme.com")
          ? { body: { success: true, result: [{ id: "zone1", name: "acme.com" }] } }
          : { body: { success: true, result: [] } };
      }
      if (init?.method === "DELETE") return { body: { success: true } };
      if (url.includes("type=CNAME")) return { body: { success: true, result: [{ id: "c1", content: "cname.podway.site." }] } };
      // The owner pointed the TXT name at something else by hand: not ours, keep it.
      if (url.includes("type=TXT")) return { body: { success: true, result: [{ id: "t1", content: '"someone-else"' }] } };
      return { body: { success: true, result: [] } };
    });
    const r = await deleteCustomDomainRecords(TOKEN, "app.acme.com", [CNAME, TXT]);
    expect(r).toEqual({ ok: true, zone: "acme.com", written: 1 });
    const deletes = calls.filter((c) => c.init?.method === "DELETE").map((c) => c.url);
    expect(deletes).toEqual([expect.stringContaining("/zones/zone1/dns_records/c1")]);
  });

  it("a domain not on this Cloudflare account is nothing to do, not an error", async () => {
    const { deleteCustomDomainRecords } = await import("@/lib/cloudflare-dns");
    mockFetch(() => ({ body: { success: true, result: [] } }));
    expect(await deleteCustomDomainRecords(TOKEN, "app.other.com", [CNAME])).toEqual({ ok: true, zone: "", written: 0 });
  });
});
