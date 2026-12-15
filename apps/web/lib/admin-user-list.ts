import type { AdminUserDetail } from "./access";

/** The /admin/users list: sort keys, filter chips and search, all from the URL (server-side, shareable). */
export const USER_SORT_KEYS = ["user", "signin", "registered", "lastLogin", "pods", "card"] as const;
export type UserSortKey = (typeof USER_SORT_KEYS)[number];
export const USER_FILTERS = ["all", "pod", "noClaude", "card", "newGithub"] as const;
export type UserFilter = (typeof USER_FILTERS)[number];

export const USER_FILTER_LABEL: Record<UserFilter, string> = {
  all: "All",
  pod: "Has a pod",
  noClaude: "No Claude yet",
  card: "Card",
  newGithub: "New GitHub",
};

const matches: Record<UserFilter, (u: AdminUserDetail) => boolean> = {
  all: () => true,
  pod: (u) => u.podCount > 0,
  noClaude: (u) => u.podCount > 0 && !u.claudeConnected,
  card: (u) => u.hasCard,
  newGithub: (u) => Boolean(u.github?.thin),
};

const time = (iso: string | null) => (iso ? Date.parse(iso) : -1);
const key = (u: AdminUserDetail, k: UserSortKey): string | number => {
  switch (k) {
    case "signin": return u.providers.join(",");
    case "registered": return time(u.createdAt);
    case "lastLogin": return time(u.lastLoginAt);
    case "pods": return u.podCount;
    case "card": return u.hasCard ? 1 : 0;
    default: return (u.name || u.email).toLowerCase();
  }
};

export function parseUserQuery(sp: { sort?: string; dir?: string; f?: string; q?: string }) {
  const sort: UserSortKey = (USER_SORT_KEYS as readonly string[]).includes(sp.sort ?? "") ? (sp.sort as UserSortKey) : "registered";
  const dir: "asc" | "desc" = sp.dir === "asc" ? "asc" : sp.dir === "desc" ? "desc" : sort === "user" || sort === "signin" ? "asc" : "desc";
  const filter: UserFilter = (USER_FILTERS as readonly string[]).includes(sp.f ?? "") ? (sp.f as UserFilter) : "all";
  return { sort, dir, filter, q: (sp.q ?? "").trim().slice(0, 100) };
}

/** Filter by chip + search (name or email, case-insensitive), then sort. Counts are per chip over the
 * search result, so a chip's number is what you get when you click it. */
export function listUsers(users: AdminUserDetail[], o: ReturnType<typeof parseUserQuery>) {
  const q = o.q.toLowerCase();
  const searched = q ? users.filter((u) => u.email.toLowerCase().includes(q) || (u.name ?? "").toLowerCase().includes(q)) : users;
  const counts = Object.fromEntries(USER_FILTERS.map((f) => [f, searched.filter(matches[f]).length])) as Record<UserFilter, number>;
  const rows = searched.filter(matches[o.filter]).sort((a, b) => {
    const ka = key(a, o.sort), kb = key(b, o.sort);
    const c = typeof ka === "number" && typeof kb === "number" ? ka - kb : String(ka).localeCompare(String(kb));
    return o.dir === "asc" ? c : -c;
  });
  return { rows, counts };
}
