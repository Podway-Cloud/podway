"use client";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { parseNotes, NoteList, updateSummaryLine, shortDigest, fmtDate, fmtSize, UPDATE_KIND } from "@/components/update-info-dialog";
import { imageVersionName, releaseVersion } from "@/lib/pod-image";

/** The image every eligible pod updates TO (the current pod-base). A serializable slice of the
 * manifest row — passed from the dashboard server component. */
export interface BulkTargetImage {
  digest: string | null;
  summary: string | null;
  notes: string | null;
  version: string | null;
  builtAt: string | null; // ISO
  sizeBytes: number | null;
}

export interface BulkPod {
  name: string;
  /** The pod's CURRENT image digest (what it's leaving), for the secondary column. */
  digest: string | null;
  /** The agent's TRUE idle duration in ms (session-file mtime) — NOT lastActiveAt (which only
   * tracks client-proxied terminal traffic and goes stale). Null when unknown. */
  idleMs: number | null;
  /** The same rule as the pod's own Update button: "full" = behind the image, "quick" = only the bundle. */
  kind?: "quick" | "full";
}

/** "idle 2h" / "idle 40m" / "idle 3d" — short and forgiving. */
function idleLabel(ms: number | null): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return "idle";
  const m = Math.floor(ms / 60000);
  if (m < 1) return "idle <1m";
  if (m < 60) return `idle ${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `idle ${h}h`;
  return `idle ${Math.floor(h / 24)}d`;
}

/**
 * The bulk "Update N idle pods" confirm. Replaces the old one-sentence prose with the same
 * image-update panel the cockpit shows (target build + what's new, technical changes collapsed) plus
 * a scannable list of exactly which pods update — so the owner sees WHAT changes and WHICH pods before
 * committing. Controlled by the parent (the button owns open state + the eligible-pod list).
 */
export function BulkUpdateDialog({
  open,
  onOpenChange,
  count,
  target,
  bundle = null,
  pods,
  busy = false,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  count: number;
  target: BulkTargetImage | null;
  /** The current app bundle every pod ends on (summary = the shipped bundles after the pinned image). */
  bundle?: BulkTargetImage | null;
  pods: BulkPod[];
  busy?: boolean;
  onConfirm: () => void;
}) {
  const parsed = parseNotes(target?.notes);
  const summary = target?.summary?.trim() || null;
  const builtAt = fmtDate(target?.builtAt ?? null);
  const size = fmtSize(target?.sizeBytes ?? null);
  const plural = count === 1 ? "" : "s";
  const anyFull = pods.some((p) => p.kind !== "quick");
  const bundleAt = fmtDate(bundle?.builtAt ?? null);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] max-w-lg flex-col gap-3">
        <DialogHeader>
          <DialogTitle>
            Update {count} idle pod{plural}
          </DialogTitle>
          <DialogDescription>
            They all update to the latest build below. Working, waiting, auto-update-off pods, and pods a
            running job holds are left alone.
          </DialogDescription>
        </DialogHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
          {/* Target build — de-carded: a plain labeled row (owner call — no boxed card), fenced by
              a divider above and below to set the target build apart. */}
          {/* Target — every pod ends on the current app bundle (a Full update puts it on right after the new
              image), so one "Updates to" names the final version. Without a bundle: the image, as before. */}
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 border-y border-border/60 py-3 text-[13px]">
            <span className="w-20 shrink-0 text-muted-foreground">Updates to</span>
            <span className="font-medium text-warning">{(bundle ? bundleAt : builtAt) ?? "the latest build"}</span>
            {imageVersionName(releaseVersion(target?.version, bundle?.version)) && (
              <span className="text-[12px] text-muted-foreground">{imageVersionName(releaseVersion(target?.version, bundle?.version))}</span>
            )}
            {!bundle && size && <span className="text-[12px] text-muted-foreground">· {size}</span>}
          </div>

          {/* What's new — the bundles first (they reach every pod), then the image's own note for Full pods. */}
          {(bundle?.summary?.trim() || (anyFull && (summary || !parsed.empty))) && (
            <div className="flex flex-col gap-1.5">
              <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                What&rsquo;s new
              </p>
              <div className="flex flex-col gap-2">
                {bundle?.summary?.trim() && (
                  <p className="whitespace-pre-line text-[13px] leading-relaxed">{bundle.summary.trim()}</p>
                )}
                {anyFull && (summary || !parsed.empty) && (
                  <div>
                    {bundle && (
                      <p className="text-[12px] text-muted-foreground">
                        Full restart pods also get the new system image{imageVersionName(target?.version) ? ` ${imageVersionName(target?.version)}` : ""}{size ? ` · ${size}` : ""}:
                      </p>
                    )}
                    {summary ? (
                      <p className="whitespace-pre-line text-[13px] leading-relaxed">{summary}</p>
                    ) : (
                      <p className="text-[13px] leading-relaxed text-muted-foreground">{updateSummaryLine(target?.notes)}</p>
                    )}
                    {!parsed.empty && (
                      <details className="group mt-2">
                        <summary className="w-fit cursor-pointer list-none rounded text-[11px] uppercase tracking-wide text-muted-foreground outline-none hover:text-foreground focus-visible:text-foreground">
                          <span className="group-open:hidden">Technical changes ▾</span>
                          <span className="hidden group-open:inline">Technical changes ▴</span>
                        </summary>
                        <div className="mt-2">
                          <NoteList entries={parsed.entries} />
                        </div>
                      </details>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* The list — WHICH pods, scannable, replacing the comma-joined sentence. Divider above to
              set the pod list apart (owner call). */}
          <div className="flex flex-col gap-1.5 border-t border-border/60 pt-3">
            <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              {count} pod{plural} will update
            </p>
            <ul>
              {pods.map((p, i) => (
                <li
                  key={`${p.name}-${i}`}
                  className="flex items-center gap-2.5 border-b border-border/40 py-2 text-[13px] last:border-b-0"
                >
                  <span
                    aria-hidden
                    className="size-[7px] shrink-0 rounded-full bg-success shadow-[0_0_0_3px_rgba(52,211,153,0.12)]"
                  />
                  <span className="min-w-0 flex-1 truncate font-medium">{p.name}</span>
                  <span className="ml-auto flex items-baseline gap-2 text-[12px] text-muted-foreground">
                    <span className={UPDATE_KIND[p.kind ?? "full"].className}>
                      {UPDATE_KIND[p.kind ?? "full"].label.split(" · ")[0]}
                    </span>
                    <span className="text-[11.5px]">{idleLabel(p.idleMs)}</span>
                    <span className="font-mono text-[11px]">{shortDigest(p.digest)}</span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </div>

        <div className="-mx-6 -mb-6 flex flex-none flex-col gap-2 border-t border-border/60 bg-background px-6 pt-3 pb-6">
          <p className="rounded-lg border border-warning/40 bg-warning/[0.06] px-3 py-2 text-[12.5px] leading-relaxed text-warning">
            All running tasks are interrupted, but your files are safe and the agent resumes where it left off.
          </p>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => onOpenChange(false)} disabled={busy}>
              Cancel
            </Button>
            <Button
              pending={busy} pendingLabel="Starting…"
              variant="outline"
              size="sm"
              className="border-warning/40 text-warning hover:bg-warning/10 hover:text-warning"
              disabled={busy}
              onClick={onConfirm}
            >
              {`Update ${count} pod${plural}`}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
