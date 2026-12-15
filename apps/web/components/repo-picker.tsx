"use client";

import { useMemo, useState } from "react";
import { ChevronDown, Lock, Search, X } from "lucide-react";
import { cn } from "@/lib/utils";
import type { Repo } from "@/lib/github-connect";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";

/**
 * Repository picker (owner design "C · one field + bottom sheet", 2026-10-29): ONE field-height
 * trigger; tapping it opens a sheet (docked to the bottom on phones, a centred dialog from `sm:`)
 * with a search box over a single-select radio list. The inline list it replaces was tall enough to
 * push "Create my pod" below the fold, floated the pick to the top (confusing), and read as
 * multi-select. The ORDER never changes on pick — see `filterRepos`.
 */
function ago(iso: string): string {
  const s = Math.floor((Date.now() - Date.parse(iso)) / 1000);
  if (!Number.isFinite(s) || s < 0) return "";
  if (s < 3600) return "just now";
  const h = Math.floor(s / 3600);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d`;
  if (d < 30) return `${Math.floor(d / 7)}w`;
  if (d < 365) return `${Math.floor(d / 30)}mo`;
  return `${Math.floor(d / 365)}y`;
}

/** Case-insensitive name filter, most-recently-updated first. Independent of the selection on purpose. */
export function filterRepos(repos: Repo[], query: string): Repo[] {
  const q = query.trim().toLowerCase();
  const list = q ? repos.filter((r) => r.fullName.toLowerCase().includes(q)) : repos;
  return [...list].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

export function RepoPicker({
  repos,
  value,
  onChange,
  placeholder = "Search repositories…",
  triggerId,
  labelledBy,
  clearable = false,
}: {
  repos: Repo[];
  value: string;
  onChange: (repo: string) => void;
  /** Placeholder of the search box inside the sheet. */
  placeholder?: string;
  /** id for the trigger button, so the field's `<Label htmlFor>` targets it. */
  triggerId?: string;
  /** id of the field label, for `aria-labelledby` on the trigger + list. */
  labelledBy?: string;
  /** Show an "×" that clears a chosen repo (the launch form, where the repo is optional). */
  clearable?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const matches = useMemo(() => filterRepos(repos, query), [repos, query]);
  const chosen = repos.find((r) => r.fullName === value);
  const valueId = triggerId ? `${triggerId}-value` : undefined;

  function choose(repo: string) {
    onChange(repo);
    setOpen(false);
  }

  return (
    <>
      <div className="relative">
        <button
          id={triggerId}
          type="button"
          onClick={() => setOpen(true)}
          aria-haspopup="dialog"
          aria-labelledby={labelledBy && valueId ? `${labelledBy} ${valueId}` : labelledBy}
          className="flex h-10 w-full items-center gap-2 rounded-md border border-border/60 bg-transparent px-3 text-left text-sm transition-colors hover:bg-white/[0.02] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          {value ? (
            <>
              {chosen?.private && <Lock className="h-3.5 w-3.5 shrink-0 opacity-70" aria-label="private" />}
              <span id={valueId} className="min-w-0 flex-1 truncate font-medium text-foreground">
                {value}
              </span>
            </>
          ) : (
            <span id={valueId} className="min-w-0 flex-1 truncate text-muted-foreground">
              Choose a repository
            </span>
          )}
          {/* room for the clear button, which sits over the trigger (a button can't nest a button) */}
          {clearable && value && <span className="h-7 w-7 shrink-0" aria-hidden />}
          <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
        </button>
        {clearable && value && (
          <button
            type="button"
            aria-label="Clear repository"
            onClick={() => onChange("")}
            className="absolute top-1/2 right-8 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-white/[0.06] hover:text-foreground"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        )}
      </div>

      <Dialog
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (!o) setQuery("");
        }}
      >
        <DialogContent
          showCloseButton={false}
          // Touch: don't focus the search — the keyboard would cover the list. Desktop: focus it.
          onOpenAutoFocus={(e) => {
            if (window.matchMedia("(pointer: coarse)").matches) e.preventDefault();
          }}
          className={cn(
            "flex flex-col gap-3 overflow-hidden p-4",
            // phone: a bottom sheet, docked to the TOP of the keyboard and capped to the visible height
            // (iOS keeps the layout viewport full-height under the keyboard, so `bottom-0` + 75dvh hid
            // the results the moment you typed). Title + search stay on top; the list scrolls inside.
            // The --vv-* vars come from DialogContent itself (lib/use-visual-viewport).
            "top-auto bottom-[var(--vv-bottom,0px)] left-0 max-h-[min(75dvh,calc(var(--vv-height,100dvh)-0.5rem))] max-w-full translate-x-0 translate-y-0 rounded-t-xl rounded-b-none border-x-0 border-b-0",
            // sm+: the normal centred dialog
            "sm:top-[50%] sm:bottom-auto sm:left-[50%] sm:max-h-[min(36rem,calc(100dvh-2rem))] sm:max-w-md sm:translate-x-[-50%] sm:translate-y-[-50%] sm:rounded-xl sm:border",
          )}
        >
          <div className="mx-auto h-1 w-10 shrink-0 rounded-full bg-muted-foreground/40 sm:hidden" aria-hidden />
          <DialogTitle className="text-base">Choose a repository</DialogTitle>
          <div className="flex shrink-0 items-center gap-2 rounded-md border border-border/60 px-3">
            <Search className="h-3.5 w-3.5 shrink-0 opacity-50" aria-hidden />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={placeholder}
              aria-label="Search repositories"
              className="w-full bg-transparent py-2.5 text-sm outline-none placeholder:text-muted-foreground"
            />
          </div>
          <div
            role="radiogroup"
            aria-labelledby={labelledBy}
            className="-mx-4 min-h-0 flex-1 divide-y divide-border/50 overflow-y-auto overscroll-contain border-t border-border/50"
          >
            {matches.length === 0 ? (
              <p className="px-4 py-4 text-[13px] text-muted-foreground">
                {repos.length === 0 ? "No repositories found on this account." : "No repositories match."}
              </p>
            ) : (
              matches.map((r) => {
                const on = r.fullName === value;
                return (
                  <button
                    key={r.fullName}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    onClick={() => choose(r.fullName)}
                    className={cn(
                      "flex w-full items-center gap-3 px-4 py-3 text-left text-sm transition-colors",
                      on ? "bg-primary/10 text-foreground" : "text-muted-foreground hover:bg-white/[0.06] hover:text-foreground",
                    )}
                  >
                    <span
                      className={cn(
                        "flex h-4 w-4 shrink-0 items-center justify-center rounded-full border",
                        on ? "border-primary" : "border-muted-foreground/50",
                      )}
                      aria-hidden
                    >
                      {on && <span className="h-2 w-2 rounded-full bg-primary" />}
                    </span>
                    <span className="min-w-0 flex-1 truncate font-medium">{r.fullName}</span>
                    {r.private && <Lock className="h-3.5 w-3.5 shrink-0 opacity-70" aria-label="private" />}
                    <span className="shrink-0 tabular-nums text-[11.5px] text-muted-foreground">{ago(r.updatedAt)}</span>
                  </button>
                );
              })
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
