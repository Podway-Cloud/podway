"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ArrowDown, ArrowUp, ChevronsUpDown } from "lucide-react";

/** Sort state lives in the URL (?sort=&dir=), so a sorted view is shareable and server-rendered. */
function useSortHref() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  return (sort: string, dir: "asc" | "desc") => {
    const next = new URLSearchParams(params.toString());
    next.set("sort", sort);
    next.set("dir", dir);
    router.push(`${pathname}?${next.toString()}`, { scroll: false });
  };
}

/** A sortable column header per the W3C APG sortable table: a <button> inside the <th>, aria-sort on
 * the ACTIVE column only, and an icon hidden from assistive tech whose unsorted shape differs from the
 * arrows (not just its colour). */
export function SortTh({
  col,
  label,
  sort,
  dir,
  right,
  defaultDir = "asc",
  className = "",
}: {
  col: string;
  label: string;
  sort: string;
  dir: "asc" | "desc";
  right?: boolean;
  defaultDir?: "asc" | "desc";
  className?: string;
}) {
  const go = useSortHref();
  const active = sort === col;
  const Icon = !active ? ChevronsUpDown : dir === "asc" ? ArrowUp : ArrowDown;
  return (
    <th
      aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : undefined}
      className={`px-3 py-2 text-[11px] font-medium uppercase tracking-wide ${right ? "text-right" : "text-left"} ${className}`}
    >
      <button
        type="button"
        onClick={() => go(col, active ? (dir === "asc" ? "desc" : "asc") : defaultDir)}
        className={`inline-flex items-center gap-1 rounded uppercase hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring ${
          active ? "text-foreground" : "text-muted-foreground"
        }`}
      >
        {label}
        <Icon aria-hidden="true" className={`size-3 ${active ? "" : "opacity-50"}`} />
      </button>
    </th>
  );
}

/** Phone lists have no column headers, so they get their own sort control. Native <select> (the
 * platform's own picker on a phone) plus a direction toggle. */
export function MobileSort({
  options,
  sort,
  dir,
}: {
  options: { value: string; label: string }[];
  sort: string;
  dir: "asc" | "desc";
}) {
  const go = useSortHref();
  return (
    <div className="flex items-center gap-1.5 md:hidden">
      <label className="sr-only" htmlFor="mobile-sort">
        Sort by
      </label>
      <select
        id="mobile-sort"
        value={sort}
        onChange={(e) => go(e.target.value, dir)}
        className="h-8 rounded-md border border-border bg-background px-2 text-[12.5px]"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            Sort: {o.label}
          </option>
        ))}
      </select>
      <button
        type="button"
        aria-label={dir === "asc" ? "Ascending — switch to descending" : "Descending — switch to ascending"}
        onClick={() => go(sort, dir === "asc" ? "desc" : "asc")}
        className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-border text-muted-foreground hover:bg-white/[0.06]"
      >
        {dir === "asc" ? <ArrowUp className="size-3.5" aria-hidden="true" /> : <ArrowDown className="size-3.5" aria-hidden="true" />}
      </button>
    </div>
  );
}
