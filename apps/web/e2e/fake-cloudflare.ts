import { createServer, type Server } from "node:http";

/**
 * A tiny fake of the Cloudflare DNS API for the browser tests (cloudflare-stay-connected). One zone,
 * `acme-e2e.test`; records live in memory. `GET /__state` returns them so a spec can check what Podway
 * wrote and deleted; `POST /__reset` clears them; `POST /__seed` {records, workers} pre-loads records (e.g. a
 * read-only Worker Custom Domain record) and Worker domains. Only the calls lib/cloudflare-dns.ts makes are answered.
 */
type Rec = { id: string; type: string; name: string; content: string; proxied?: boolean; meta?: Record<string, unknown> };

export function startFakeCloudflare(port: number): Promise<Server> {
  let recs: Rec[] = [];
  let workers: Array<{ hostname: string; service: string }> = [];
  let seq = 0;
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://fake");
    const send = (body: unknown, status = 200) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      if (url.pathname === "/__state") return send({ records: recs });
      if (url.pathname === "/__reset") {
        recs = [];
        workers = [];
        return send({ ok: true });
      }
      if (url.pathname === "/__seed") {
        const b = JSON.parse(raw || "{}") as { records?: Omit<Rec, "id">[]; workers?: typeof workers };
        for (const r of b.records ?? []) recs.push({ ...r, id: `r${++seq}` });
        workers = b.workers ?? workers;
        return send({ ok: true });
      }
      if (url.pathname === "/accounts/a1/workers/domains") {
        const h = url.searchParams.get("hostname");
        return send({ success: true, result: workers.filter((w) => !h || w.hostname === h) });
      }
      if (url.pathname === "/zones") {
        const name = url.searchParams.get("name");
        return send({ success: true, result: name === "acme-e2e.test" ? [{ id: "z1", name, account: { id: "a1" } }] : [] });
      }
      const m = url.pathname.match(/^\/zones\/z1\/dns_records(?:\/([^/]+))?$/);
      if (!m) return send({ success: false, errors: [{ message: "not found" }] }, 404);
      const id = m[1];
      if (req.method === "GET") {
        const type = url.searchParams.get("type");
        const name = url.searchParams.get("name");
        return send({ success: true, result: recs.filter((r) => (!type || r.type === type) && r.name === name) });
      }
      // A Worker Custom Domain's records are read-only: Cloudflare refuses to change them.
      if (id && req.method !== "GET" && recs.find((r) => r.id === id)?.meta?.read_only) {
        return send({ success: false, errors: [{ code: 1000, message: "This record is managed by Workers and cannot be modified." }] }, 400);
      }
      if (req.method === "DELETE") {
        recs = recs.filter((r) => r.id !== id);
        return send({ success: true });
      }
      const b = JSON.parse(raw || "{}") as Rec;
      if (req.method === "PUT") recs = recs.map((r) => (r.id === id ? { ...r, ...b, id: r.id } : r));
      else recs.push({ id: `r${++seq}`, type: b.type, name: b.name, content: b.content });
      return send({ success: true, result: { id: id ?? `r${seq}` } });
    });
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)));
}
