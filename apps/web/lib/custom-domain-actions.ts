"use server";

import { dnsZoneOf, type CustomDomainRecord, type DnsRecord, type RecordChecks } from "@podway/control-plane";
import { editionOss, requireUser } from "@/lib/session";
import { getPodService } from "@/lib/pod-service";
import { customDomainsProvisioned } from "@/lib/custom-domain-config";
import { customDomainService } from "@/lib/custom-domain-service";
import { cloudflareAccessToken } from "@/lib/cloudflare-connection";
import { deleteCustomDomainRecords, writeCustomDomainRecords } from "@/lib/cloudflare-dns";

/**
 * Server actions for custom domains (add-custom-domains). Cloud-only — every action gates on
 * !editionOss() and verifies the pod belongs to the caller before touching a domain. The edge
 * targets (the CNAME host + anycast IP the wizard tells owners to point at) come from env; they're
 * provisioned as infra (design.md) and default to sensible placeholders until that edge exists.
 */
const service = customDomainService;

async function assertOwnedPod(slug: string): Promise<string> {
  const user = await requireUser();
  if (editionOss()) throw new Error("Custom domains are a cloud feature.");
  // Hiding the row is presentation; this is the actual gate. A hand-crafted request must not be
  // able to create a domain that no edge can ever serve.
  if (!customDomainsProvisioned()) throw new Error("Custom domains aren't available yet.");
  // Throws not_found unless this user owns the pod — the authz gate for every domain action.
  await getPodService().getPod(user.id, slug);
  return user.id;
}

/** `zone` is the domain the owner manages at their DNS provider; record Names are shown relative to it. */
/** `checks` is a live per-record DNS check (null once the domain is live), for the wizard's progress. */
export type CustomDomainView = CustomDomainRecord & { records: DnsRecord[]; zone: string; checks: RecordChecks | null };

async function view(svc: ReturnType<typeof service>, d: CustomDomainRecord): Promise<CustomDomainView> {
  const zone = await dnsZoneOf(d.hostname);
  const checks = d.status === "active" ? null : await svc.checkRecords(d, zone).catch(() => null);
  // Both records found but not yet confirmed: confirm now (asks the edge for HTTPS) instead of waiting
  // for the minute poller, so step 3 starts as soon as the page sees the records.
  const cur = checks?.pointer && checks.txt && (d.status === "pending" || d.status === "error") ? ((await svc.verify(d.id)) ?? d) : d;
  return { ...cur, records: svc.dnsRecordsFor(cur), zone, checks };
}

/** What a connected Cloudflare did for this save/remove: "done", "failed" (records stay manual), or
 * undefined when the owner has no Cloudflare connection. */
type CloudflareResult = "done" | "failed" | undefined;

/**
 * cloudflare-stay-connected D4: with a stored connection, remove the old podway records and write the new
 * ones, so a domain change or a cancel needs no DNS work by hand. Best-effort: a failure never blocks the
 * domain change; the wizard still shows the records to add by hand.
 */
async function syncCloudflare(
  ownerId: string,
  svc: ReturnType<typeof service>,
  removed: CustomDomainRecord[],
  added: CustomDomainRecord[],
): Promise<{ cloudflare?: CloudflareResult; cloudflareError?: string }> {
  const token = await cloudflareAccessToken(ownerId).catch(() => null);
  if (!token) return {};
  const recs = (d: CustomDomainRecord) => svc.dnsRecordsFor(d).map((r) => ({ type: r.type, name: r.name, value: r.value }));
  let ok = true;
  for (const d of removed) ok = (await deleteCustomDomainRecords(token, d.hostname, recs(d))).ok && ok;
  if (added.length) {
    const w = await writeCustomDomainRecords(token, added[0].hostname, added.flatMap(recs));
    // The write's own line (what blocks it + the next step) beats a generic "could not update".
    if (!w.ok) return { cloudflare: "failed", cloudflareError: w.message };
  }
  return { cloudflare: ok ? "done" : "failed" };
}

/** The pod's domains + the DNS records to show for each (for the Settings row + the wizard). */
export async function listCustomDomains(slug: string): Promise<CustomDomainView[]> {
  await assertOwnedPod(slug);
  const svc = service();
  const domains = await svc.listForPod(slug);
  return Promise.all(domains.map((d) => view(svc, d)));
}

/** Set the pod's domain: replaces what it had. With `alias` (bare domain + www, 2026-10-18) the second
 * name is added too and redirects to `hostname`, the main one. */
export async function addCustomDomain(
  slug: string,
  hostname: string,
  alias?: string,
): Promise<
  | { ok: true; domain: CustomDomainView; cloudflare?: CloudflareResult; cloudflareError?: string; aliasError?: string }
  | { ok: false; error: string }
> {
  const ownerId = await assertOwnedPod(slug);
  const svc = service();
  const old = await svc.listForPod(slug);
  for (const d of old) await svc.remove(ownerId, d.id); // one address per pod
  const r = await svc.add(ownerId, slug, hostname);
  if (!r.ok) {
    await syncCloudflare(ownerId, svc, old, []);
    return r;
  }
  // A custom domain is a public address: a private preview turns it into a 404 for every visitor
  // (owner, 2026-10-27). The wizard says so before Continue; the lock is in setPodPreviewPublic.
  await getPodService().setPreviewPublic(ownerId, slug, true);
  const a = alias ? await svc.add(ownerId, slug, alias, { redirectTo: r.domain.hostname }) : null;
  const cf = await syncCloudflare(ownerId, svc, old, [r.domain, ...(a?.ok ? [a.domain] : [])]);
  return {
    ok: true,
    domain: await view(svc, r.domain),
    ...cf,
    ...(a && !a.ok ? { aliasError: a.error } : {}),
  };
}

/** Remove the domain — and the second name of its pair, which only exists to redirect to it. */
export async function removeCustomDomain(slug: string, id: string): Promise<{ ok: true; cloudflare?: CloudflareResult }> {
  const ownerId = await assertOwnedPod(slug);
  const svc = service();
  const all = await svc.listForPod(slug);
  const main = all.find((d) => d.id === id);
  const gone = all.filter((d) => d.id === id || (main && d.redirectTo === main.hostname));
  for (const d of gone) await svc.remove(ownerId, d.id);
  const { cloudflare } = await syncCloudflare(ownerId, svc, gone, []);
  return cloudflare ? { ok: true, cloudflare } : { ok: true };
}


/** The pod's uptime check (cockpit "Uptime" row): the path Podway opens on the live domain every 5 min
 * (empty or "/" = the home page) and the status it must answer (empty = any 2xx/3xx). */
export async function setUptimeCheck(slug: string, path: string, expectStatus: string): Promise<{ ok: true } | { ok: false; error: string }> {
  await assertOwnedPod(slug);
  const p = path.trim() || "/";
  const st = expectStatus.trim();
  try {
    await service().setUptimeCheck(slug, p, st ? Number(st) : null);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Could not save." };
  }
}
