import Link from "next/link";
import { requireAdmin, listUsersDetailed } from "@/lib/access";
import DashboardPage from "@/components/dashboard-page";
import AdminSigninCell from "@/components/admin-signin-cell";
import { SortTh, MobileSort } from "@/components/admin-sort";
import { RowCell, RowCard, ROW } from "@/components/admin-row-link";
import { listUsers, parseUserQuery, USER_FILTERS, USER_FILTER_LABEL } from "@/lib/admin-user-list";

export const dynamic = "force-dynamic";
export const metadata = { title: "Users" };

function shortDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}
function ago(iso: string | null): string {
  if (!iso) return "never";
  const m = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return d < 30 ? `${d}d ago` : shortDate(iso);
}

/**
 * Backoffice users console (layout A, owner 2026-11-04): 6 columns, server-side sort + filter chips +
 * search in the URL, the whole row opens the user, cards on a phone. Ref / free pod / logins / last IP
 * live on the user page; the free-pod offer counts live on Funnel.
 */
export default async function UsersPage({
  searchParams,
}: {
  searchParams: Promise<{ sort?: string; dir?: string; f?: string; q?: string }>;
}) {
  await requireAdmin();
  const query = parseUserQuery(await searchParams);
  const all = await listUsersDetailed();
  const { rows, counts } = listUsers(all, query);
  const withPod = all.filter((u) => u.podCount > 0).length;
  const withClaude = all.filter((u) => u.claudeConnected).length;

  const link = (patch: Record<string, string>) => {
    const p = new URLSearchParams();
    const merged = { sort: query.sort, dir: query.dir, f: query.filter, q: query.q, ...patch };
    for (const [k, v] of Object.entries(merged)) if (v && !(k === "f" && v === "all")) p.set(k, v);
    return `/admin/users${p.size ? `?${p}` : ""}`;
  };
  const td = "px-3 py-2.5 align-middle whitespace-nowrap";
  const sortProps = { sort: query.sort, dir: query.dir };

  return (
    <DashboardPage title="Users" intro={`${all.length} users · ${withPod} with a pod · ${withClaude} connected Claude`} wide>
      <div className="flex flex-wrap items-center gap-2">
        {/* A plain GET form: search works without JavaScript and lands in the URL like sort. */}
        <form action="/admin/users" className="min-w-[200px] flex-1 sm:max-w-xs">
          <input type="hidden" name="sort" value={query.sort} />
          <input type="hidden" name="dir" value={query.dir} />
          {query.filter !== "all" && <input type="hidden" name="f" value={query.filter} />}
          <input
            name="q"
            defaultValue={query.q}
            placeholder="Search name or email…"
            aria-label="Search users"
            className="h-8 w-full rounded-md border border-border bg-background px-2.5 text-[13px]"
          />
        </form>
        <nav aria-label="Filter users" className="flex flex-wrap gap-1.5">
          {USER_FILTERS.map((f) => (
            <Link
              key={f}
              href={link({ f })}
              aria-current={query.filter === f ? "true" : undefined}
              className={`rounded-full border px-2.5 py-0.5 text-[12px] ${
                query.filter === f
                  ? "border-primary/60 bg-primary/10 text-foreground"
                  : "border-border text-muted-foreground hover:bg-white/[0.06]"
              }`}
            >
              {USER_FILTER_LABEL[f]} {counts[f]}
            </Link>
          ))}
        </nav>
        <MobileSort
          {...sortProps}
          options={[
            { value: "registered", label: "Registered" },
            { value: "lastLogin", label: "Last login" },
            { value: "pods", label: "Pods" },
            { value: "user", label: "Name" },
          ]}
        />
      </div>

      {rows.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">No users match.</p>
      ) : (
        <>
          <div className="hidden overflow-x-auto rounded-xl border border-border/60 md:block">
            <table className="w-full border-collapse text-[13px]" data-testid="users-table">
              <thead className="border-b border-border/60 bg-white/[0.02]">
                <tr>
                  <SortTh col="user" label="User" {...sortProps} />
                  <SortTh col="signin" label="Sign-in" {...sortProps} />
                  <SortTh col="registered" label="Registered" defaultDir="desc" {...sortProps} />
                  <SortTh col="lastLogin" label="Last login" defaultDir="desc" {...sortProps} />
                  <SortTh col="pods" label="Pods" right defaultDir="desc" {...sortProps} />
                  <SortTh col="card" label="Card" defaultDir="desc" {...sortProps} />
                  <th className="w-8">
                    <span className="sr-only">Open</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((u) => {
                  const href = `/admin/users/${u.id}`;
                  return (
                    <tr key={u.id} className={ROW}>
                      <td className={td}>
                        <RowCell href={href} first>
                          <div className="font-medium">{u.name || u.email}</div>
                          <div className="text-[11.5px] text-muted-foreground">{u.email}</div>
                        </RowCell>
                      </td>
                      <td className={td}>
                        <RowCell href={href}>
                          <AdminSigninCell u={u} />
                        </RowCell>
                      </td>
                      <td className={`${td} text-muted-foreground`}>
                        <RowCell href={href}>{shortDate(u.createdAt)}</RowCell>
                      </td>
                      <td className={td}>
                        <RowCell href={href}>
                          <span title={u.lastLoginAt ?? "never"}>{ago(u.lastLoginAt)}</span>
                        </RowCell>
                      </td>
                      <td className={`${td} text-right tabular-nums`}>
                        <RowCell href={href}>{u.podCount}</RowCell>
                      </td>
                      <td className={`${td} text-muted-foreground`}>
                        <RowCell href={href}>{u.hasCard ? "yes" : "—"}</RowCell>
                      </td>
                      <td className={`${td} w-8 text-right text-muted-foreground`}>
                        <RowCell href={href}>
                          <span aria-hidden="true">›</span>
                        </RowCell>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="flex flex-col md:hidden" data-testid="users-cards">
            {rows.map((u) => (
              <RowCard key={u.id} href={`/admin/users/${u.id}`}>
                <div className="truncate font-medium">
                  {u.name || u.email}{" "}
                  <span className="text-[12px] font-normal text-muted-foreground">· {u.providers.join(", ") || "—"}</span>
                </div>
                <div className="truncate text-[12px] text-muted-foreground">
                  {u.podCount} pod{u.podCount === 1 ? "" : "s"} · last login {ago(u.lastLoginAt)} · joined {shortDate(u.createdAt)}
                </div>
              </RowCard>
            ))}
          </div>
        </>
      )}
    </DashboardPage>
  );
}
