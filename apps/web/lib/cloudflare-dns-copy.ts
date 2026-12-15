/**
 * What blocks Podway from writing a custom domain's records into Cloudflare, and the one line that tells
 * the owner what to do about it. Shared by the server (writeCustomDomainRecords' message) and the wizard
 * (which rebuilds the line from the OAuth callback's ?cf=blocked params), so both say the same thing.
 */
export type CloudflareBlockReason = "worker_domain" | "managed" | "conflict";

export interface CloudflareBlock {
  reason: CloudflareBlockReason;
  /** The record names that are blocked (e.g. ["dedistock.com", "www.dedistock.com"]). */
  names: string[];
  /** conflict: the type of the record already there (e.g. "CNAME"). */
  type?: string;
  /** worker_domain: the Worker's name, when the token may read it. */
  worker?: string;
}

const join = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0] ?? "");

export function cloudflareBlockMessage(b: CloudflareBlock): string {
  const n = join(b.names);
  const is = b.names.length > 1 ? "are" : "is";
  if (b.reason === "worker_domain") {
    return b.worker
      ? `${n} ${is} used by your Cloudflare Worker "${b.worker}". In Cloudflare, open Workers → ${b.worker} → Settings → Domains & Routes, remove ${n}, then click Add records now.`
      : `${n} ${is} used by one of your Cloudflare Workers. In Cloudflare, open Workers, find the one with this domain, remove ${n} under Settings → Domains & Routes, then click Add records now.`;
  }
  if (b.reason === "managed") {
    return `${n} ${b.names.length > 1 ? "have records" : "has a record"} that another Cloudflare product manages, so Podway can't change it. Remove it in Cloudflare, then click Add records now.`;
  }
  const t = b.type ?? "different";
  const article = /^[AEFHILMNORSX]/.test(t) ? "an" : "a"; // read as letters: "an A", "an MX", "a CNAME"
  return `${n} already ${b.names.length > 1 ? "have" : "has"} ${article} ${t} record. Delete it in Cloudflare DNS, then click Add records now.`;
}

/** Rebuild a block from URL params (the callback's redirect). Anything malformed → null (generic copy). */
export function cloudflareBlockFromParams(p: { get(k: string): string | null }): CloudflareBlock | null {
  const reason = p.get("cfreason");
  if (reason !== "worker_domain" && reason !== "managed" && reason !== "conflict") return null;
  const names = (p.get("cfname") ?? "").split(",").filter((s) => /^[a-z0-9_.-]{1,253}$/.test(s)).slice(0, 4);
  if (!names.length) return null;
  const type = p.get("cftype") ?? undefined;
  const worker = p.get("cfworker") ?? undefined;
  return {
    reason,
    names,
    ...(type && /^[A-Z]{1,10}$/.test(type) ? { type } : {}),
    ...(worker && /^[A-Za-z0-9_-]{1,63}$/.test(worker) ? { worker } : {}),
  };
}
