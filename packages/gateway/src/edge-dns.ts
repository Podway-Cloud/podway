/**
 * Per-box edge DNS (per-box-edge D1). For every pod on a box whose edge is LIVE, `<slug>.<base>` gets an A
 * record to that box. A specific record beats the `*.<base>` wildcard, which keeps pointing at the Fly
 * gateway — so every pod without a record (other boxes, edge off, a record deleted) is served by Fly as
 * before. One idempotent sync covers launch, move and delete; removing a box from the live list deletes
 * its records on the next pass (the rollback). Only records carrying OUR comment are ever touched.
 *
 * The zone has a record limit (200 on Cloudflare's Free plan). It filled up on 2026-12-20: every pass failed on its
 * first create, so the deletes after it never ran, new pods stayed on Fly, and Caddy could not add the TXT records
 * its certificates need. So: delete first, only running pods get a record, and stop creating at RECORD_BUDGET.
 */
import tls from "node:tls";

export const EDGE_DNS_COMMENT = "podway-edge";

/** Records we may hold; the rest of the 200 is for the zone's own records and Caddy's short-lived ACME TXT ones.
 * A pod over it is served by Fly, as before. Raise it with the Cloudflare plan (PODWAY_EDGE_DNS_BUDGET). */
export const RECORD_BUDGET = 180;

/** A served certificate is good enough to route visitors to: trusted by the public roots (a staging or
 * self-signed cert is not) and valid for at least 7 more days. Pure, for tests. */
export function certOk(authorized: boolean, validTo: string | undefined, now = Date.now()): boolean {
  const end = validTo ? Date.parse(validTo) : NaN;
  return authorized && Number.isFinite(end) && end - now > 7 * 24 * 60 * 60_000;
}

/** Handshake with the box AS a visitor of `host` would (SNI = host, IP = the box) and check what it
 * serves. The first handshake for a new pod also makes the box's Caddy issue that name's certificate
 * (DNS-01, so no DNS has to point at the box yet) — the next pass then sees it. */
export function tlsCertOk(ip: string, host: string, opts: { timeoutMs?: number; ca?: string | Buffer; port?: number } = {}): Promise<boolean> {
  return new Promise((resolve) => {
    const s = tls.connect({ host: ip, port: opts.port ?? 443, servername: host, ca: opts.ca, rejectUnauthorized: false });
    const done = (ok: boolean) => {
      s.destroy();
      resolve(ok);
    };
    s.setTimeout(opts.timeoutMs ?? 20_000, () => done(false));
    s.once("error", () => done(false));
    s.once("secureConnect", () => {
      const authorized = s.authorized && !tls.checkServerIdentity(host, s.getPeerCertificate());
      done(certOk(authorized, s.getPeerCertificate()?.valid_to));
    });
  });
}

export interface EdgeDnsDeps {
  zoneId: string;
  token: string;
  base: string;
  /** Live edge boxes: provider name → the box's public IPv4. */
  boxes: Record<string, string>;
  /** Most records to hold (default RECORD_BUDGET). Names earlier in `pods()` win. */
  budget?: number;
  pods: () => Promise<{ id: string; provider: string }[]>;
  fetch?: typeof fetch;
  /** Safety gate: may visitors of `host` be sent to `ip`? Default tlsCertOk. A name is published only
   * while it passes; a published name that fails is deleted (back to the Fly wildcard). */
  probe?: (ip: string, host: string) => Promise<boolean>;
}

interface CfRecord {
  id: string;
  name: string;
  content: string;
  comment?: string | null;
}

/** `PODWAY_EDGE_BOXES="incus-phx=216.106.184.218,incus=5.9.115.219"` → { provider: ip }. */
export function parseEdgeBoxes(raw: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (raw ?? "").split(",")) {
    const [box, ip] = part.split("=").map((s) => s.trim());
    if (box && ip && /^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) out[box] = ip;
  }
  return out;
}

export async function syncEdgeDns(
  d: EdgeDnsDeps,
): Promise<{ created: string[]; updated: string[]; deleted: string[]; gated: string[]; overBudget: number }> {
  const f = d.fetch ?? fetch;
  const api = `https://api.cloudflare.com/client/v4/zones/${d.zoneId}/dns_records`;
  const call = async (url: string, init: RequestInit = {}) => {
    const r = await f(url, {
      ...init,
      headers: { authorization: `Bearer ${d.token}`, "content-type": "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    const j = (await r.json()) as { success: boolean; result: unknown; result_info?: { total_pages?: number }; errors?: unknown };
    if (!j.success) throw new Error(`cloudflare ${init.method ?? "GET"} failed: ${JSON.stringify(j.errors)}`);
    return j;
  };

  const ours = new Map<string, CfRecord>();
  for (let page = 1; ; page++) {
    const j = await call(`${api}?type=A&per_page=1000&page=${page}`);
    for (const r of j.result as CfRecord[]) if (r.comment === EDGE_DNS_COMMENT) ours.set(r.name.toLowerCase(), r);
    if (page >= (j.result_info?.total_pages ?? 1)) break;
  }
  const want = new Map<string, string>();
  for (const p of await d.pods()) {
    const ip = d.boxes[p.provider];
    if (ip) want.set(`${p.id}.${d.base}`.toLowerCase(), ip);
  }

  // The gate (after the 2026-12-14 cut-over served ~10 min of TLS errors from a box without a cert):
  // only names whose box serves a valid public cert for them are published, checked every pass.
  const probe = d.probe ?? ((ip, host) => tlsCertOk(ip, host));
  const gated: string[] = [];
  const names = [...want.keys()];
  for (let i = 0; i < names.length; i += 8) {
    await Promise.all(
      names.slice(i, i + 8).map(async (name) => {
        if (!(await probe(want.get(name)!, name).catch(() => false))) gated.push(name);
      }),
    );
  }
  for (const name of gated) want.delete(name);
  gated.sort();

  const out = { created: [] as string[], updated: [] as string[], deleted: [] as string[], gated, overBudget: 0 };
  const body = (name: string, content: string) =>
    JSON.stringify({ type: "A", name, content, ttl: 60, proxied: false, comment: EDGE_DNS_COMMENT });
  for (const [name, r] of ours) {
    if (want.has(name)) continue;
    await call(`${api}/${r.id}`, { method: "DELETE" });
    out.deleted.push(name);
  }
  let held = ours.size - out.deleted.length;
  for (const [name, ip] of want) {
    const have = ours.get(name);
    if (!have) {
      if (held >= (d.budget ?? RECORD_BUDGET)) {
        out.overBudget++;
        continue;
      }
      held++;
      await call(api, { method: "POST", body: body(name, ip) });
      out.created.push(name);
    } else if (have.content !== ip) {
      await call(`${api}/${have.id}`, { method: "PUT", body: body(name, ip) });
      out.updated.push(name);
    }
  }
  return out;
}
