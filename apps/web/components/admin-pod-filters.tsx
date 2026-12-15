"use client";

import { useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Search } from "lucide-react";

/** The /admin/pods refine bar: search + Owner (searchable) + App + Agent. Every control writes the URL,
 * so the page stays server-rendered and a filtered view is a shareable link. */
export function AdminPodFilters({
  owners,
  apps,
  agents,
}: {
  owners: { id: string; label: string }[];
  apps: string[];
  agents: { value: string; label: string }[];
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    router.push(`${pathname}?${next.toString()}`, { scroll: false });
  };
  const ownerId = params.get("owner") ?? "";
  const [ownerText, setOwnerText] = useState(owners.find((o) => o.id === ownerId)?.label ?? "");
  const [q, setQ] = useState(params.get("q") ?? "");
  const control = "h-8 rounded-md border border-border bg-background px-2 text-[12.5px]";
  const pickOwner = (text: string) => {
    setOwnerText(text);
    const hit = owners.find((o) => o.label.toLowerCase() === text.trim().toLowerCase());
    if (hit) set({ owner: hit.id });
    else if (!text.trim()) set({ owner: "" });
  };
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2" data-testid="pod-filters">
      <form
        role="search"
        className="relative min-w-0 flex-1 basis-56 md:max-w-xs"
        onSubmit={(e) => {
          e.preventDefault();
          set({ q: q.trim() });
        }}
      >
        <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <input
          type="search"
          aria-label="Search pods"
          placeholder="Search pods, slugs, owners"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          className={`${control} w-full pl-7`}
        />
      </form>
      <input
        list="pod-owner-options"
        aria-label="Owner"
        placeholder="Owner: anyone"
        value={ownerText}
        onChange={(e) => pickOwner(e.target.value)}
        className={`${control} w-44`}
      />
      <datalist id="pod-owner-options">
        {owners.map((o) => (
          <option key={o.id} value={o.label} />
        ))}
      </datalist>
      <select aria-label="App" value={params.get("app") ?? ""} onChange={(e) => set({ app: e.target.value })} className={control}>
        <option value="">App: any</option>
        {apps.map((a) => (
          <option key={a} value={a}>
            {a}
          </option>
        ))}
      </select>
      <select aria-label="Agent" value={params.get("agent") ?? ""} onChange={(e) => set({ agent: e.target.value })} className={control}>
        <option value="">Agent: any</option>
        {agents.map((a) => (
          <option key={a.value} value={a.value}>
            {a.label}
          </option>
        ))}
      </select>
    </div>
  );
}
