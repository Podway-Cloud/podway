import "server-only";
import { createLogger } from "@podway/shared/log";
import { cloudflareBlockMessage, type CloudflareBlock } from "@/lib/cloudflare-dns-copy";

const log = createLogger("web-cloudflare-dns");

/**
 * Cloudflare DNS write — turns the owner's access token (stored encrypted, lib/cloudflare-connection.ts)
 * into the two records a custom domain needs, written into the owner's zone, and removes them again. Idempotent: an existing record of the same name+type is
 * updated in place (never duplicated), and a CNAME the owner flipped to proxied is corrected back to
 * DNS only. We touch ONLY the two podway records; nothing else in the zone is read for modification.
 *
 * The token is passed in and used here — it is never logged and never returned in an error. Errors are mapped to typed reasons so the wizard can explain what happened.
 */

const API_PROD = "https://api.cloudflare.com/client/v4";
/** The browser tests point this at a local fake Cloudflare. Double-gated (PODWAY_TEST_LOGIN too), so
 * production can never send an owner's token anywhere else. */
function api(): string {
  const fake = process.env.PODWAY_TEST_LOGIN === "1" ? process.env.PODWAY_FAKE_CLOUDFLARE_API : undefined;
  return fake || API_PROD;
}

export type CloudflareWriteReason = "not_on_cloudflare" | "scope" | "blocked" | "api_error";

export type CloudflareWriteResult =
  | { ok: true; zone: string; written: number }
  /** `message` is the owner-facing line (Cloudflare's own text for api_error); `block` says what blocks a write. */
  | { ok: false; reason: CloudflareWriteReason; message: string; block?: CloudflareBlock };

/** A record to upsert. `content` is the record value; `proxied` applies only to A/CNAME (DNS only). */
export interface RecordInput {
  type: string; // "CNAME" | "A" | "AAAA" | "TXT"
  name: string; // full record name, e.g. "app.acme.com" or "_podway-challenge.app.acme.com"
  value: string;
}

interface CfEnvelope<T> {
  success: boolean;
  errors?: Array<{ code?: number; message?: string }>;
  result?: T;
}

async function cf<T>(
  token: string,
  path: string,
  init?: RequestInit,
): Promise<{ status: number; body: CfEnvelope<T> }> {
  const res = await fetch(`${api()}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
    signal: AbortSignal.timeout(10_000),
  });
  const body = (await res.json().catch(() => ({ success: false }))) as CfEnvelope<T>;
  return { status: res.status, body };
}

/** Suffix candidates of a hostname, longest first up to 4 labels — covers `co.uk`-style zones without a
 * public-suffix list: we try `a.b.example.co.uk` → `example.co.uk` → `co.uk`, first that resolves wins. */
function zoneCandidates(hostname: string): string[] {
  const labels = hostname.split(".").filter(Boolean);
  const out: string[] = [];
  for (let take = 2; take <= Math.min(labels.length, 4); take++) {
    out.push(labels.slice(-take).join("."));
  }
  return out;
}

/** Find the Cloudflare zone that owns `hostname` on the authorized account. Returns null if none match
 * (the domain isn't on this Cloudflare account) — the caller turns that into a clean fallback. */
async function resolveZone(
  token: string,
  hostname: string,
): Promise<{ id: string; name: string; accountId?: string } | null | { scopeError: string }> {
  for (const name of zoneCandidates(hostname)) {
    const { status, body } = await cf<Array<{ id: string; name: string; account?: { id?: string } }>>(
      token,
      `/zones?name=${encodeURIComponent(name)}`,
    );
    // A 403 with an authentication/permission error means the token lacks zone.read — a scope problem,
    // not "domain not found". Surface it distinctly so the owner gets the right message.
    if (status === 403) return { scopeError: body.errors?.[0]?.message || "insufficient scope" };
    const hit = body.result?.[0];
    if (hit) return { id: hit.id, name: hit.name, accountId: hit.account?.id };
  }
  return null;
}

interface CfRecord {
  id: string;
  type: string;
  name: string;
  proxied?: boolean;
  meta?: { read_only?: boolean; origin_worker_id?: string };
}

const POINTER = new Set(["A", "AAAA", "CNAME"]);

/**
 * What stops Podway writing `rec` next to the records already at its name, or null. A read-only record
 * (a Worker Custom Domain, or another Cloudflare product) can't be changed and owns the name; a CNAME can't
 * share a name with any other record (proxied or not), and nothing can share a name with a CNAME. A record
 * of the SAME type is not a blocker: we update it in place (and correct proxied → DNS only).
 */
function blockerFor(rec: RecordInput, existing: CfRecord[]): Omit<CloudflareBlock, "names"> | null {
  const managed = existing.find((e) => e.meta?.read_only || e.meta?.origin_worker_id);
  if (managed && POINTER.has(rec.type)) return { reason: managed.meta?.origin_worker_id ? "worker_domain" : "managed" };
  const clash = existing.find((e) => e.type !== rec.type && (rec.type === "CNAME" || e.type === "CNAME"));
  return clash ? { reason: "conflict", type: clash.type } : null;
}

/** The Worker serving `hostname`, by name — only when the token may read Workers; undefined otherwise. */
async function workerFor(token: string, accountId: string | undefined, hostname: string): Promise<string | undefined> {
  if (!accountId) return undefined;
  try {
    const { body } = await cf<Array<{ hostname?: string; service?: string }>>(
      token,
      `/accounts/${encodeURIComponent(accountId)}/workers/domains?hostname=${encodeURIComponent(hostname)}`,
    );
    return body.success ? body.result?.find((d) => d.hostname === hostname)?.service : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Write the custom domain's records into Cloudflare. `hostname` is the domain (its zone is resolved
 * from it); `records` are the exact records the wizard shows. A CNAME/A record is written DNS-only
 * (`proxied:false`) — a proxied CNAME breaks HTTPS issuance.
 */
export async function writeCustomDomainRecords(
  token: string,
  hostname: string,
  records: RecordInput[],
): Promise<CloudflareWriteResult> {
  try {
    const zone = await resolveZone(token, hostname);
    if (zone && "scopeError" in zone) {
      return { ok: false, reason: "scope", message: "Podway wasn't granted permission to read your zones." };
    }
    if (!zone) {
      return {
        ok: false,
        reason: "not_on_cloudflare",
        message: `${hostname} isn't a zone on the Cloudflare account you picked.`,
      };
    }
    // Preflight: read what is already at every name first, so a blocked name writes NOTHING (not half a pair).
    const plan: Array<{ rec: RecordInput; existingId?: string }> = [];
    const blocks: CloudflareBlock[] = [];
    for (const r of records) {
      const { body } = await cf<CfRecord[]>(token, `/zones/${zone.id}/dns_records?name=${encodeURIComponent(r.name)}`);
      const existing = (body.result ?? []).filter((e) => e.name === r.name);
      const b = blockerFor(r, existing);
      if (b) blocks.push({ ...b, names: [r.name] });
      else plan.push({ rec: r, existingId: existing.find((e) => e.type === r.type)?.id });
    }
    if (blocks.length) {
      for (const b of blocks) if (b.reason === "worker_domain") b.worker = await workerFor(token, zone.accountId, b.names[0]);
      // One line for every name blocked the same way (dedistock.com AND www.dedistock.com → one Worker).
      const [first] = blocks;
      const same = (b: CloudflareBlock) => b.reason === first.reason && b.type === first.type && b.worker === first.worker;
      const block: CloudflareBlock = { ...first, names: [...new Set(blocks.filter(same).flatMap((b) => b.names))] };
      return fail("blocked", cloudflareBlockMessage(block), hostname, block);
    }
    let written = 0;
    for (const { rec: r, existingId } of plan) {
      const proxied = POINTER.has(r.type) ? false : undefined; // DNS only: our edge issues the cert
      const body = JSON.stringify({ type: r.type, name: r.name, content: r.value, ttl: 1, ...(proxied === undefined ? {} : { proxied }) });
      const res = existingId
        ? await cf(token, `/zones/${zone.id}/dns_records/${existingId}`, { method: "PUT", body })
        : await cf(token, `/zones/${zone.id}/dns_records`, { method: "POST", body });
      if (!res.body.success) {
        const e = res.body.errors?.[0];
        return fail("api_error", e?.message || `Cloudflare rejected the ${r.type} record for ${r.name} (${res.status}).`, hostname);
      }
      written++;
    }
    return { ok: true, zone: zone.name, written };
  } catch (e) {
    return fail("api_error", e instanceof Error ? e.message : "Cloudflare API error", hostname);
  }
}

/** A failed write, logged with its reason and Cloudflare's own message (never the token: cf() keeps it in a header). */
function fail(reason: CloudflareWriteReason, message: string, hostname: string, block?: CloudflareBlock): CloudflareWriteResult {
  log.warn("cf_dns_write_failed", { hostname, reason, message: message.slice(0, 300), ...(block ? { block } : {}) });
  return { ok: false, reason, message, ...(block ? { block } : {}) };
}

/**
 * Remove the podway records of a domain that is being cancelled, disconnected or replaced
 * (cloudflare-stay-connected D4). Deletes ONLY a record whose type, name AND content match what Podway
 * asked for — a record the owner changed by hand (another target) is left alone. Best-effort: a domain
 * not on this account is "nothing to do", not an error.
 */
export async function deleteCustomDomainRecords(
  token: string,
  hostname: string,
  records: RecordInput[],
): Promise<CloudflareWriteResult> {
  try {
    const zone = await resolveZone(token, hostname);
    if (zone && "scopeError" in zone) {
      return { ok: false, reason: "scope", message: "Podway wasn't granted permission to read your zones." };
    }
    if (!zone) return { ok: true, zone: "", written: 0 };
    const norm = (v: string) => v.replace(/^"|"$/g, "").replace(/\.$/, "").toLowerCase();
    let removed = 0;
    for (const r of records) {
      const q = `/zones/${zone.id}/dns_records?type=${encodeURIComponent(r.type)}&name=${encodeURIComponent(r.name)}`;
      const { body } = await cf<Array<{ id: string; content: string }>>(token, q);
      for (const hit of body.result ?? []) {
        if (norm(hit.content) !== norm(r.value)) continue;
        const del = await cf(token, `/zones/${zone.id}/dns_records/${hit.id}`, { method: "DELETE" });
        if (del.body.success) removed++;
      }
    }
    return { ok: true, zone: zone.name, written: removed };
  } catch (e) {
    return { ok: false, reason: "api_error", message: e instanceof Error ? e.message : "Cloudflare API error" };
  }
}
