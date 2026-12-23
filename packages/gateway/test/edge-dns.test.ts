import https from "node:https";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { describe, it, expect } from "vitest";
import { syncEdgeDns, parseEdgeBoxes, certOk, tlsCertOk, EDGE_DNS_COMMENT } from "../src/edge-dns.js";

const pass = async () => true;

// A fake Cloudflare zone: the sync creates/moves/deletes only the A records it owns (its comment).
function fakeZone(records: { id: string; name: string; content: string; comment?: string }[]) {
  let n = 100;
  const calls: string[] = [];
  const fetch = (async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const id = url.split("/dns_records/")[1];
    calls.push(`${method} ${id ?? ""}`.trim());
    if (method === "GET") return Response.json({ success: true, result: records, result_info: { total_pages: 1 } });
    if (method === "DELETE") records = records.filter((r) => r.id !== id);
    else {
      const b = JSON.parse(String(init!.body));
      expect(b).toMatchObject({ type: "A", ttl: 60, proxied: false, comment: EDGE_DNS_COMMENT });
      if (method === "POST") records.push({ id: String(n++), ...b });
      else records = records.map((r) => (r.id === id ? { ...r, ...b } : r));
    }
    return Response.json({ success: true, result: {} });
  }) as typeof globalThis.fetch;
  return { fetch, calls, records: () => records };
}

describe("edge DNS sync", () => {
  it("parses the live box list and ignores junk", () => {
    expect(parseEdgeBoxes("incus-phx=216.106.184.218, incus=5.9.115.219,bad=x,=1.2.3.4")).toEqual({
      "incus-phx": "216.106.184.218",
      incus: "5.9.115.219",
    });
    expect(parseEdgeBoxes(undefined)).toEqual({});
  });

  it("creates, moves and deletes only its own records", async () => {
    const z = fakeZone([
      { id: "1", name: "moved.podway.site", content: "5.9.115.219", comment: EDGE_DNS_COMMENT },
      { id: "2", name: "gone.podway.site", content: "216.106.184.218", comment: EDGE_DNS_COMMENT },
      { id: "3", name: "gw.podway.site", content: "1.1.1.1" }, // not ours: never touched
      { id: "4", name: "same.podway.site", content: "216.106.184.218", comment: EDGE_DNS_COMMENT },
    ]);
    const r = await syncEdgeDns({
      zoneId: "z",
      token: "t",
      base: "podway.site",
      boxes: { "incus-phx": "216.106.184.218" },
      pods: async () => [
        { id: "new", provider: "incus-phx" },
        { id: "moved", provider: "incus-phx" },
        { id: "same", provider: "incus-phx" },
        { id: "boxone", provider: "incus" }, // box 1's edge is not live → stays on the wildcard (Fly)
      ],
      fetch: z.fetch,
      probe: pass,
    });
    expect(r).toEqual({ created: ["new.podway.site"], updated: ["moved.podway.site"], deleted: ["gone.podway.site"], gated: [], overBudget: 0 });
    expect(z.records().map((x) => `${x.name}=${x.content}`).sort()).toEqual([
      "gw.podway.site=1.1.1.1",
      "moved.podway.site=216.106.184.218",
      "new.podway.site=216.106.184.218",
      "same.podway.site=216.106.184.218",
    ]);
  });

  // 2026-12-20..23: the zone sat at Cloudflare's 200-record limit. The first create failed, the pass ended there, and
  // the deletes that would have made room never ran.
  it("a full zone frees itself: deletes run before creates", async () => {
    const z = fakeZone([{ id: "1", name: "gone.podway.site", content: "1.2.3.4", comment: EDGE_DNS_COMMENT }]);
    const full = (async (url: string, init?: RequestInit) =>
      init?.method === "POST" && z.records().length >= 1
        ? Response.json({ success: false, errors: [{ code: 81045, message: "Record quota exceeded." }] })
        : z.fetch(url, init)) as typeof globalThis.fetch;
    const r = await syncEdgeDns({ zoneId: "z", token: "t", base: "podway.site", boxes: { b: "1.2.3.4" }, pods: async () => [{ id: "new", provider: "b" }], fetch: full, probe: pass });
    expect(r).toMatchObject({ deleted: ["gone.podway.site"], created: ["new.podway.site"] });
  });

  it("stops creating at the budget (room for ACME records); earlier names win and nothing published is dropped", async () => {
    const z = fakeZone([{ id: "1", name: "old.podway.site", content: "1.2.3.4", comment: EDGE_DNS_COMMENT }]);
    const pods = async () => ["edge-b", "p1", "p2", "old"].map((id) => ({ id, provider: "b" }));
    const r = await syncEdgeDns({ zoneId: "z", token: "t", base: "podway.site", boxes: { b: "1.2.3.4" }, pods, budget: 2, fetch: z.fetch, probe: pass });
    expect(r).toMatchObject({ created: ["edge-b.podway.site"], deleted: [], overBudget: 2 });
    expect(z.records().map((x) => x.name).sort()).toEqual(["edge-b.podway.site", "old.podway.site"]);
  });

  it("with no live box, removes every record it made (the rollback)", async () => {
    const z = fakeZone([{ id: "1", name: "a.podway.site", content: "216.106.184.218", comment: EDGE_DNS_COMMENT }]);
    const r = await syncEdgeDns({ zoneId: "z", token: "t", base: "podway.site", boxes: {}, pods: async () => [{ id: "a", provider: "incus-phx" }], fetch: z.fetch, probe: pass });
    expect(r.deleted).toEqual(["a.podway.site"]);
    expect(z.records()).toEqual([]);
  });

  it("publishes a name only while its box serves a good certificate for it, and withdraws it when not", async () => {
    const z = fakeZone([{ id: "1", name: "live.podway.site", content: "216.106.184.218", comment: EDGE_DNS_COMMENT }]);
    const good = new Set(["ok.podway.site"]); // live.podway.site's cert went bad (staging / expired / none)
    const probed: string[] = [];
    const r = await syncEdgeDns({
      zoneId: "z",
      token: "t",
      base: "podway.site",
      boxes: { "incus-phx": "216.106.184.218" },
      pods: async () => ["ok", "nocert", "live"].map((id) => ({ id, provider: "incus-phx" })),
      fetch: z.fetch,
      probe: async (ip, host) => (probed.push(`${ip} ${host}`), good.has(host)),
    });
    expect(probed.sort()).toEqual(["216.106.184.218 live.podway.site", "216.106.184.218 nocert.podway.site", "216.106.184.218 ok.podway.site"]);
    expect(r).toEqual({ created: ["ok.podway.site"], updated: [], deleted: ["live.podway.site"], gated: ["live.podway.site", "nocert.podway.site"], overBudget: 0 });
    expect(z.records().map((x) => x.name)).toEqual(["ok.podway.site"]);
  });
});

describe("edge certificate probe", () => {
  it("needs a publicly trusted cert, for the name, valid 7+ more days", () => {
    const now = Date.parse("2026-12-15T00:00:00Z");
    expect(certOk(true, "Mar 14 23:24:15 2027 GMT", now)).toBe(true);
    expect(certOk(false, "Mar 14 23:24:15 2027 GMT", now)).toBe(false); // staging / self-signed
    expect(certOk(true, "Dec 18 00:00:00 2026 GMT", now)).toBe(false); // about to expire
    expect(certOk(true, undefined, now)).toBe(false);
  });

  it("checks what the box really serves for that SNI name", async () => {
    const dir = mkdtempSync(join(tmpdir(), "edge-cert-"));
    try {
      execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-days", "90",
        "-subj", "/CN=pod.podway.site", "-addext", "subjectAltName=DNS:pod.podway.site",
        "-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem")], { stdio: "ignore" });
      const cert = readFileSync(join(dir, "c.pem"));
      const srv = https.createServer({ key: readFileSync(join(dir, "k.pem")), cert }, (_q, s) => s.end("ok"));
      await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
      const port = (srv.address() as AddressInfo).port;
      expect(await tlsCertOk("127.0.0.1", "pod.podway.site", { port })).toBe(false); // not publicly trusted
      expect(await tlsCertOk("127.0.0.1", "pod.podway.site", { port, ca: cert })).toBe(true);
      expect(await tlsCertOk("127.0.0.1", "other.podway.site", { port, ca: cert })).toBe(false); // wrong name
      srv.close();
      expect(await tlsCertOk("127.0.0.1", "pod.podway.site", { port, ca: cert, timeoutMs: 2000 })).toBe(false); // nothing listening
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
