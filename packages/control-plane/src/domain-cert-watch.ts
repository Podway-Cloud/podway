/**
 * Custom-domain TLS watch (owner, 2026-10-12). Fly renews a custom domain's certificate itself, about 30
 * days before it expires — so a certificate with under WARN_DAYS left, or a domain that no longer
 * completes a TLS handshake, means renewal failed and the owner's site is about to break. Checked daily;
 * the owner is emailed at most once a day per domain. Pure of I/O (every effect is a dependency).
 * The last warning is durable (custom_domains.cert_warned_at, via claimWarn): while a certificate stayed
 * broken, every gateway deploy re-sent the email when it lived only in memory (2026-11-16).
 */

export const WARN_DAYS = 14;
const DAY = 86_400_000;

export interface WatchedDomain {
  id: string;
  hostname: string;
  podId: string;
  ownerId: string;
  /** When the owner was last warned about this domain (custom_domains.cert_warned_at); wins after a restart. */
  warnedAt?: Date | null;
}

/** A handshake result: the certificate's expiry, or why there is no valid certificate. */
export type CertProbe = { validTo: Date } | { error: string };

export interface DomainCertDeps {
  listActive: () => Promise<WatchedDomain[]>;
  /** Persist "warned at <at>" BEFORE the email. false = already warned within a day (another gateway
   * machine, e.g. during a rolling deploy) → skip. Absent = memory only. */
  claimWarn?: (domainId: string, at: Date) => Promise<boolean>;
  /** The certificate is fine again: forget the warning so a new break warns at once. */
  clearWarn?: (domainId: string) => Promise<void>;
  probe: (hostname: string) => Promise<CertProbe>;
  owner: (ownerId: string) => Promise<{ name: string | null; email: string | null } | null>;
  sendEmail: (
    to: string,
    subject: string,
    content: { name?: string | null; heading: string; paragraphs: string[]; button?: { label: string; url: string }; footer: string },
  ) => Promise<void>;
  appUrl: string;
  now?: () => number;
}

/** Plain-words problem for one probe, or null when the certificate is fine. */
export function certProblem(p: CertProbe, now: number): string | null {
  if ("error" in p) return `its HTTPS certificate is not working (${p.error})`;
  const days = Math.floor((p.validTo.getTime() - now) / DAY);
  if (days < 0) return "its HTTPS certificate has expired";
  return days < WARN_DAYS ? `its HTTPS certificate expires in ${days} day${days === 1 ? "" : "s"} and did not renew` : null;
}

export class DomainCertWatch {
  private lastWarn = new Map<string, number>();
  constructor(private deps: DomainCertDeps) {}

  async sweep(): Promise<{ checked: number; warned: string[] }> {
    const now = (this.deps.now ?? Date.now)();
    const warned: string[] = [];
    const domains = await this.deps.listActive();
    for (const d of domains) {
      const problem = certProblem(await this.deps.probe(d.hostname).catch((e) => ({ error: String(e?.message ?? e) })), now);
      if (!problem) {
        this.lastWarn.delete(d.id);
        if (d.warnedAt) await this.deps.clearWarn?.(d.id).catch(() => undefined);
        continue;
      }
      const last = Math.max(this.lastWarn.get(d.id) ?? -Infinity, d.warnedAt?.getTime() ?? -Infinity);
      if (now - last < DAY) continue;
      this.lastWarn.set(d.id, now);
      // A failed write still warns (the in-memory mark guards this process), like before persistence.
      if (this.deps.claimWarn && !(await this.deps.claimWarn(d.id, new Date(now)).catch(() => true))) continue;
      warned.push(d.hostname);
      const o = await this.deps.owner(d.ownerId).catch(() => null);
      if (!o?.email) continue;
      await this.deps
        .sendEmail(o.email, `${d.hostname}: HTTPS problem`, {
          name: o.name,
          heading: `${d.hostname} needs attention`,
          paragraphs: [
            `Your domain ${d.hostname} — ${problem}.`,
            "Visitors will soon see a security warning. Open the domain in your pod and click Re-check; if that does not fix it, reply to this email.",
          ],
          button: { label: "Open your pod", url: `${this.deps.appUrl}/dashboard/pods/${d.podId}?tab=settings` },
          footer: "Podway checks your custom domains' certificates every day.",
        })
        .catch(() => undefined);
    }
    return { checked: domains.length, warned };
  }
}

export interface DomainLiveDeps {
  owner: DomainCertDeps["owner"];
  sendEmail: DomainCertDeps["sendEmail"];
  podName: (podId: string) => Promise<string | null>;
  sendPodMessage: (podId: string, ownerId: string, body: string) => Promise<void>;
  appUrl: string;
}

/**
 * A domain the background poller just moved to `active` (2026-10-28): one email to the owner and one
 * message to the pod's agent. Each is best-effort and independent — neither can affect the domain.
 * Called only for domains that went live in THAT pass, so it never repeats; the owner's own Re-check
 * in the wizard sends nothing (they are looking at it).
 */
export async function notifyDomainLive(d: WatchedDomain, deps: DomainLiveDeps): Promise<void> {
  const pod = (await deps.podName(d.podId).catch(() => null))?.trim() || d.podId;
  await deps
    .sendPodMessage(d.podId, d.ownerId, `Your custom domain ${d.hostname} is live and serves this pod over HTTPS. DNS is done; nothing more is needed.`)
    .catch(() => undefined);
  const o = await deps.owner(d.ownerId).catch(() => null);
  if (!o?.email) return;
  await deps
    .sendEmail(o.email, `${d.hostname} is live`, {
      name: o.name,
      heading: `${d.hostname} is live`,
      paragraphs: [`Your domain ${d.hostname} now serves ${pod} over HTTPS.`, "DNS is done — there is nothing more to set up."],
      button: { label: "Open the domain", url: `${deps.appUrl}/dashboard/pods/${d.podId}/domain` },
      footer: "Podway emails you once, when a new custom domain goes live.",
    })
    .catch(() => undefined);
}
