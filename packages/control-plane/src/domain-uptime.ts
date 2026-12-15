/**
 * Custom-domain uptime (owner, 2026-12-03; asked for by the dedistock.com pod). App watch checks app pods
 * from INSIDE the pod; nothing checked a live custom domain from OUTSIDE, so a slow edge (the gateway was
 * CPU-throttled 05:00–06:45Z on 2026-12-03 and every site crawled) went unnoticed. Every 5 minutes the
 * gateway GETs https://<domain><path> for each live main domain (cloud only — self-host has no custom
 * domains):
 *
 * - unhealthy = no answer in 10 s, a status that is not 2xx/3xx (or not the owner's expected status), or
 *   an answer slower than 5 s;
 * - 2 unhealthy checks in a row open an incident: an `uptime_down` pod event, and one owner email — at most
 *   one per pod per 24 h (durable: the 24 h gate reads pod_events, like agent_stuck);
 * - the first healthy check closes it: an `uptime_up` event, and a "back up" email only when the owner was
 *   told and it lasted over 10 minutes;
 * - when >= 3 domains (or >= 2 and at least half of those checked) fail in one round, the problem is
 *   Podway's, not the sites': that round changes no incident, emails no owner, and sends ONE ops alert.
 *
 * The per-domain state (last check, failure run, open incident, 24 h history) lives in
 * custom_domains.uptime, so a gateway deploy continues where the last one stopped. Pure of I/O.
 */
import { opsText, OPS_RESOLVED_AFTER_MS } from "./ops-alert.js";

export const UPTIME_TIMEOUT_MS = 10_000;
export const UPTIME_SLOW_MS = 5_000;
export const UPTIME_FAILS_TO_OPEN = 2;
export const UPTIME_BACK_UP_EMAIL_AFTER_MS = 10 * 60_000;
export const UPTIME_PLATFORM_MIN_FAILS = 3;
const DAY = 86_400_000;

/** custom_domains.uptime — written only by this watch. */
export interface UptimeState {
  /** The last check: when, its status (null = no answer), total time, and the problem (null = healthy). */
  last: { at: string; status: number | null; ms: number; problem: string | null } | null;
  /** Unhealthy checks in a row (platform rounds do not count) and when the run started. */
  fails: number;
  failSince: string | null;
  /** Open incident: since when, and whether the owner was emailed about it. */
  downSince: string | null;
  told: boolean;
  /** The last 24 h of checks: [epoch minute, 1 = healthy | 0]. */
  h: [number, 0 | 1][];
}

export interface UptimeDomain {
  id: string;
  hostname: string;
  podId: string;
  podName: string | null;
  ownerId: string;
  path: string | null;
  expectStatus: number | null;
  state: UptimeState | null;
}

export interface UptimeProbe {
  status: number | null;
  ms: number;
  /** Why there is no status ("timeout", a network error); null when the site answered. */
  error: string | null;
}

export interface UptimeEmail {
  name?: string | null;
  heading: string;
  paragraphs: string[];
  button?: { label: string; url: string };
  footer: string;
}

export interface DomainUptimeDeps {
  listDomains: () => Promise<UptimeDomain[]>;
  probe: (url: string) => Promise<UptimeProbe>;
  save: (domainId: string, state: UptimeState) => Promise<void>;
  /** Record the pod event. For `uptime_down` it returns whether to email: no emailed `uptime_down` for
   * this pod in the last 24 h (PodService.uptimeEvent; false when the events cannot be read). */
  event: (podId: string, type: "uptime_down" | "uptime_up", meta: Record<string, unknown>) => Promise<boolean>;
  owner: (ownerId: string) => Promise<{ name: string | null; email: string | null; tz?: string | null } | null>;
  sendEmail: (to: string, subject: string, content: UptimeEmail) => Promise<void>;
  notifyOps: (text: string) => Promise<void>;
  appUrl: string;
  concurrency?: number;
  now?: () => number;
}

/** The problem in plain words ("it did not answer in 10 seconds"), or null when the check is healthy. */
export function uptimeProblem(p: UptimeProbe, expectStatus: number | null): string | null {
  if (p.status === null) return p.error === "timeout" ? "it did not answer in 10 seconds" : `it did not answer (${p.error ?? "no connection"})`;
  if (expectStatus ? p.status !== expectStatus : p.status < 200 || p.status >= 400)
    return expectStatus ? `it answered with status ${p.status}, not ${expectStatus}` : `it answered with error ${p.status}`;
  if (p.ms > UPTIME_SLOW_MS) return `it took ${(p.ms / 1000).toFixed(1)} seconds to answer`;
  return null;
}

/** Many sites failing in the same round = Podway's edge, not the sites. */
export function isPlatformProblem(failed: number, checked: number): boolean {
  return failed >= UPTIME_PLATFORM_MIN_FAILS || (failed >= 2 && failed * 2 >= checked);
}

/** Share of healthy checks in the last 24 h (0–100, one decimal), null with no checks. */
export function uptimePct(s: UptimeState | null, now: number): number | null {
  const h = (s?.h ?? []).filter(([m]) => m * 60_000 > now - DAY);
  return h.length ? Math.round((h.filter(([, ok]) => ok).length / h.length) * 1000) / 10 : null;
}

export const uptimeUrl = (d: Pick<UptimeDomain, "hostname" | "path">): string => `https://${d.hostname}${d.path || "/"}`;

const EMPTY: UptimeState = { last: null, fails: 0, failSince: null, downSince: null, told: false, h: [] };

/** Run `fn` over `items`, at most `n` at a time. */
async function inPool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]!);
      }
    }),
  );
  return out;
}

export class DomainUptimeWatch {
  private running = false;
  /** An open platform-wide problem (ops alerted at this time). In memory: a restart mid-problem costs one repeat alert. */
  private platformSince: number | null = null;
  constructor(private deps: DomainUptimeDeps) {}

  /** One round. A round still running when the next is due is skipped, never stacked. */
  async sweep(): Promise<{ checked: number; failed: string[]; platform: boolean; opened: string[]; closed: string[] } | null> {
    if (this.running) return null;
    this.running = true;
    try {
      return await this.round();
    } finally {
      this.running = false;
    }
  }

  private async round() {
    const now = (this.deps.now ?? Date.now)();
    const domains = await this.deps.listDomains();
    const results = await inPool(domains, this.deps.concurrency ?? 4, async (d) => {
      const p = await this.deps.probe(uptimeUrl(d)).catch((e): UptimeProbe => ({ status: null, ms: 0, error: String(e?.message ?? e) }));
      return { d, p, problem: uptimeProblem(p, d.expectStatus) };
    });
    const failed = results.filter((r) => r.problem);
    const platform = isPlatformProblem(failed.length, results.length);
    const opened: string[] = [];
    const closed: string[] = [];

    for (const { d, p, problem } of results) {
      const s: UptimeState = { ...EMPTY, ...d.state, h: [...(d.state?.h ?? [])] };
      const at = new Date(now).toISOString();
      s.last = { at, status: p.status, ms: Math.round(p.ms), problem };
      s.h = [...s.h.filter(([m]) => m * 60_000 > now - DAY), [Math.floor(now / 60_000), problem ? 0 : 1]];
      // A platform round is Podway's problem: it neither opens nor closes an owner's incident.
      if (!platform) {
        if (problem) {
          if (s.fails++ === 0) s.failSince = at;
          if (s.fails >= UPTIME_FAILS_TO_OPEN && !s.downSince) {
            s.downSince = s.failSince;
            s.told = await this.open(d, s, problem, p).catch(() => false);
            opened.push(d.hostname);
          }
        } else {
          if (s.downSince) {
            await this.close(d, s, p, now).catch(() => undefined);
            closed.push(d.hostname);
          }
          s.fails = 0;
          s.failSince = null;
          s.downSince = null;
          s.told = false;
        }
      }
      await this.deps.save(d.id, s).catch((e) => console.error("uptime_save_failed", d.id, e));
    }

    await this.platformAlert(platform, failed, results.length, now);
    return { checked: results.length, failed: failed.map((r) => r.d.hostname), platform, opened, closed };
  }

  /** Opens an incident: the event, then the email unless one went out for this pod in 24 h. → emailed. */
  private async open(d: UptimeDomain, s: UptimeState, problem: string, p: UptimeProbe): Promise<boolean> {
    const mayEmail = await this.deps.event(d.podId, "uptime_down", { hostname: d.hostname, path: d.path || "/", problem, status: p.status, ms: Math.round(p.ms), since: s.downSince });
    if (!mayEmail) return false;
    const o = await this.deps.owner(d.ownerId).catch(() => null);
    if (!o?.email) return false;
    const url = uptimeUrl(d).replace(/^https:\/\//, "");
    await this.deps.sendEmail(o.email, `${d.hostname} is down`, {
      name: o.name,
      heading: `${d.hostname} is down`,
      paragraphs: [
        `Podway cannot open ${url}: ${problem}.`,
        `This started at ${clock(s.downSince!, o.tz)}. Podway checked it 2 times, 5 minutes apart.`,
        "Open your pod and ask your AI agent to find the cause.",
        `Pod: ${d.podName?.trim() || d.podId}.`,
      ],
      button: { label: "Open your pod", url: `${this.deps.appUrl}/dashboard/pods/${d.podId}` },
      footer: "Podway opens your custom domain from outside every 5 minutes. You get at most one email a day about this.",
    });
    return true;
  }

  private async close(d: UptimeDomain, s: UptimeState, p: UptimeProbe, now: number): Promise<void> {
    const lasted = now - Date.parse(s.downSince!);
    const minutes = Math.round(lasted / 60_000);
    await this.deps.event(d.podId, "uptime_up", { hostname: d.hostname, minutes, ms: Math.round(p.ms) });
    if (!s.told || lasted <= UPTIME_BACK_UP_EMAIL_AFTER_MS) return;
    const o = await this.deps.owner(d.ownerId).catch(() => null);
    if (!o?.email) return;
    await this.deps.sendEmail(o.email, `${d.hostname} is back up`, {
      name: o.name,
      heading: `${d.hostname} is back up`,
      paragraphs: [
        `Podway can open ${d.hostname} again. It answered in ${(p.ms / 1000).toFixed(1)} seconds.`,
        `It was down for ${minutes} minutes, from ${clock(s.downSince!, o.tz)} to ${clock(new Date(now).toISOString(), o.tz)}.`,
        "You do not have to do anything.",
        `Pod: ${d.podName?.trim() || d.podId}.`,
      ],
      button: { label: "Open your pod", url: `${this.deps.appUrl}/dashboard/pods/${d.podId}` },
      footer: "Podway opens your custom domain from outside every 5 minutes.",
    });
  }

  private async platformAlert(platform: boolean, failed: { d: UptimeDomain; problem: string | null }[], checked: number, now: number) {
    if (platform && this.platformSince === null) {
      this.platformSince = now;
      const sample = failed.slice(0, 3).map((r) => `${r.d.hostname}: ${r.problem}`).join("; ");
      await this.deps
        .notifyOps(
          opsText(
            `🌐 ${failed.length} of ${checked} custom domains failed the same uptime check (${sample}). Owners were not emailed.`,
            "Check podway-gateway on Fly (CPU throttling, response times). The pods are probably fine.",
          ),
        )
        .catch(() => undefined);
    } else if (!platform && this.platformSince !== null) {
      const lasted = now - this.platformSince;
      this.platformSince = null;
      if (lasted > OPS_RESOLVED_AFTER_MS)
        await this.deps.notifyOps(opsText(`✅ Custom domains answer again after ${Math.round(lasted / 60_000)} min.`, "Nothing.")).catch(() => undefined);
    }
  }
}

/** "05:12 UTC" in the owner's timezone (UTC when unknown or invalid). */
function clock(iso: string, tz?: string | null): string {
  const fmt = (timeZone: string) =>
    new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone, timeZoneName: "short" });
  try {
    return fmt(tz || "UTC");
  } catch {
    return fmt("UTC");
  }
}
