import { eq, and, inArray, isNull, type Database } from "@podway/db";
import { customDomains, podEvents, pods, user } from "@podway/db";
import { normalizeHostname, recordTypeFor } from "@podway/shared";
import { randomBytes } from "node:crypto";
import { noCertIssuer, type CertIssuer } from "./cert-issuer.js";
import { opsPodLabel, opsText } from "./ops-alert.js";
import { uptimePct, type UptimeState } from "./domain-uptime.js";

/**
 * Custom domains (add-custom-domains) — the control-plane surface: add/list/remove a hostname on a
 * pod, and the DNS records the owner must add. Cloud-only feature; callers gate on !editionOss().
 * The DNS-verify poller + cert issuance live in the gateway/edge (infra-gated); this owns the data +
 * the record instructions the wizard shows.
 */

/** How long a new domain's missing records count as "waiting for DNS" (pending) before they are an error. */
export const DNS_WAIT_MS = 60 * 60_000;

export type CustomDomainStatus = "pending" | "verifying" | "active" | "error" | "disabled";
export type CustomDomainCertStatus = "none" | "issued" | "renewing" | "failed";

/** Per-record DNS result. `txtAt`: the full name where a misplaced TXT challenge was found, else null. */
export interface RecordChecks {
  pointer: boolean;
  txt: boolean;
  aaaaMissing: boolean;
  txtAt: string | null;
}

export interface CustomDomainRecord {
  id: string;
  podId: string;
  ownerId: string;
  hostname: string;
  recordType: "cname" | "a";
  status: CustomDomainStatus;
  verifyToken: string;
  verifiedAt: string | null;
  certStatus: CustomDomainCertStatus;
  certNotAfter: string | null;
  error: string | null;
  /** Bare domain + www: this name redirects (308) to that main hostname. Null = it serves the pod. */
  redirectTo: string | null;
  /** Uptime check (domain-uptime.ts): the owner's path (null = "/") and expected status (null = any 2xx/3xx). */
  uptimePath: string | null;
  uptimeExpectStatus: number | null;
  /** The last outside check, an open incident and the 24 h uptime % — null before the first check. */
  uptime: { last: NonNullable<UptimeState["last"]>; downSince: string | null; pct24h: number | null } | null;
  createdAt: string;
}

/** A valid uptime check path: starts with "/", no spaces, at most 200 characters. */
export const validUptimePath = (p: string): boolean => /^\/[^\s]{0,199}$/.test(p);

/**
 * DNS lookups the verifier needs — injectable so it's testable without touching the network. The
 * default (nodeDnsResolver) asks the zone's authoritative nameservers, falling back to node:dns/promises.
 */
export interface DnsResolver {
  resolveCname(name: string): Promise<string[]>;
  resolveA(name: string): Promise<string[]>;
  resolveTxt(name: string): Promise<string[]>;
  /** IPv6 lookup for a bare domain's AAAA record (optional: older fakes in tests do not have it). */
  resolveAAAA?(name: string): Promise<string[]>;
}

/** A DNS record to display in the setup wizard. */
export interface DnsRecord {
  type: "CNAME" | "A" | "AAAA" | "TXT";
  /** The host/name to create the record on. */
  name: string;
  /** The value to point it at. */
  value: string;
  /** Owner-facing label ("CNAME", "A · root domain", "TXT · ownership"). */
  label: string;
}

const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);

function uptimeView(s: UptimeState | null): CustomDomainRecord["uptime"] {
  return s?.last ? { last: s.last, downSince: s.downSince, pct24h: uptimePct(s, Date.now()) } : null;
}

function toRecord(row: typeof customDomains.$inferSelect): CustomDomainRecord {
  return {
    id: row.id,
    podId: row.podId,
    ownerId: row.ownerId,
    hostname: row.hostname,
    recordType: row.recordType as "cname" | "a",
    status: row.status as CustomDomainStatus,
    verifyToken: row.verifyToken,
    verifiedAt: iso(row.verifiedAt),
    certStatus: row.certStatus as CustomDomainCertStatus,
    certNotAfter: iso(row.certNotAfter),
    error: row.error,
    redirectTo: row.redirectTo ?? null,
    uptimePath: row.uptimePath ?? null,
    uptimeExpectStatus: row.uptimeExpectStatus ?? null,
    uptime: uptimeView(row.uptime as UptimeState | null),
    createdAt: iso(row.createdAt) ?? new Date().toISOString(),
  };
}

/** The system resolver — node:dns/promises (the host's caching resolver). Returns [] for a name that
 *  doesn't resolve. It is the FALLBACK: a caching resolver remembers a "not found" from before the owner
 *  created the records for the zone's negative TTL (30 min on mgorsky.net, 2026-10-28). */
export const systemDnsResolver: DnsResolver = {
  async resolveCname(name) {
    const dns = await import("node:dns/promises");
    return dns.resolveCname(name).catch(() => []);
  },
  async resolveA(name) {
    const dns = await import("node:dns/promises");
    return dns.resolve4(name).catch(() => []);
  },
  async resolveTxt(name) {
    const dns = await import("node:dns/promises");
    return dns.resolveTxt(name).then((rows) => rows.map((r) => r.join(""))).catch(() => []);
  },
  async resolveAAAA(name) {
    const dns = await import("node:dns/promises");
    return dns.resolve6(name).catch(() => []);
  },
};

/** What the authoritative path needs. `at(ips)` answers like a DnsResolver but THROWS on a transport /
 *  refusal error (an empty answer — NXDOMAIN or no such record — is a real answer: []). */
export interface AuthoritativeDeps {
  resolveNs(name: string): Promise<string[]>;
  resolveIps(host: string): Promise<string[]>;
  at(ips: string[]): Required<DnsResolver>;
  fallback: DnsResolver;
  now?: () => number;
}

const NS_TTL_MS = 5 * 60_000;

/**
 * Ask the zone's AUTHORITATIVE nameservers directly, so a negative answer cached before the owner made
 * the records cannot hide them. The zone is the first name, walking up from the queried one, that has
 * NS records. Any failure of this path falls back to `deps.fallback` — never worse than the system
 * resolver. ponytail: IPv4 nameserver addresses only; add AAAA if the edge ever runs IPv6-only.
 */
export function authoritativeDnsResolver(deps: AuthoritativeDeps): DnsResolver {
  const now = deps.now ?? Date.now;
  const zones = new Map<string, { ips: string[]; at: number }>();
  async function serversFor(name: string): Promise<string[]> {
    const labels = name.replace(/\.$/, "").toLowerCase().split(".");
    for (let i = 0; i < labels.length - 1; i++) {
      const zone = labels.slice(i).join(".");
      const hit = zones.get(zone);
      if (hit && now() - hit.at < NS_TTL_MS) return hit.ips;
      const ns = await deps.resolveNs(zone).catch(() => []);
      if (!ns.length) continue;
      const ips = (await Promise.all(ns.map((h) => deps.resolveIps(h).catch(() => [])))).flat();
      if (!ips.length) throw new Error(`no address for the nameservers of ${zone}`);
      zones.set(zone, { ips, at: now() });
      return ips;
    }
    throw new Error(`no zone found for ${name}`);
  }
  const via =
    <K extends keyof DnsResolver>(k: K) =>
    async (name: string): Promise<string[]> => {
      try {
        return await deps.at(await serversFor(name))[k](name);
      } catch {
        return (await deps.fallback[k]?.(name)) ?? [];
      }
    };
  return { resolveCname: via("resolveCname"), resolveA: via("resolveA"), resolveTxt: via("resolveTxt"), resolveAAAA: via("resolveAAAA") };
}

/**
 * The DNS zone a hostname lives in: the first name, walking up from it, that has NS records. This is
 * what a DNS provider's Name field is relative to (crm.ogo.co.il → zone ogo.co.il → Name "crm"); the
 * old "last two labels" guess gave "crm.ogo" for every co.il / co.uk style domain (owner, 2026-11-02).
 * Falls back to the last two labels when DNS gives no answer.
 */
export async function dnsZoneOf(
  hostname: string,
  resolveNs: (name: string) => Promise<string[]> = async (n) => (await import("node:dns/promises")).resolveNs(n),
): Promise<string> {
  const labels = hostname.replace(/\.$/, "").toLowerCase().split(".");
  for (let i = 0; i < labels.length - 1; i++) {
    const zone = labels.slice(i).join(".");
    if ((await resolveNs(zone).catch(() => [])).length) return zone;
  }
  return labels.slice(-2).join(".");
}

/** "No such name / no such record" from node:dns — a real answer, not a failure. */
const noRecords = (e: { code?: string }) => {
  if (e?.code === "ENOTFOUND" || e?.code === "ENODATA") return [] as string[];
  throw e;
};

/** The default resolver: authoritative nameservers first, the system resolver as the fallback. */
export const nodeDnsResolver: DnsResolver = authoritativeDnsResolver({
  resolveNs: async (name) => (await import("node:dns/promises")).resolveNs(name),
  resolveIps: async (host) => (await import("node:dns/promises")).resolve4(host),
  at(ips) {
    // Built lazily per call: cheap, and a module-level `new Resolver()` would run at import time.
    const load = import("node:dns/promises").then(({ Resolver }) => {
      const r = new Resolver({ timeout: 3000, tries: 2 });
      r.setServers(ips);
      return r;
    });
    return {
      resolveCname: async (n) => (await load).resolveCname(n).catch(noRecords),
      resolveA: async (n) => (await load).resolve4(n).catch(noRecords),
      resolveAAAA: async (n) => (await load).resolve6(n).catch(noRecords),
      resolveTxt: async (n) => (await load).resolveTxt(n).then((rows) => rows.map((r) => r.join("")), noRecords),
    };
  },
  fallback: systemDnsResolver,
});

export class CustomDomainService {
  constructor(
    private db: Database,
    /** The stable edge targets shown to owners — provisioned as infra (see design.md). */
    /** anycastIp6: the edge's IPv6. A bare domain needs an AAAA record to it too — Fly will not issue
     * its certificate on the A record alone (ulpan-ivrit.de sat "Not verified", 2026-10-18). */
    private edge: { cnameTarget: string; anycastIp: string; anycastIp6?: string },
    private resolver: DnsResolver = nodeDnsResolver,
    /** Issues/revokes the TLS cert. Defaults to a no-op, so an unprovisioned edge never
     *  pretends a domain went live. */
    private certs: CertIssuer = noCertIssuer,
    /** Ops alert sink (the web passes notifyOps). Best-effort; default no-op. */
    private notify: (text: string) => Promise<void> = async () => {},
  ) {}

  /** Add a hostname to a pod. Validates + de-dupes; the row starts `pending` until DNS verifies. */
  async add(
    ownerId: string,
    podId: string,
    rawHostname: string,
    /** The second name of a bare domain + www pair: it redirects here (a hostname on the same pod). */
    opts: { redirectTo?: string } = {},
  ): Promise<{ ok: true; domain: CustomDomainRecord } | { ok: false; error: string }> {
    const hostname = normalizeHostname(rawHostname);
    if (!hostname) {
      return { ok: false, error: "That doesn't look like a domain — try something like app.acme.com." };
    }
    const clash = await this.db.select().from(customDomains).where(eq(customDomains.hostname, hostname));
    if (clash.length > 0) {
      return { ok: false, error: "That domain is already connected to a pod." };
    }
    const id = randomBytes(12).toString("hex");
    // "pw-", not "pb-": this token is published in a CUSTOMER'S DNS zone, so the old podbay
    // initials would have outlived the rename in other people's records.
    const verifyToken = "pw-" + randomBytes(16).toString("hex");
    await this.db.insert(customDomains).values({
      id,
      podId,
      ownerId,
      hostname,
      recordType: recordTypeFor(hostname),
      status: "pending",
      verifyToken,
      certStatus: "none",
      redirectTo: opts.redirectTo ? normalizeHostname(opts.redirectTo) : null,
    });
    const domain = await this.get(id);
    return domain ? { ok: true, domain } : { ok: false, error: "Could not save the domain — try again." };
  }

  async get(id: string): Promise<CustomDomainRecord | null> {
    const rows = await this.db.select().from(customDomains).where(eq(customDomains.id, id));
    return rows[0] ? toRecord(rows[0]) : null;
  }

  async listForPod(podId: string): Promise<CustomDomainRecord[]> {
    const rows = await this.db.select().from(customDomains).where(eq(customDomains.podId, podId));
    return rows.map(toRecord);
  }

  /** The pod's uptime check (cockpit): path + expected status on its main domain(s). Caller checks ownership. */
  async setUptimeCheck(podId: string, path: string | null, expectStatus: number | null): Promise<void> {
    if (path !== null && !validUptimePath(path)) throw new Error("The path must start with / and have no spaces.");
    if (expectStatus !== null && !(Number.isInteger(expectStatus) && expectStatus >= 100 && expectStatus <= 599))
      throw new Error("The status must be a number from 100 to 599.");
    await this.db
      .update(customDomains)
      .set({ uptimePath: path === "/" ? null : path, uptimeExpectStatus: expectStatus })
      .where(and(eq(customDomains.podId, podId), isNull(customDomains.redirectTo)));
  }

  /** Remove a domain (scoped to its owner). Frees the hostname for reuse. */
  /** `by`: the user id who removed it, or "pod_deleted". Every removal leaves a pod_events row
   *  ("domain_removed"), a log line and an ops alert — school.mgorsky.net vanished with no trace (2026-11-29). */
  async remove(ownerId: string, id: string, by: string = ownerId, podName?: string | null): Promise<void> {
    // Revoke BEFORE deleting the row: if revocation throws, the row survives and the next removal
    // can retry. Deleting first would strand a live certificate for a hostname we no longer serve,
    // and nothing would ever clean it up.
    const domain = await this.get(id);
    if (domain && domain.ownerId === ownerId) await this.certs.revoke(domain.hostname).catch(() => undefined);
    const gone = await this.db
      .delete(customDomains)
      .where(and(eq(customDomains.id, id), eq(customDomains.ownerId, ownerId)))
      .returning({ id: customDomains.id });
    if (domain && gone.length) await this.recordRemoval(domain, by, podName).catch((e) => console.warn(`custom_domain_removal_audit_failed host=${domain.hostname} err=${e instanceof Error ? e.message : String(e)}`));
  }

  private async recordRemoval(d: CustomDomainRecord, by: string, podName?: string | null): Promise<void> {
    const at = new Date();
    await this.db.insert(podEvents).values({
      id: randomBytes(12).toString("hex"),
      podId: d.podId,
      ownerId: d.ownerId,
      type: "domain_removed",
      at,
      meta: { hostname: d.hostname, by, at: at.toISOString() },
    });
    console.log(JSON.stringify({ level: "info", svc: "custom-domains", event: "domain_removed", hostname: d.hostname, podId: d.podId, ownerId: d.ownerId, by }));
    const name = podName ?? (await this.db.select({ name: pods.name }).from(pods).where(eq(pods.id, d.podId)))[0]?.name ?? d.podId;
    const who = by === "pod_deleted"
      ? "pod deleted"
      : ((await this.db.select({ name: user.name }).from(user).where(eq(user.id, by)))[0]?.name ?? by);
    await this.notify(opsText(`Custom domain removed: ${d.hostname} from pod ${opsPodLabel({ id: d.podId, name })} by ${who}`, "Nothing — for the record.")).catch(() => undefined);
  }

  /** The pod was deleted: revoke + remove every domain it had, so no row or certificate outlives it
   *  (and the hostname is free to connect elsewhere). Same revoke-before-delete order as remove().
   *  `podName`: the pod row is already gone by then, so the caller passes its name for the alert. */
  async removeForPod(podId: string, podName?: string | null): Promise<void> {
    for (const d of await this.listForPod(podId)) await this.remove(d.ownerId, d.id, "pod_deleted", podName);
  }

  /**
   * Advance a DNS-verified domain to LIVE once the edge has actually issued its certificate.
   * This is the only path to `active` — a domain is not live because DNS is right, it is live
   * because HTTPS works. Called by the owner's "re-check" and the background poller.
   */
  async refreshCert(id: string): Promise<CustomDomainRecord | null> {
    const domain = await this.get(id);
    if (!domain) return null;
    if (domain.status !== "verifying" && domain.status !== "active") return domain;

    const state = await this.certs.state(domain.hostname).catch((e) => (warnCert("state", domain.hostname, e), null));
    if (state === null) return domain; // edge unreachable: report nothing rather than a wrong thing
    const now = new Date();
    if (state === "issued") {
      await this.db.update(customDomains)
        .set({ status: "active", certStatus: "issued", error: null, lastCheckedAt: now })
        .where(eq(customDomains.id, id));
    } else if (state === "failed") {
      await this.db.update(customDomains)
        .set({ status: "error", certStatus: "failed", error: "We couldn't get a certificate for this domain.", lastCheckedAt: now })
        .where(eq(customDomains.id, id));
    } else {
      // still pending — retry issuance, since an `addCertificate` may have been lost
      await this.certs.issue(domain.hostname).catch((e) => warnCert("issue", domain.hostname, e));
      // Say WHY it is stuck (a CAA record, 2026-12-22) but stay `verifying`: it is not failed and the poller
      // keeps trying. An unreadable reason (undefined) leaves the last one in place.
      const error =
        domain.status === "verifying" && state === "pending"
          ? await this.certs.pendingReason?.(domain.hostname).catch((e) => warnCert("reason", domain.hostname, e))
          : undefined;
      await this.db.update(customDomains).set({ error, lastCheckedAt: now }).where(eq(customDomains.id, id));
    }
    return this.get(id);
  }

  /**
   * One DNS check per record, for the wizard's per-record status (owner, 2026-11-02) and for verify().
   * With `zone`, a TXT that is missing at its name is also looked for at the two names a provider makes
   * from a wrong Name field (the full name, or the old "last two labels" hint), so the wizard can say
   * where it went. Read-only: writes nothing.
   */
  async checkRecords(domain: CustomDomainRecord, zone?: string): Promise<RecordChecks> {
    const txtName = `_podway-challenge.${domain.hostname}`;
    const txt = (await this.resolver.resolveTxt(txtName)).includes(domain.verifyToken);
    let pointer: boolean;
    let aaaaMissing = false;
    if (domain.recordType === "a") {
      pointer = (await this.resolver.resolveA(domain.hostname)).includes(this.edge.anycastIp);
      const ip6 = this.edge.anycastIp6?.toLowerCase();
      if (pointer && ip6 && this.resolver.resolveAAAA) {
        aaaaMissing = !(await this.resolver.resolveAAAA(domain.hostname)).some((v) => v.toLowerCase() === ip6);
        pointer = !aaaaMissing;
      }
    } else {
      const target = this.edge.cnameTarget.replace(/\.$/, "").toLowerCase();
      pointer = (await this.resolver.resolveCname(domain.hostname)).some(
        (c) => c.replace(/\.$/, "").toLowerCase() === target,
      );
    }
    let txtAt: string | null = null;
    if (!txt && zone) {
      const guess = domain.hostname.split(".").slice(0, -2).join(".");
      const wrong = [`${txtName}.${zone}`, ...(guess ? [`_podway-challenge.${guess}.${zone}`] : [])];
      for (const name of new Set(wrong)) {
        if (name !== txtName && (await this.resolver.resolveTxt(name)).includes(domain.verifyToken)) {
          txtAt = name;
          break;
        }
      }
    }
    return { pointer, txt, aaaaMissing, txtAt };
  }

  /**
   * Check a domain's DNS: does the CNAME/A point at us AND the TXT ownership challenge resolve? On
   * success it advances to `verifying` (DNS confirmed — the edge then issues the cert + flips it to
   * `active`); on failure it stays `pending` while the domain is new and never verified (DNS_WAIT_MS),
   * else records an `error` with the reason and the fix. Never regresses an already-`active` domain (the
   * edge owns that transition). Runs on the owner's "re-check" and on the background poller.
   */
  async verify(id: string): Promise<CustomDomainRecord | null> {
    const domain = await this.get(id);
    if (!domain) return null;
    if (domain.status === "active") return domain; // the edge owns "active"

    const { pointer: pointerOk, txt: txtOk, aaaaMissing } = await this.checkRecords(domain);

    const now = new Date();
    if (txtOk && pointerOk) {
      // DNS is right, so ask the edge for the certificate NOW. Idempotent, and deliberately
      // best-effort: a transient API failure must not flip a correctly-configured domain to
      // `error` in front of its owner — the next poll retries.
      await this.certs.issue(domain.hostname).catch((e) => warnCert("issue", domain.hostname, e));
    }
    // A freshly added domain whose records aren't visible yet is WAITING, not broken: DNS takes
    // minutes to propagate and the owner usually adds the domain here before the records there
    // (a creator hit a red error on video that cleared itself 2 min later, 2026-12-13). It stays
    // `pending` for DNS_WAIT_MS; only then — or once it had verified and then broke — is it `error`.
    const waiting = !domain.verifiedAt && Date.now() - Date.parse(domain.createdAt) < DNS_WAIT_MS;
    const patch = txtOk && pointerOk
      ? // Already verifying: `error` is the certificate's reason, refreshCert owns it (no blink on every poll).
        { status: "verifying", verifiedAt: now, error: domain.status === "verifying" ? domain.error : null, lastCheckedAt: now }
      : waiting
      ? { status: "pending", error: null, lastCheckedAt: now }
      : {
          status: "error",
          error: !pointerOk
            ? domain.recordType === "a"
              ? aaaaMissing
                ? "Your AAAA record isn't pointing to us. A root domain needs both the A and the AAAA record below."
                : "Your A record isn't pointing to us. Check that the A record below is saved with Name @ and this exact Value."
              : "Your CNAME isn't pointing to us. Check that the CNAME below is saved with this exact Name and Target. On Cloudflare, set it to DNS only."
            : "The ownership TXT record isn't visible. Check that the TXT record below is saved with this exact Name and Content.",
          lastCheckedAt: now,
        };
    await this.db.update(customDomains).set(patch).where(eq(customDomains.id, id));
    return this.get(id);
  }

  /**
   * UNSCOPED routing lookup: which pod does this hostname serve? Used by the gateway on an
   * inbound request, so the caller is anonymous by construction.
   *
   * Only an **active** domain resolves. A `verifying` one must not serve: its certificate is not
   * issued yet, so a visitor would get a TLS error rather than a page — and a `disabled` or
   * `error` one has been switched off or never worked. Returns the pod id (which is its slug).
   */
  /**
   * Advance every domain that is still waiting, without anyone watching.
   *
   * Without this a domain is only ever moved forward by the owner LOOKING at it — the wizard's poll
   * or the re-check button. Close the tab while Let's Encrypt is still issuing (it took ~6 minutes
   * on the live test) and the domain sits on "Verifying" indefinitely, even though its certificate
   * arrived minutes later. The owner's only recourse is to guess that reopening the page fixes it.
   *
   * `pending`/`error` get a DNS re-check (their records may have propagated since); `verifying` gets
   * a certificate check. `active` and `disabled` are left alone — nothing here should un-publish a
   * working domain.
   *
   * Best-effort per domain: one failure must not stop the sweep, because the failing domain is the
   * one most likely to be broken and the others are innocent.
   */
  async pollPending(
    opts: { limit?: number } = {},
  ): Promise<{ checked: number; nowActive: string[]; activated: CustomDomainRecord[] }> {
    const rows = await this.db
      .select()
      .from(customDomains)
      .where(inArray(customDomains.status, ["pending", "verifying", "error"]));
    const slice = rows.slice(0, opts.limit ?? 50);
    const activated: CustomDomainRecord[] = [];
    for (const row of slice) {
      try {
        const before = toRecord(row);
        if (before.status === "verifying") {
          // Re-check DNS too: records can be changed back after verifying (a bare domain pointed back
          // at its old host sat on "Verifying" forever, 2026-10-18) — that now shows as an error.
          const v = await this.verify(before.id);
          if (v?.status !== "verifying") continue;
          const after = await this.refreshCert(before.id);
          if (after?.status === "active") activated.push(after);
        } else {
          const v = await this.verify(before.id);
          // DNS just went green — ask about the certificate in the same pass rather than making the
          // owner wait a whole extra cycle for a state we can already check.
          if (v?.status === "verifying") {
            const after = await this.refreshCert(before.id);
            if (after?.status === "active") activated.push(after);
          }
        }
      } catch {
        // deliberately swallowed — see the doc comment
      }
    }
    return { checked: slice.length, nowActive: activated.map((d) => d.hostname), activated };
  }

  /** Gateway routing: an ACTIVE hostname either serves its pod or redirects to its main name. */
  async routeFor(rawHostname: string): Promise<{ podId: string } | { redirect: string } | null> {
    const hostname = normalizeHostname(rawHostname);
    if (!hostname) return null;
    const rows = await this.db
      .select()
      .from(customDomains)
      .where(and(eq(customDomains.hostname, hostname), eq(customDomains.status, "active")));
    const row = rows[0];
    if (!row) return null;
    return row.redirectTo ? { redirect: row.redirectTo } : { podId: row.podId };
  }

  async activePodFor(rawHostname: string): Promise<string | null> {
    const hostname = normalizeHostname(rawHostname);
    if (!hostname) return null;
    const rows = await this.db
      .select()
      .from(customDomains)
      .where(and(eq(customDomains.hostname, hostname), eq(customDomains.status, "active")));
    return rows[0]?.podId ?? null;
  }

  /** The exact DNS records to show for a domain: a CNAME (or A record for apex) + the TXT challenge. */
  dnsRecordsFor(domain: CustomDomainRecord): DnsRecord[] {
    const recs: DnsRecord[] =
      domain.recordType === "a"
        ? [
            { type: "A", name: domain.hostname, value: this.edge.anycastIp, label: "A · root domain" },
            ...(this.edge.anycastIp6
              ? [{ type: "AAAA" as const, name: domain.hostname, value: this.edge.anycastIp6, label: "AAAA · root domain" }]
              : []),
          ]
        : [{ type: "CNAME", name: domain.hostname, value: this.edge.cnameTarget, label: "CNAME" }];
    recs.push({
      type: "TXT",
      name: `_podway-challenge.${domain.hostname}`,
      value: domain.verifyToken,
      label: "TXT · ownership",
    });
    return recs;
  }
}

/** A certificate call failed. Logged, never thrown: the poller retries, and the owner must not see a
 * transient edge error. But NOT silent — a wrong FLY_API_TOKEN hid behind a bare catch for weeks. */
function warnCert(op: "issue" | "state" | "reason", hostname: string, e: unknown): undefined {
  console.warn(`custom_domain_cert_${op}_failed host=${hostname} err=${e instanceof Error ? e.message : String(e)}`);
  return undefined;
}
