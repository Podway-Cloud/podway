import Link from "next/link";
import { ExternalLink } from "lucide-react";
import { POD_TIERS, isPodSize } from "@podway/shared";
import { getUserById } from "@/lib/access";
import { pinnedDigestFor, type Fleet } from "@/lib/fleet";
import { getPodService, incusBoxList } from "@/lib/pod-service";
import { boxLabel } from "@/lib/boxes";
import { listImages } from "@/lib/image-manifest";
import { imageVersionLabel, sameDigest } from "@/lib/pod-image";
import { buildPodRows, cpuPct, diskPct, podRam, ramPct, type PodRow, type PodSortKey } from "@/lib/admin-pod-list";
import { StatusBadge } from "@/components/pod-status";
import AdminRowUpdate from "@/components/admin-row-update";
import { SortTh } from "@/components/admin-sort";
import { RowCell, RowCard, ROW } from "@/components/admin-row-link";
import { UsageBar } from "@/components/usage-bar";

/** A duration as one short unit: 45s, 12m, 5h, 3d. */
export function dur(ms: number | null): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)}m`;
  if (ms < 86_400_000) return `${Math.round(ms / 3_600_000)}h`;
  return `${Math.round(ms / 86_400_000)}d`;
}
const gb1 = (mb: number) => (mb / 1024).toFixed(1);

/** Rows for the table: box RAM, live CPU/disk/agents (the cached fleet health sweep), owner names. Every
 * source is non-fatal — a missing one shows "—", never an error page. */
export async function loadPodRows(pods: Fleet["pods"], now = Date.now()): Promise<PodRow[]> {
  const svc = getPodService();
  const ownerIds = [...new Set(pods.map((p) => p.pod.ownerId))];
  const [boxes, signals, users] = await Promise.all([
    svc.getBoxStats().catch(() => []),
    svc.adminFleetSignals().catch(() => ({})),
    Promise.all(ownerIds.map((id) => getUserById(id).catch(() => null))),
  ]);
  const owners = new Map(ownerIds.map((id, i) => [id, users[i]?.name || users[i]?.email || id]));
  return buildPodRows(pods, { boxes, signals, owners, now });
}

function agentLabel(r: PodRow): string {
  if (!r.sig) return "—";
  const on = [r.sig.claude && "Claude", r.sig.codex && "Codex"].filter(Boolean);
  return on.length ? on.join(" + ") : "None";
}

/**
 * The backoffice pods table (server component), on /admin/pods (every pod, with an Owner column) and
 * /admin/users/[id] (one owner's pods). Rows arrive filtered + sorted (lib/admin-pod-list); the headers
 * only change ?sort=&dir=. On /admin/pods the owner name FILTERS to that owner and ↗ opens the user page.
 */
export default async function AdminPodsTable({
  rows,
  sort,
  dir,
  ownerFilterHref,
}: {
  rows: PodRow[];
  sort: PodSortKey;
  dir: "asc" | "desc";
  /** When set, an Owner column is shown and its name links here (a filter). */
  ownerFilterHref?: (ownerId: string) => string;
}) {
  const images = await listImages().catch(() => []);
  // A Box column only once there is a second box (multi-box-us); one box ⇒ the table is unchanged.
  const boxes = incusBoxList();
  const multiBox = boxes.length > 1;
  const versionOf = (digest: string | null | undefined) => {
    const row = digest ? images.find((i) => sameDigest(i.digest, digest)) : undefined;
    return digest ? imageVersionLabel(row?.version, digest) : "—";
  };
  // Every row's Update goes to its provider's pin; the label names the cloud (Incus) one.
  const pin = pinnedDigestFor("incus");
  const target = pin ? versionOf(pin).replace(/ \(.*\)$/, "") : "the latest image";
  const th = "px-3 py-2 text-left text-[11px] font-medium uppercase tracking-wide text-muted-foreground";
  const td = "px-3 py-2.5 align-middle whitespace-nowrap";
  const sp = { sort, dir };
  const href = (r: PodRow) => `/admin/pods/${r.p.pod.id}`;
  const disk = (r: PodRow) => {
    const u = r.sig?.usage;
    return <UsageBar name="Disk used" pct={diskPct(r)} label={u ? `${gb1(u.homeUsedMb)}/${Math.round(u.homeTotalMb / 1024)} GB` : undefined} />;
  };
  const ram = (r: PodRow) => {
    const m = podRam(r);
    return (
      <UsageBar
        name={m.own ? "RAM used" : "RAM held on box"}
        pct={ramPct(r)}
        label={m.usedMb != null ? `${gb1(m.usedMb)}/${Math.round(m.totalMb / 1024)} GB${m.own ? "" : " held"}` : undefined}
      />
    );
  };
  const oom = (r: PodRow) =>
    r.p.oomToday > 0 ? <span className="font-semibold text-warning">{r.p.oomToday}</span> : <span className="text-muted-foreground">0</span>;
  return (
    <>
      <div className="hidden overflow-x-auto rounded-xl border border-border/60 md:block">
        <table className="w-full border-collapse text-[13px]" data-testid="pods-table">
          <thead className="border-b border-border/60 bg-surface-1">
            <tr>
              <SortTh col="pod" label="Pod" {...sp} />
              {ownerFilterHref && <SortTh col="owner" label="Owner" {...sp} />}
              <SortTh col="status" label="Status" {...sp} />
              {multiBox && <th className={th}>Box</th>}
              <SortTh col="memory" label="RAM" defaultDir="desc" {...sp} />
              <SortTh col="cpu" label="CPU" defaultDir="desc" {...sp} />
              <SortTh col="disk" label="Disk" defaultDir="desc" {...sp} />
              <SortTh col="oom" label="OOM" right defaultDir="desc" {...sp} />
              <SortTh col="idle" label="Idle" right defaultDir="desc" {...sp} />
              <th className={th}>Agent</th>
              <SortTh col="version" label="Version" {...sp} />
              <th className={th}>
                <span className="sr-only">Update</span>
              </th>
              <th className="w-8">
                <span className="sr-only">Open</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.p.pod.id} className={ROW}>
                <td className={td}>
                  <RowCell href={href(r)} first className="max-w-[10rem] font-medium">
                    <span className="block truncate">{r.p.pod.name?.trim() || r.p.pod.id}</span>
                    {/* slug + app on the second line (the App filter covers "which app"); keeps Version on screen */}
                    <span className="block truncate text-[11px] font-normal text-muted-foreground" title={`${r.p.pod.id} · ${r.p.pod.environmentName}`}>
                      {r.p.pod.name?.trim() && <span className="font-mono">{r.p.pod.id}</span>}
                      {r.p.pod.name?.trim() ? " · " : ""}
                      {r.p.pod.environmentName}
                    </span>
                  </RowCell>
                </td>
                {ownerFilterHref && (
                  // Two links of its own (filter, user page) — so NOT a row cell: a click here never opens the pod.
                  <td className={td}>
                    <span className="inline-flex items-center gap-1">
                      <Link
                        href={ownerFilterHref(r.p.pod.ownerId)}
                        title={`Show only ${r.ownerLabel}'s pods`}
                        className="underline decoration-dotted underline-offset-[3px] hover:text-foreground"
                      >
                        {r.ownerLabel}
                      </Link>
                      <Link
                        href={`/admin/users/${r.p.pod.ownerId}`}
                        aria-label={`Open ${r.ownerLabel}'s user page`}
                        className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-white/[0.06] hover:text-foreground"
                      >
                        <ExternalLink className="size-3.5" aria-hidden="true" />
                      </Link>
                    </span>
                  </td>
                )}
                <td className={td}>
                  <RowCell href={href(r)}>
                    <StatusBadge status={r.p.pod.status} />
                  </RowCell>
                </td>
                {multiBox && (
                  <td className={`${td} text-[12px] text-muted-foreground`}>
                    <RowCell href={href(r)}>{boxLabel(r.p.pod.provider, boxes)}</RowCell>
                  </td>
                )}
                <td className={td}>
                  <RowCell href={href(r)}>{ram(r)}</RowCell>
                </td>
                <td className={td}>
                  <RowCell href={href(r)}>
                    <UsageBar name="CPU used" pct={cpuPct(r)} />
                  </RowCell>
                </td>
                <td className={td}>
                  <RowCell href={href(r)}>{disk(r)}</RowCell>
                </td>
                <td className={`${td} text-right tabular-nums`}>
                  <RowCell href={href(r)}>{oom(r)}</RowCell>
                </td>
                <td className={`${td} text-right tabular-nums text-muted-foreground`}>
                  <RowCell href={href(r)}>{dur(r.idleMs)}</RowCell>
                </td>
                <td className={`${td} text-[12px] ${r.sig && (r.sig.claude || r.sig.codex) ? "" : "text-muted-foreground"}`}>
                  <RowCell href={href(r)}>{agentLabel(r)}</RowCell>
                </td>
                <td className={td}>
                  <RowCell href={href(r)}>
                    <span className="font-mono text-[12px]">{versionOf(r.p.pod.imageDigest)}</span>
                    {r.p.machineCount > 1 ? (
                      <span className="ml-2 text-[11px] text-destructive">{r.p.machineCount} machines</span>
                    ) : r.p.stale ? (
                      <span className="ml-2 text-[11px] text-warning">→ {target}</span>
                    ) : null}
                  </RowCell>
                </td>
                <td className={`${td} text-right`}>
                  {r.p.pod.status === "running" && (
                    <AdminRowUpdate id={r.p.pod.id} name={r.p.pod.name?.trim() || r.p.pod.id} target={target} />
                  )}
                </td>
                <td className={`${td} w-8 text-right text-muted-foreground`}>
                  <RowCell href={href(r)}>
                    <span aria-hidden="true">›</span>
                  </RowCell>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {/* Phone: one card per pod — name + status, the facts in one line, then the three bars. */}
      <div className="flex flex-col md:hidden" data-testid="pods-cards">
        {rows.map((r) => (
          <RowCard key={r.p.pod.id} href={href(r)}>
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate font-medium">{r.p.pod.name?.trim() || r.p.pod.id}</span>
              <StatusBadge status={r.p.pod.status} />
            </div>
            <div className="truncate text-[12px] text-muted-foreground">
              {ownerFilterHref ? `${r.ownerLabel} · ` : ""}
              {multiBox ? `${boxLabel(r.p.pod.provider, boxes)} · ` : ""}
              {r.p.pod.environmentName} · {isPodSize(r.p.pod.size) ? POD_TIERS[r.p.pod.size].label : r.p.pod.size} · idle {dur(r.idleMs)}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px]">
              <span className="inline-flex items-center gap-1">
                <span className="text-muted-foreground">RAM</span> {ram(r)}
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="text-muted-foreground">CPU</span> <UsageBar name="CPU used" pct={cpuPct(r)} />
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="text-muted-foreground">Disk</span> {disk(r)}
              </span>
              {r.p.oomToday > 0 && <span className="font-semibold text-warning">{r.p.oomToday} OOM today</span>}
              {r.p.stale && <span className="text-warning">→ {target}</span>}
            </div>
          </RowCard>
        ))}
      </div>
    </>
  );
}
