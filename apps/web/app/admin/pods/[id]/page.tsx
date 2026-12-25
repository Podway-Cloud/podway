import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdmin, getUserById } from "@/lib/access";
import { getPodService } from "@/lib/pod-service";
import { ControlError } from "@podway/control-plane";
import { POD_TIERS, isPodSize } from "@podway/shared";
import { pct } from "@/lib/admin-pod-list";
import type { ReactNode } from "react";
import DashboardPage from "@/components/dashboard-page";
import EventTimeline from "@/components/event-timeline";
import PodStats from "@/components/pod-stats";
import HealthPanel from "@/components/health-panel";
import { Card, CardContent } from "@/components/ui/card";
import { StatusBadge } from "@/components/pod-status";
import { ImageActions, ResizeAction } from "@/components/admin-pod-controls";
import AdminPodActionBar from "@/components/admin-pod-action-bar";
import { customDomainService } from "@/lib/custom-domain-service";
import { listImages } from "@/lib/image-manifest";
import { imageState, shortDigest, imageVersionLabel } from "@/lib/pod-image";
import AutoRefresh from "@/components/auto-refresh";
import Elapsed from "@/components/elapsed";
import LifecycleTimeline from "@/components/lifecycle-timeline";
import DiagnosticsPanel from "@/components/diagnostics-panel";
import AdminPodTabs from "@/components/admin-pod-tabs";

export const dynamic = "force-dynamic";

/**
 * Backoffice per-pod drill-in (Backoffice v2 · B1 fixes the broken fleet link;
 * B2 starts here with the event timeline). Admin-scoped: reads ANY pod, unlike
 * the owner-scoped /dashboard/pods/[id] cockpit.
 */

function dur(ms: number): string {
  if (ms < 60_000) return "under a minute";
  const h = ms / 3_600_000;
  return h < 1 ? `${Math.round(ms / 60_000)}m` : `${h.toFixed(1)}h`;
}

function when(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return { title: id };
}

const TABS = [
  ["overview", "Overview"],
  ["health", "Health"],
  ["timeline", "Timeline"],
  ["usage", "Usage"],
  ["settings", "Settings"],
] as const;

export default async function AdminPodPage({ params }: { params: Promise<{ id: string }> }) {
  const admin = await requireAdmin();
  const { id } = await params;
  const svc = getPodService();

  // Re-sync THIS pod with the provider on load, so the drill-in always reflects
  // real state — no manual "Reconcile"/"Refresh" button needed. Wake-safe: it
  // reads instance metadata and only dials the pod-agent for a pod already
  // running (service.reconcile), so a suspended pod stays suspended. Best-effort:
  // a provider hiccup must never 500 the page.
  await svc.reconcile(id).catch(() => {});

  let pod;
  try {
    pod = await svc.adminGetPod(id);
  } catch (e) {
    if (e instanceof ControlError && e.code === "not_found") notFound();
    throw e;
  }
  // No metrics fetch here on purpose: <PodStats admin /> loads them client-side and
  // keeps polling, so fetching a snapshot server-side would block first paint on a
  // round-trip to the pod only to be replaced a second later.
  const [usage, events, secrets, owner, github, health, domains, boxes] = await Promise.all([
    svc.adminPodUsage(id),
    svc.adminPodEvents(id),
    svc.adminListSecrets(id).catch(() => []),
    getUserById(pod.ownerId).catch(() => null),
    // The operator's FIRST question is "what's wrong with it", so read the pod's own
    // report up front rather than making them infer it from the rows below.
    // Does the pod have a working GitHub login? A read-only support fact (connected
    // + as whom) — never the token.
    svc.githubStatus(pod.ownerId, id).catch(() => ({ connected: false, login: null })),
    svc.podHealth(pod.ownerId, id).catch(() => ({
      agents: [],
      issues: [],
      repairs: [],
      repairGaveUp: [],
    })),
    customDomainService().listForPod(id).catch(() => []),
    svc.getBoxStats().catch(() => []),
  ]);
  const digest = pod.imageDigest;
  // Free from the samples we already collect: uptime says a pod was AWAKE, this
  // says whether it was working. A pod can be up for hours having done nothing.

  // Preview URL (same construction as the owner cockpit). previewPublic tells the
  // admin whether the link is reachable by anyone or gated to the owner.
  const previewBase = process.env.PODWAY_PREVIEW_BASE?.replace(/^\.+|\.+$/g, "") || null;
  const previewUrl = previewBase ? `https://${pod.id}.${previewBase}` : null;

  const size = isPodSize(pod.size) ? pod.size : "s";
  const tier = size === "l" ? "Large" : size === "m" ? "Medium" : "Small";
  const slots = POD_TIERS[size].memoryGb / 4;

  // Image manifest (release notes + build date) for the current + rollback-target
  // digests, so the Image row's info modal can show what each brings.
  const images = await listImages().catch(() => []);
  const byDigest = new Map(images.map((i) => [i.digest, i]));
  const fmtBuilt = (d: Date | null | undefined) =>
    d ? d.toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric" }) : null;
  const toMeta = (dg: string | null | undefined) =>
    dg
      ? {
          digest: dg,
          notes: byDigest.get(dg)?.notes ?? null,
          builtAt: fmtBuilt(byDigest.get(dg)?.builtAt ?? byDigest.get(dg)?.recordedAt),
        }
      : null;

  // Totals moved ONTO the timeline (it states them with the window they cover).
  // What stays as a row is the one fact a bar cannot show: how long the CURRENT
  // stretch has been going, which is what an operator reads first.
  const stats: [string, string][] = usage
    ? [
        usage.currentRunningMs !== null
          ? ["Running now", dur(usage.currentRunningMs)]
          : usage.currentSuspendedMs !== null
            ? ["Suspended now", dur(usage.currentSuspendedMs)]
            : ["Now", "—"],
      ]
    : [];

  // One shared predicate with the owner cockpit — see lib/pod-image.ts for why
  // this must not be a second copy.
  const img = imageState(pod);
  const stale = img.showUpdate;
  const leaseHeld = Boolean(
    pod.provisionLeaseUntil && new Date(pod.provisionLeaseUntil).getTime() > Date.now(),
  );
  // Refresh only while something is MOVING. This page reconciles against the
  // provider on every load, so an unconditional poll would be a provider call per
  // tab per interval, forever.
  const transient =
    Boolean(pod.updatingSince) || ["provisioning", "starting", "stopping"].includes(pod.status);

  const sorted = [...events].sort((a, b) => b.at.localeCompare(a.at));
  const canRollback = events.some((e) => e.type === "updated" && (e.meta as { from?: unknown })?.from);
  const currentMeta = toMeta(digest);
  const currentImgVersion = digest ? (byDigest.get(digest)?.version ?? null) : null;
  const lastUpdate = sorted.find((e) => e.type === "updated" && (e.meta as { from?: unknown })?.from);
  const rollbackMeta = canRollback ? toMeta((lastUpdate?.meta as { from?: string })?.from) : null;

  // Login / remote-control status — durable onboarding signals (never terminal
  // content). Good support triage: "did they sign in? is RC connected?".
  // ONE answer to "is the agent signed in": the LIVE agents when the pod reports them, else the stored
  // first-sign-in time. Showing both disagreed ("Not signed in" next to a signed-in agent, 2026-11-04):
  // pods.authed_at is set once by the first sign-in and was null on pods created before it existed.
  const loginStatus =
    health.agents.length > 0
      ? health.agents.map((a) => `${a.id === "claude-code" ? "Claude" : a.id === "codex" ? "Codex" : a.id} ${a.authed ? "signed in" : a.loginExpired || a.needsReauth ? "signed out" : "not connected"}`).join(" · ")
      : pod.authedAt
        ? `Signed in · ${when(pod.authedAt)}`
        : pod.authUrl
          ? "Sign-in link issued, not yet signed in"
          : "Not signed in";
  const rcStatus = pod.sessionUrl ? "Connected" : "None";
  const lifecycleLabel = `${pod.lifecycle}${pod.keepAwake ? " · keep-awake" : ""}`;

  // Detail rows. Status + Image carry inline, contextual actions; the rest are read-only.
  const detailRows: { label: string; value: ReactNode; action?: ReactNode }[] = [
    {
      label: "Owner",
      value: (
        <Link href={`/admin/users/${pod.ownerId}`} className="underline underline-offset-2">
          {owner ? `${owner.email}${owner.name ? ` (${owner.name})` : ""}` : pod.ownerId}
        </Link>
      ),
    },
    {
      label: "GitHub",
      value: github.connected
        ? `Connected${github.login ? ` as ${github.login}` : ""}`
        : "Not connected",
    },
    ...(pod.githubRepo
      ? [
          {
            label: "Repository",
            // The pod's cloned repo, linked out. A read-only fact we already store —
            // never the token.
            value: (
              <a
                href={`https://github.com/${pod.githubRepo}`}
                target="_blank"
                rel="noopener noreferrer"
                className="underline underline-offset-2"
              >
                {pod.githubRepo}
              </a>
            ),
          },
        ]
      : []),
    { label: "Environment", value: pod.environmentName },
    {
      label: "Status",
      value: <StatusBadge status={pod.status} />,
    },
    ...(pod.status === "error" && pod.provisionError
      ? [{ label: "Error", value: pod.provisionError }]
      : []),
    ...(pod.updatingSince
      ? [
          {
            label: pod.maintenanceKind === "resize" ? "Resizing" : pod.maintenanceKind === "resume" ? "Resuming" : "Updating",
            // Elapsed ticks on the client so the number moves between server
            // refreshes — a frozen counter is how an operator concludes a page is
            // dead when the update is merely slow.
            value: (
              <span>
                {pod.updateStage ?? "starting"} · <Elapsed since={pod.updatingSince} /> · started{" "}
                {when(pod.updatingSince)}
              </span>
            ),
          },
        ]
      : []),
    { label: "Sign-in", value: loginStatus },
    { label: "Remote control", value: rcStatus },
    { label: "Lifecycle", value: lifecycleLabel },
    {
      label: "Preview",
      value: previewUrl ? (
        <span className="flex items-center gap-2">
          <a
            href={previewUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="truncate text-[12px] text-[var(--link-accent)] hover:underline"
          >
            {pod.id}.{previewBase} ↗
          </a>
          <span
            className={`shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
              pod.previewPublic
                ? "bg-warning/15 text-warning"
                : "bg-surface-3 text-muted-foreground"
            }`}
          >
            {pod.previewPublic ? "public" : "owner-only"}
          </span>
        </span>
      ) : (
        "—"
      ),
    },
    {
      label: "Custom domain",
      value: domains.length ? domains.map((d) => `${d.hostname} · ${d.status}`).join(", ") : "—",
    },
    { label: "Provider", value: pod.provider },
    {
      label: "Size",
      value: `${tier} · ${slots} slot${slots === 1 ? "" : "s"} · ${pod.diskGb} GB disk`,
      action: <ResizeAction id={pod.id} size={pod.size} />,
    },
    { label: "Machine", value: pod.machineId ?? "— (no machine id)" },
    // Build attempts and the worker's claim lease. Both are stored and were shown
    // NOWHERE, so a pod stuck behind a held lease could not be diagnosed from any
    // screen — the operator saw "provisioning" and no reason. Hidden on the happy
    // path (one attempt, no lease) so it stays a signal rather than another row.
    ...(pod.provisionAttempts > 1 || pod.provisionLeaseUntil
      ? [
          {
            label: "Provisioning",
            value: (
              <span className={leaseHeld ? "text-warning" : undefined}>
                {pod.provisionAttempts} attempt{pod.provisionAttempts === 1 ? "" : "s"}
                {pod.provisionLeaseUntil
                  ? leaseHeld
                    ? ` · a worker holds the build lease until ${when(pod.provisionLeaseUntil)}`
                    : ` · lease EXPIRED ${when(pod.provisionLeaseUntil)} — no worker is building this`
                  : " · no lease held"}
              </span>
            ),
          },
        ]
      : []),
    {
      label: "Image",
      value: (
        <code className="font-mono text-[12px] text-muted-foreground">
          {digest ? imageVersionLabel(currentImgVersion, digest) : "— (unknown)"}
        </code>
      ),
      action: <ImageActions id={pod.id} stale={stale} updating={img.updating} current={currentMeta} rollbackTo={rollbackMeta} />,
    },
    { label: "Created", value: when(pod.createdAt) },
    { label: "Last active", value: when(pod.lastActiveAt) },
  ];

  const today = new Date().toISOString().slice(0, 10);
  const oomToday = events.filter((e) => e.type === "oom_killed" && e.at.slice(0, 10) === today).length;
  const SETTINGS = new Set(["Size", "Lifecycle", "Provider", "Machine", "Provisioning", "Image", "Created", "Last active"]);
  const rows = (filter: (label: string) => boolean) => (
    <Card className="gap-1 border-0 bg-transparent py-0 shadow-none">
      <CardContent className="px-0">
        {detailRows
          .filter((r) => filter(r.label))
          .map(({ label, value, action }) => (
            <div
              key={label}
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-t border-border/60 py-3.5 text-sm first:border-t-0"
            >
              <span className="font-medium">{label}</span>
              <span className="flex min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-1">
                {typeof value === "string" ? (
                  <span className="truncate font-mono text-[12px] text-muted-foreground">{value}</span>
                ) : (
                  value
                )}
                {action}
              </span>
            </div>
          ))}
      </CardContent>
    </Card>
  );
  const healthIssues = health.issues.length;
  const tiles: { k: string; v: string; sub: string; tone?: "ok" | "warn" }[] = [
    { k: "Health", v: healthIssues ? `${healthIssues} issue${healthIssues === 1 ? "" : "s"}` : "OK", sub: "doctor on Health tab", tone: healthIssues ? "warn" : "ok" },
    { k: "Out of memory", v: `${oomToday} today`, sub: oomToday ? "see Timeline" : "no kills today", tone: oomToday ? "warn" : undefined },
    { k: "Agents", v: loginStatus.split(" · ")[0] ?? "—", sub: loginStatus.split(" · ").slice(1).join(" · ") || rcStatus.toLowerCase() + " remote control" },
    { k: "Version", v: digest ? imageVersionLabel(currentImgVersion, digest).replace(/ \(.*\)$/, "") : "—", sub: pod.bundleId ? `bundle ${pod.bundleId.slice(0, 8)}` : stale ? "update available" : "image only" },
  ];

  // Usage right now, from the pod's own sampler on /healthz. RAM = what the pod uses (total − available);
  // what its VM holds on the box (cache + freed memory included) is a second line. An older pod-agent sends
  // no memory: then the bar falls back to the held number and says so. "—" until it reports at all.
  const ramMb = boxes.flatMap((b) => b.pods).find((bp) => bp.id === pod.id)?.ramUsedMb ?? null;
  const sizeGbNow = isPodSize(pod.size) ? POD_TIERS[pod.size].memoryGb : 0;
  const u = "usage" in health ? (health.usage ?? null) : null;
  const g1 = (mb: number) => (mb / 1024).toFixed(1);
  const bars: { k: string; pct: number | null; sub: string }[] = [
    u?.memUsedMb != null && u.memTotalMb
      ? {
          k: "RAM",
          pct: pct(u.memUsedMb, u.memTotalMb),
          sub: `${g1(u.memUsedMb)} of ${g1(u.memTotalMb)} GB used${ramMb != null ? ` · holds ${g1(ramMb)} GB on the box` : ""}`,
        }
      : {
          k: "RAM",
          pct: pct(ramMb, sizeGbNow * 1024),
          sub: ramMb != null ? `${g1(ramMb)} of ${sizeGbNow} GB held on the box (incl. cache; pod not reporting its own use)` : "not reported",
        },
    { k: "CPU", pct: u?.cpuPct ?? null, sub: u ? "busy, across all vCPUs" : "not reported yet" },
    { k: "Disk /home/dev", pct: pct(u?.homeUsedMb, u?.homeTotalMb), sub: u ? `${g1(u.homeUsedMb)} of ${g1(u.homeTotalMb)} GB` : "not reported yet" },
    { k: "Disk /", pct: pct(u?.rootUsedMb, u?.rootTotalMb), sub: u?.rootUsedMb != null && u.rootTotalMb ? `${g1(u.rootUsedMb)} of ${g1(u.rootTotalMb)} GB` : "not reported yet" },
  ];

  return (
    <DashboardPage
      backHref="/admin/pods"
      backLabel="Pods"
      title={pod.name?.trim() || pod.id}
      intro={
        <span className="flex flex-wrap items-center gap-2">
          <StatusBadge status={pod.status} />
          <span>
            Owner{" "}
            <Link href={`/admin/users/${pod.ownerId}`} className="text-foreground underline underline-offset-2">
              {owner?.name || owner?.email || pod.ownerId}
            </Link>{" "}
            · <span className="font-mono text-[12px]">{pod.id}</span> · {pod.environmentName}
          </span>
        </span>
      }
      actions={
        <AdminPodActionBar
          id={pod.id}
          status={pod.status}
          size={size}
          stale={stale}
          canRollback={canRollback}
          ownedByYou={admin.id === pod.ownerId}
        />
      }
    >
      <AutoRefresh fast={transient} idleMs={0} />

      {/* Every panel is rendered here (its data is already fetched above) and the CLIENT picks which
          one is mounted, so a tab click no longer re-runs this whole page. See admin-pod-tabs.tsx. */}
      <AdminPodTabs
        tabs={TABS}
        panels={{
          overview: (
              <>
                <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4" data-testid="pod-tiles">
                  {tiles.map((t) => (
                    <div
                      key={t.k}
                      className={`rounded-xl border px-3 py-2.5 ${t.tone === "warn" ? "border-warning/40 bg-warning/[0.06]" : "border-border/60"}`}
                    >
                      <div className="text-[11px] uppercase tracking-wide text-muted-foreground">{t.k}</div>
                      <div className={`truncate text-[15px] font-semibold ${t.tone === "warn" ? "text-warning" : t.tone === "ok" ? "text-success" : ""}`}>{t.v}</div>
                      <div className="truncate text-[11.5px] text-muted-foreground">{t.sub}</div>
                    </div>
                  ))}
                </div>
                <div className="mt-2.5 grid grid-cols-2 gap-2.5 lg:grid-cols-4" data-testid="pod-usage-bars">
                  {bars.map((b) => (
                    <div key={b.k} className="rounded-xl border border-border/60 px-3 py-2.5">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-[11px] uppercase tracking-wide text-muted-foreground">{b.k}</span>
                        <span className="text-[15px] font-semibold tabular-nums">{b.pct != null ? `${b.pct}%` : "—"}</span>
                      </div>
                      <div className="mt-1.5">
                        {b.pct != null ? (
                          <div
                            role="meter"
                            aria-label={`${b.k} used`}
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={b.pct}
                            className="h-1.5 overflow-hidden rounded-full bg-muted"
                          >
                            <div
                              className={`h-full rounded-full ${b.pct >= 90 ? "bg-destructive" : b.pct >= 80 ? "bg-warning" : "bg-success"}`}
                              style={{ width: `${Math.max(2, b.pct)}%` }}
                            />
                          </div>
                        ) : (
                          <div className="h-1.5 rounded-full bg-muted" aria-hidden="true" />
                        )}
                      </div>
                      <div className="mt-1 truncate text-[11.5px] text-muted-foreground">{b.sub}</div>
                    </div>
                  ))}
                </div>
                {rows((l) => !SETTINGS.has(l))}
              </>
          ),
          health: (
              <>
                <HealthPanel slug={pod.id} running={pod.status === "running"} admin />
                {health.repairGaveUp.length > 0 && (
                  <p className="text-[12.5px] text-destructive">
                    Self-repair gave up on: {health.repairGaveUp.join(", ")} — this pod cannot fix itself; an update or restart
                    usually clears it.
                  </p>
                )}
                {health.repairs.length > 0 && (
                  <p className="text-[12.5px] text-muted-foreground">
                    Self-repaired {health.repairs.length}× recently: {[...new Set(health.repairs.map((r) => r.target))].join(", ")} —
                    last {when(health.repairs.map((r) => r.at).sort().at(-1)!)}.
                  </p>
                )}
                {health.agents.length > 0 && (
                  <div className="flex flex-col gap-1">
                    <h2 className="text-[13px] font-semibold">Agents (live)</h2>
                    {health.agents.map((a) => (
                      <div key={a.id} className="flex flex-wrap items-baseline gap-x-3 text-[13px]">
                        <span className="font-medium">{a.id}</span>
                        <span className="text-muted-foreground">
                          window {a.window ?? "—"} · {a.authed ? "signed in" : "NOT signed in"} ·{" "}
                          {a.rcActive ? "remote control on" : "remote control off"}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
                {/* When doctor has no answer, this is the escalation — not a terminal. */}
                <div id="diagnostics" className="border-t border-border/60 pt-3">
                  <DiagnosticsPanel id={pod.id} running={pod.status === "running"} />
                </div>
                {secrets.length > 0 && (
                  <div className="flex flex-col">
                    <h2 className="text-[13px] font-semibold">Secrets</h2>
                    {secrets.map((s) => (
                      <div key={s.key} className="flex items-center justify-between gap-4 border-t border-border/60 py-2.5 text-sm first:border-t-0">
                        <span className="font-mono text-[12px]">
                          {s.key}
                          {s.required && <span className="ml-1 text-[10px] text-muted-foreground">required</span>}
                        </span>
                        <span className={`text-[12px] ${s.set ? "text-success" : s.required ? "text-warning" : "text-muted-foreground"}`}>
                          {s.set ? "set" : "not set"}
                        </span>
                      </div>
                    ))}
                    <p className="border-t border-border/60 py-2 text-[11px] text-muted-foreground">Whether each secret is set — values are never shown.</p>
                  </div>
                )}
              </>
          ),
          timeline: <EventTimeline events={sorted} />,
          usage: (
              <>
                {usage && <LifecycleTimeline intervals={usage.intervals} suspends={usage.suspends} />}
                {stats.map(([label, value]) => (
                  <div key={label} className="flex items-center justify-between gap-4 border-t border-border/60 py-2.5 text-sm">
                    <span className="font-medium">{label}</span>
                    <span className="tabular-nums text-muted-foreground">{value}</span>
                  </div>
                ))}
                {/* The SAME component the owner sees — two renderings of one pod drift. */}
                <PodStats slug={pod.id} admin />
              </>
          ),
          settings: rows((l) => SETTINGS.has(l)),
        }}
      />
    </DashboardPage>
  );
}
