"use client";

import { useEffect, useState, useTransition } from "react";
import { sharePodSecret } from "@/lib/secret-share-actions";
import type { ShareTarget } from "@/lib/secret-share";
import { Server } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { StatusBadge } from "@/components/pod-status";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

const pods = (n: number) => `${n} pod${n === 1 ? "" : "s"}`;

/** "Share <KEY> with another pod" — copies the value server-side into the picked pods. */
export function ShareSecretDialog({
  slug,
  secretKey,
  targets,
  onClose,
  onShared,
}: {
  slug: string;
  /** null = closed. */
  secretKey: string | null;
  targets: ShareTarget[];
  onClose: () => void;
  onShared: (notice: string) => void;
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [replace, setReplace] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    setSelected(new Set());
    setReplace(false);
    setError(null);
  }, [secretKey]);

  const key = secretKey ?? "";
  const hasKey = (t: ShareTarget) => t.keys.includes(key);
  // Turning "Replace" off drops any already-set pod from the selection — those are skipped now.
  const toggleReplace = (on: boolean) => {
    setReplace(on);
    if (!on) setSelected((s) => new Set([...s].filter((p) => !targets.find((t) => t.slug === p && hasKey(t)))));
  };
  const toggle = (p: string, on: boolean) =>
    setSelected((s) => {
      const n = new Set(s);
      if (on) n.add(p);
      else n.delete(p);
      return n;
    });

  const share = () =>
    start(async () => {
      setError(null);
      const r = await sharePodSecret(slug, key, [...selected], replace);
      if ("error" in r) return setError(r.error);
      if (r.failed.length) {
        setError(`Couldn't share with ${r.failed.map((f) => f.slug).join(", ")}: ${r.failed[0]!.error}`);
        return;
      }
      onShared(
        `Shared ${key} with ${pods(r.shared.length)}` +
          (r.skipped.length ? ` · ${r.skipped.length} skipped (already set)` : "") +
          ".",
      );
    });

  return (
    <Dialog open={secretKey !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            Share <span className="font-mono">{key}</span> with another pod
          </DialogTitle>
          <DialogDescription>
            Copies the value. Each pod keeps its own copy — changing it later here won&apos;t change the others.
          </DialogDescription>
        </DialogHeader>

        {/* Variant A (owner, 2026-10-29): each pod is a small card with a server icon and a bold name, so
            pod names never read like the option text below; a picked card turns blue. The replace option
            is a SWITCH (a different control from the pod checkboxes), under a divider, with its own line. */}
        <ul className="flex flex-col gap-2">
          {targets.map((t) => {
            const already = hasKey(t);
            const locked = already && !replace;
            const on = selected.has(t.slug);
            const note = already
              ? replace
                ? "Already set · will be replaced"
                : "Already set · skipped"
              : t.status !== "running"
                ? "Applies when it starts"
                : null;
            return (
              <li key={t.slug}>
                <label
                  className={`flex items-center gap-3 rounded-lg border px-3 py-2.5 transition-colors ${
                    on ? "border-primary bg-primary/10" : "border-border bg-white/[0.02]"
                  } ${locked ? "cursor-default opacity-70" : "cursor-pointer hover:bg-white/[0.06]"}`}
                >
                  <input
                    type="checkbox"
                    className="size-4 shrink-0 accent-[var(--primary)]"
                    checked={on}
                    disabled={locked || pending}
                    onChange={(e) => toggle(t.slug, e.target.checked)}
                  />
                  <Server className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] font-semibold text-foreground">{t.name}</span>
                    {note && <span className="block text-[12px] text-muted-foreground">{note}</span>}
                  </span>
                  <StatusBadge status={t.status} />
                </label>
              </li>
            );
          })}
        </ul>

        <div className="flex items-start gap-3 border-t border-border/60 pt-3.5">
          <Switch
            id="share-replace"
            checked={replace}
            disabled={pending}
            onCheckedChange={(v) => toggleReplace(v === true)}
            aria-describedby="share-replace-hint"
          />
          <div className="min-w-0">
            <label htmlFor="share-replace" className="text-sm font-medium">
              Replace existing values
            </label>
            <p id="share-replace-hint" className="text-[12px] text-muted-foreground">
              {replace
                ? "Pods that already have this key get this value."
                : "Off: pods that already have this key keep their own value."}
            </p>
          </div>
        </div>

        {error && <p className="text-[13px] text-destructive">{error}</p>}

        <DialogFooter>
          <Button variant="ghost" disabled={pending} onClick={onClose}>
            Cancel
          </Button>
          <Button pending={pending} pendingLabel="Sharing…" disabled={pending || selected.size === 0} onClick={share}>
            {selected.size === 0 ? "Share" : `Share with ${pods(selected.size)}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
