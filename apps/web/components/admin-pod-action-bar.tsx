"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { ChevronDown, ExternalLink } from "lucide-react";
import type { PodSize } from "@podway/shared";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useConfirm } from "@/components/ui/use-confirm";
import { ResizeAction } from "@/components/admin-pod-controls";
import { SESSION_INTERRUPT_WARNING } from "@/lib/pod-copy";
import { adminDestroyPod, adminRestartAgent, adminRollbackPod, adminSleepPod, adminUpdatePod, adminWakePod } from "@/lib/admin-pod-actions";

const AMBER = "border-warning/40 text-warning hover:bg-warning/10 hover:text-warning";

/**
 * The admin pod page's ONE action bar (owner, 2026-11-04): Open owner's cockpit · Run doctor · Update…,
 * then More ▾ = Restart agent · Diagnostics · Resize… · Suspend/Resume · Rollback… · ─ · Delete pod….
 * Every consequential action asks first (useConfirm); the result shows inline.
 */
export default function AdminPodActionBar({
  id,
  status,
  size,
  stale,
  canRollback,
  ownedByYou,
}: {
  id: string;
  status: string;
  size: PodSize;
  stale: boolean;
  canRollback: boolean;
  /** The owner cockpit is owner-scoped: it refuses anyone else, so for other users' pods it is shown but disabled. */
  ownedByYou: boolean;
}) {
  const router = useRouter();
  const { confirm, dialog } = useConfirm();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [resizeOpen, setResizeOpen] = useState(false);
  const running = status === "running";
  const suspended = status === "suspended";

  const run = (fn: () => Promise<{ error: string } | void>, after?: () => void) =>
    start(async () => {
      setError(null);
      const r = await fn();
      if (r && "error" in r) setError(r.error);
      else {
        after?.();
        router.refresh();
      }
    });

  const ask = async (opts: Parameters<typeof confirm>[0], fn: () => Promise<{ error: string } | void>, after?: () => void) => {
    if (await confirm(opts)) run(fn, after);
  };

  return (
    <div className="flex flex-col items-end gap-1" data-testid="pod-action-bar">
      {dialog}
      <div className="flex flex-wrap items-center gap-2">
        {ownedByYou ? (
          <Button asChild size="sm">
            <a href={`/dashboard/pods/${id}`} target="_blank" rel="noopener noreferrer">
              Open owner&rsquo;s cockpit <ExternalLink className="size-3.5" />
            </a>
          </Button>
        ) : (
          <Button size="sm" disabled title="The cockpit only opens for the pod's owner. Use this page instead.">
            Open owner&rsquo;s cockpit <ExternalLink className="size-3.5" />
          </Button>
        )}
        <Button asChild variant="outline" size="sm">
          <Link href={`/admin/pods/${id}?tab=health`}>Run doctor</Link>
        </Button>
        <Button
          variant="outline"
          size="sm"
          className={AMBER}
          disabled={pending || !stale || !running}
          title={!stale ? "Already on the latest image" : undefined}
          onClick={() =>
            ask(
              { title: "Update this pod?", message: "It restarts on the latest image. Files, apps and sign-in are kept.", warning: SESSION_INTERRUPT_WARNING, confirmLabel: "Update" },
              () => adminUpdatePod(id),
            )
          }
        >
          Update…
        </Button>
        {/* modal={false}: a confirm opened from a menu item must not inherit the menu's focus/pointer lock. */}
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm" disabled={pending}>
              More <ChevronDown className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuItem
              disabled={!running}
              onClick={() =>
                ask(
                  { title: "Restart the agent?", message: "The agent restarts in its window and continues the conversation.", warning: SESSION_INTERRUPT_WARNING, confirmLabel: "Restart agent" },
                  () => adminRestartAgent(id),
                )
              }
            >
              Restart agent
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => router.push(`/admin/pods/${id}?tab=health#diagnostics`)}>Diagnostics</DropdownMenuItem>
            <DropdownMenuItem onClick={() => setResizeOpen(true)}>Resize…</DropdownMenuItem>
            {suspended ? (
              <DropdownMenuItem onClick={() => ask({ title: "Resume this pod?", confirmLabel: "Resume" }, () => adminWakePod(id))}>Resume</DropdownMenuItem>
            ) : (
              <DropdownMenuItem
                disabled={!running}
                onClick={() =>
                  ask(
                    { title: "Suspend this pod?", message: "It stops until it is resumed. The owner sees it suspended.", warning: SESSION_INTERRUPT_WARNING, confirmLabel: "Suspend" },
                    () => adminSleepPod(id),
                  )
                }
              >
                Suspend
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
              disabled={!canRollback}
              onClick={() =>
                ask(
                  { title: "Roll back to the previous image?", message: "The pod restarts on the image it ran before its last update.", warning: SESSION_INTERRUPT_WARNING, confirmLabel: "Roll back" },
                  () => adminRollbackPod(id),
                )
              }
            >
              Rollback…
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              onClick={() =>
                ask(
                  {
                    title: "Delete this pod?",
                    message: "Permanently deletes the pod AND its home volume. Files, Claude login and data are gone for good.",
                    confirmLabel: "Delete pod",
                    destructive: true,
                  },
                  () => adminDestroyPod(id),
                  () => router.push("/admin/pods"),
                )
              }
            >
              {/* "Delete", the owner's own word — one verb for this keeps support conversations unambiguous. */}
              Delete pod…
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {error && (
        <p role="alert" className="text-[12px] text-destructive">
          {error}
        </p>
      )}
      <ResizeAction id={id} size={size} open={resizeOpen} onOpenChange={setResizeOpen} />
    </div>
  );
}
