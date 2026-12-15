import Link from "next/link";
import { X } from "lucide-react";
import { requireAdmin } from "@/lib/access";
import { MobileSort } from "@/components/admin-sort";
import { getFleet } from "@/lib/fleet";
import { getPodService } from "@/lib/pod-service";
import DashboardPage from "@/components/dashboard-page";
import AdminPodsTable, { loadPodRows } from "@/components/admin-pods-table";
import { AdminPodFilters } from "@/components/admin-pod-filters";
import { POD_AGENTS, POD_AGENT_LABEL, POD_VIEWS, POD_VIEW_HINT, POD_VIEW_LABEL, listPods, parsePodQuery } from "@/lib/admin-pod-list";

export const dynamic = "force-dynamic";

/**
 * Backoffice pods list (owner pick 2026-11-04, "B + pills"): ONE flat table of every pod. Saved-view tabs
 * with live counts answer the usual questions in one click; search + Owner + App + Agent refine inside a
 * view, and each active refine also shows as a removable pill. All state is in the URL. A row opens the
 * admin pod page; the owner name filters to that owner, the icon next to it opens their user page.
 */

export const metadata = { title: "Pods" };

export default async function PodsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireAdmin();
  const sp = await searchParams;
  const query = parsePodQuery(sp);
  const fleet = await getFleet();
  const [all, attention] = await Promise.all([
    loadPodRows(fleet.pods),
    // Health issues the pods report themselves (unreachable, disk low, ...) - cached, non-fatal.
    getPodService()
      .adminFleetHealth()
      .catch(() => []),
  ]);
  const { rows, counts } = listPods(all, query);
  // One href builder: keep every param, change some, and drop the empty ones.
  const href = (patch: Record<string, string>) => {
    const next = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...sp, ...patch })) if (v) next.set(k, v);
    const s = next.toString();
    return s ? `/admin/pods?${s}` : "/admin/pods";
  };
  const owners = [...new Map(all.map((r) => [r.p.pod.ownerId, r.ownerLabel])).entries()]
    .map(([id, label]) => ({ id, label }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const apps = [...new Set(all.map((r) => r.p.pod.environmentName))].sort();
  const pills = [
    query.q && { key: "q", label: `Search: ${query.q}` },
    query.owner && { key: "owner", label: `Owner is ${owners.find((o) => o.id === query.owner)?.label ?? query.owner}` },
    query.app && { key: "app", label: `App is ${query.app}` },
    query.agent && { key: "agent", label: `Agent: ${POD_AGENT_LABEL[query.agent]}` },
  ].filter((x): x is { key: string; label: string } => Boolean(x));
  const running = all.filter((r) => r.p.pod.status === "running").length;
  return (
    <DashboardPage title="Pods" intro={`${fleet.pods.length} pods · ${running} running · ${counts.attention} need attention`} wide>
      {attention.length > 0 && (
        <section className="mb-4 flex flex-col gap-2">
          <h2 className="text-[13px] font-semibold">
            Health issues · {attention.length} pod{attention.length === 1 ? "" : "s"}
          </h2>
          {attention.map((row) => (
            <Link
              key={row.id}
              href={`/admin/pods/${row.id}`}
              className={`flex flex-col gap-1 rounded-lg border px-3 py-2.5 transition-colors hover:border-primary/50 ${
                row.worst === "critical"
                  ? "border-destructive/45 bg-destructive/[0.06]"
                  : "border-warning/45 bg-warning/[0.06]"
              }`}
            >
              <div className="flex flex-wrap items-baseline gap-x-2 text-[13px]">
                <span className="font-medium">{row.name?.trim() || row.id}</span>
                <span className="font-mono text-[11.5px] text-muted-foreground">{row.id}</span>
                <span className="text-[12px] text-muted-foreground">· {row.environmentName}</span>
              </div>
              {row.issues.map((i) => (
                <span key={i.id} className="text-[12.5px] text-muted-foreground">
                  <span
                    className={
                      i.severity === "critical" ? "text-destructive" : "text-warning"
                    }
                  >
                    {i.severity}
                  </span>{" "}
                  — {i.title}
                </span>
              ))}
            </Link>
          ))}
        </section>
      )}

      {/* Three DIFFERENT conditions with three different remedies. Lumping them into
          one line meant the advice ("open the pod to re-sync") was wrong for an
          orphan — there is no pod page to open, because there is no pod. */}
      {fleet.ghosts.length > 0 && (
        <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-[12.5px] text-destructive">
          <strong>
            {fleet.ghosts.length} ghost pod{fleet.ghosts.length === 1 ? "" : "s"}
          </strong>{" "}
          — we think they exist, the provider has no machine. The owner sees a working pod that
          can&rsquo;t act. Open each to re-sync (the drill-in reconciles on load):{" "}
          {fleet.ghosts.map((g) => g.pod.id).join(", ")}.
        </p>
      )}

      {fleet.duplicates.length > 0 && (
        <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-[12.5px] text-destructive">
          <strong>
            {fleet.duplicates.length} duplicated pod{fleet.duplicates.length === 1 ? "" : "s"}
          </strong>{" "}
          — more than one machine, each one billing. Open each to reconcile:{" "}
          {fleet.duplicates.join(", ")}.
        </p>
      )}

      {fleet.orphans.length > 0 && (
        <p className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-[12.5px] text-warning">
          <strong>
            {fleet.orphans.length} orphaned instance{fleet.orphans.length === 1 ? "" : "s"}
          </strong>{" "}
          — running on the box with no pod record. Nothing to open: they are leftover
          infrastructure, removed on the box once you have confirmed they hold nothing:{" "}
          {fleet.orphans.join(", ")}.
        </p>
      )}

      {fleet.providerUnavailable && (
        <p className="rounded-md border border-border/60 bg-muted/40 px-3 py-2 text-[12.5px] text-muted-foreground">
          Provider unreachable — status and version may be stale.
        </p>
      )}

      <nav aria-label="Pod views" className="mb-3 flex gap-1 overflow-x-auto border-b border-border/60" data-testid="pod-views">
        {POD_VIEWS.map((v) => (
          <Link
            key={v}
            href={href({ view: v === "all" ? "" : v })}
            title={POD_VIEW_HINT[v]}
            aria-current={query.view === v ? "page" : undefined}
            className={`-mb-px inline-flex shrink-0 items-center gap-1.5 border-b-2 px-2.5 py-2 text-[13px] ${
              query.view === v ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            {POD_VIEW_LABEL[v]}
            <span
              className={`rounded-full px-1.5 text-[11px] tabular-nums ${
                (v === "attention" || v === "heavy") && counts[v] > 0 ? "bg-warning/12 text-warning" : "bg-muted text-muted-foreground"
              }`}
            >
              {counts[v]}
            </span>
          </Link>
        ))}
      </nav>
      <AdminPodFilters
        key={`${query.owner}|${query.q}`}
        owners={owners}
        apps={apps}
        agents={POD_AGENTS.map((a) => ({ value: a, label: POD_AGENT_LABEL[a] }))}
      />
      {pills.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-1.5" data-testid="pod-pills">
          {pills.map((p) => (
            <Link
              key={p.key}
              href={href({ [p.key]: "" })}
              aria-label={`Remove filter: ${p.label}`}
              className="inline-flex items-center gap-1.5 rounded-full border border-border bg-white/[0.04] py-0.5 pl-2.5 pr-1.5 text-[12px] hover:bg-white/[0.06]"
            >
              {p.label}
              <X className="size-3 text-muted-foreground" aria-hidden="true" />
            </Link>
          ))}
          {pills.length > 1 && (
            <Link href={href({ q: "", owner: "", app: "", agent: "" })} className="text-[12px] text-muted-foreground underline">
              Clear all
            </Link>
          )}
        </div>
      )}
      <MobileSort
        sort={query.sort}
        dir={query.dir}
        options={[
          { value: "pod", label: "Name" },
          { value: "owner", label: "Owner" },
          { value: "memory", label: "RAM" },
          { value: "cpu", label: "CPU" },
          { value: "disk", label: "Disk" },
          { value: "oom", label: "OOM today" },
          { value: "idle", label: "Idle" },
          { value: "status", label: "Status" },
          { value: "version", label: "Version" },
        ]}
      />
      <p className="mb-2 text-[12px] text-muted-foreground">
        {rows.length} of {all.length} pods · {POD_VIEW_HINT[query.view]}
      </p>
      {rows.length > 0 ? (
        <AdminPodsTable rows={rows} sort={query.sort} dir={query.dir} ownerFilterHref={(id) => href({ owner: id })} />
      ) : (
        <p className="rounded-xl border border-border/60 px-3 py-6 text-center text-[13px] text-muted-foreground">
          No pods match. <Link className="underline" href="/admin/pods">Show all pods</Link>
        </p>
      )}

      <p className="text-[12px] text-muted-foreground">
        Click a pod for details + controls (Suspend, Resize, Rollback, Delete). RAM is what the pod&rsquo;s VM
        holds on the box, of its size; CPU and Disk (/home/dev) come from the pod itself and show &ldquo;&mdash;&rdquo;
        until its pod-agent reports them (the next bundle). Idle is time since its agent last worked. Update moves a pod to the pinned image even when it is current (a reinstall). Box capacity
        lives on <a className="underline" href="/admin/boxes">Boxes</a>.
      </p>
    </DashboardPage>
  );
}
