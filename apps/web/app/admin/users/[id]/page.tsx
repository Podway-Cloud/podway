import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdmin, listUsersDetailed } from "@/lib/access";
import { getFleet } from "@/lib/fleet";
import { getBillingService } from "@/lib/pod-service";
import DashboardPage from "@/components/dashboard-page";
import AdminSigninCell from "@/components/admin-signin-cell";
import AdminPodsTable, { loadPodRows } from "@/components/admin-pods-table";
import { listPods, parsePodQuery } from "@/lib/admin-pod-list";
import { FREE_POD_OFFERS } from "@podway/shared";
import AdminGrantCredit from "@/components/admin-grant-credit";
import { creditGrantEnabled } from "@/lib/admin-billing";
import AdminFreePodHold from "@/components/admin-free-pod-hold";
import { explainSignals, openFreePodHold } from "@/lib/free-pod-risk";

export const dynamic = "force-dynamic";
export const metadata = { title: "User" };

function when(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" }) : "—";
}

/** One user: where they came from, their free-pod offer, billing, logins — and their pods (the same table
 * as /admin/pods, filtered to this owner). Reached by clicking a row on /admin/users. */
export default async function AdminUserPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ sort?: string; dir?: string }>;
}) {
  await requireAdmin();
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const u = (await listUsersDetailed()).find((x) => x.id === id);
  if (!u) notFound();
  const query = parsePodQuery({ sort: sp.sort, dir: sp.dir });
  const [fleet, acct, hold] = await Promise.all([getFleet(), getBillingService().getAccount(id).catch(() => null), openFreePodHold(id)]);
  const pods = fleet.pods.filter((p) => p.pod.ownerId === id);
  const podRows = listPods(await loadPodRows(pods), query).rows;
  const offer = u.freeOffer && Object.hasOwn(FREE_POD_OFFERS, u.freeOffer) ? FREE_POD_OFFERS[u.freeOffer] : null;

  const facts: [string, React.ReactNode][] = [
    ["Email", u.email],
    ["Sign-in", <AdminSigninCell key="si" u={u} />],
    ["Registered", when(u.createdAt)],
    ["Came from (ref)", <span key="ref" className="font-mono">{u.ref ?? "—"}</span>],
    ["Free pod", offer ? `${offer.label} (up to ${offer.ramGb} GB) · since ${when(u.freeOfferSince)}` : "—"],
    ["Card on file", u.hasCard ? "yes" : "no"],
    ["Credit", acct ? `$${(acct.creditCents / 100).toFixed(2)}` : "—"],
    ["Last login", `${when(u.lastLoginAt)} · ${u.loginCount} login${u.loginCount === 1 ? "" : "s"}`],
    ["Last IP", <span key="ip" className="font-mono">{u.lastIp ?? "—"}</span>],
  ];

  const kpis: [string, string, string][] = [
    ["Pods", String(pods.length), pods.filter((p) => p.pod.status === "running").length + " running"],
    ["Logins", String(u.loginCount), `last ${when(u.lastLoginAt)}`],
    ["Credit", acct ? `$${(acct.creditCents / 100).toFixed(2)}` : "—", "account balance"],
    ["Card", u.hasCard ? "yes" : "no", "on file"],
  ];

  return (
    <DashboardPage
      title={u.name || u.email}
      intro={
        <span className="flex flex-wrap items-center gap-2">
          {u.email}
          <span
            className={`rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${
              u.claudeConnected ? "border-success/40 bg-success/10 text-success" : "border-border text-muted-foreground"
            }`}
          >
            {u.claudeConnected ? "Claude connected" : "No agent signed in"}
          </span>
        </span>
      }
      backHref="/admin/users"
      backLabel="Users"
      wide
    >
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4" data-testid="user-kpis">
        {kpis.map(([k, v, sub]) => (
          <div key={k} className="rounded-xl border border-border/60 px-3 py-2.5">
            <div className="text-[11px] uppercase tracking-wide text-muted-foreground">{k}</div>
            <div className="text-[17px] font-semibold tabular-nums">{v}</div>
            <div className="truncate text-[11.5px] text-muted-foreground">{sub}</div>
          </div>
        ))}
      </div>

      <dl className="grid grid-cols-1 gap-x-6 gap-y-1 text-[13px] sm:grid-cols-[max-content_1fr] sm:gap-y-2">
        {facts.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="mt-2 text-muted-foreground sm:mt-0">{k}</dt>
            <dd className="min-w-0 break-words">{v}</dd>
          </div>
        ))}
      </dl>

      {hold && (
        <section aria-label="Free pod held" className="flex flex-col gap-1.5 rounded-xl border border-warning/40 px-3 py-2.5">
          <h2 className="text-[13px] font-semibold text-warning">Free pod held for review</h2>
          <AdminFreePodHold holdId={hold.id} app={hold.environmentName} score={hold.score} why={explainSignals(hold.signals)} />
        </section>
      )}

      <section aria-label="Add credit" className="flex flex-col gap-1.5">
        <h2 className="text-[13px] font-semibold">Add credit</h2>
        <AdminGrantCredit ownerId={id} disabled={!creditGrantEnabled()} />
      </section>

      <h2 className="mt-2 text-[13px] font-semibold">Pods</h2>
      {pods.length ? (
        <AdminPodsTable rows={podRows} sort={query.sort} dir={query.dir} />
      ) : (
        <p className="text-[13px] text-muted-foreground">No pods.</p>
      )}
      <p className="text-[12px] text-muted-foreground">
        <Link className="underline" href="/admin/pods">
          All pods →
        </Link>
      </p>
    </DashboardPage>
  );
}
