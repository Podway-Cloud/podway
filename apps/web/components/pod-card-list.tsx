"use client";

import { useEffect, useId, useState, useTransition } from "react";
import { useQuery, useQueryClient, keepPreviousData } from "@tanstack/react-query";
import { qk } from "@/lib/query-keys";
import {
  DndContext,
  MouseSensor,
  TouchSensor,
  KeyboardSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
  arrayMove,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import PodCard, { type PodCardProps, type PodCardLive } from "@/components/pod-card";
import { reorderPods, updateIdlePods } from "@/lib/actions";
import type { PodLiveSignals } from "@podway/control-plane";
import { apiGet } from "@/lib/api-fetch";
import { Button } from "@/components/ui/button";
import { BulkUpdateDialog, type BulkTargetImage } from "@/components/bulk-update-dialog";
import { RefreshCw } from "lucide-react";
import { agentNeedsReconnect, agentSignedIn } from "@/lib/pod-visual-state";
import { bulkResultLine } from "@/lib/pod-copy";

/** The server's bulk-update plan (GET /api/pods/update-plan): the pods the button offers. */
type BulkPlan = { pods: { id: string; name: string; kind: "full" | "quick"; idleMs: number; digest: string | null }[] };

/**
 * The dashboard's pod list with MANUAL drag-to-reorder. The WHOLE card is the drag target (an 8 px
 * move starts a drag, so a plain click still opens the pod); the grip is the keyboard handle. A drop persists the complete order
 * server-side; the optimistic local order holds until the next server render
 * confirms it. No auto-grouping — the owner's hand order is the order.
 */

function SortableCard({ card }: { card: PodCardProps }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: card.slug,
  });
  return (
    <PodCard
      {...card}
      drag={{
        innerRef: setNodeRef,
        style: { transform: CSS.Transform.toString(transform), transition },
        handleProps: attributes as unknown as Record<string, unknown>,
        cardProps: listeners,
        dragging: isDragging,
      }}
    />
  );
}

export default function PodCardList({
  cards,
  bulkUpdate = false,
  targetImage = null,
  targetBundle = null,
}: {
  cards: PodCardProps[];
  /** Cloud-only: show the "Update N idle pods" bulk button (self-host updates are host-level). */
  bulkUpdate?: boolean;
  /** The current pod-base image (what eligible pods update TO) — for the bulk-update modal. */
  targetImage?: BulkTargetImage | null;
  /** The current app bundle (what Quick pods update TO) and the shipped bundles they catch up on. */
  targetBundle?: BulkTargetImage | null;
}) {
  const [order, setOrder] = useState(() => cards.map((c) => c.slug));
  // Live signals via react-query: fetched off the render path (the server no longer blocks on them),
  // cached (so navigating back here paints the cards' live state instantly), then polled. A pod
  // mid-transition (updating/waking/provisioning) polls FAST (~3s) so its card reflects the change
  // within a couple seconds; steady state polls slowly (10s). react-query pauses the interval while
  // the tab is hidden (refetchIntervalInBackground defaults off) — the old `!document.hidden` guard.
  const { data: live = {} } = useQuery({
    queryKey: qk.liveSignals(),
    // queryFn returns the RAW owner rows — the ONE canonical cache shape for qk.liveSignals (the
    // cockpit header reads the same key with its own select). The Record shape this list wants is
    // built in `select`, so the two consumers never fight over the cached value.
    queryFn: () => apiGet<PodLiveSignals[]>("/api/pods/live-signals"),
    select: (rows): Record<string, PodCardLive> => {
      const next: Record<string, PodCardLive> = {};
      for (const r of rows)
        next[r.id] = {
          status: r.status,
          updating: r.updating,
          agentStatus: r.agentStatus,
          codexStatus: r.codexStatus,
          agentWaitingFor: r.agentWaitingFor,
          agentBackgroundTasks: r.agentBackgroundTasks,
          agentIdleMs: r.agentIdleMs,
          agents: r.agents,
          appListening: r.appListening,
          criticalIssue: r.criticalIssue,
          unreachable: r.unreachable,
        };
      return next;
    },
    // Transition state is read from the freshest poll result first (so a transition the poll
    // detects speeds up subsequent polls), else the server-rendered status. `query.state.data` is the
    // raw (pre-select) rows.
    refetchInterval: (query) => {
      const byId = new Map((query.state.data ?? []).map((r) => [r.id, r]));
      const transitioning = cards.some((c) => {
        const l = byId.get(c.slug);
        return (
          ["updating", "waking", "provisioning", "destroying", "resizing"].includes(l?.status ?? c.status) ||
          l?.updating ||
          c.updating
        );
      });
      return transitioning ? 3_000 : 10_000;
    },
    placeholderData: keepPreviousData,
  });
  // Server refreshes (AutoRefresh) can add/remove/reorder pods — resync whenever
  // the incoming set differs from what we're showing.
  useEffect(() => {
    const incoming = cards.map((c) => c.slug);
    setOrder((cur) =>
      cur.length === incoming.length && cur.every((s) => incoming.includes(s)) ? cur : incoming,
    );
  }, [cards]);

  // dnd-kit numbers its aria-describedby id from a module counter, so the server and the browser disagreed
  // ("DndDescribedBy-0" vs "-2") on every dashboard load; a React id is the same on both sides.
  const dndId = useId();
  const sensors = useSensors(
    // MOUSE: an 8 px move starts a drag, so a plain click still opens the pod.
    // TOUCH: a 0.4 s long-press picks the card up (like the iPhone home screen). It was 0.18 s — about
    // a normal tap's length, so taps turned into zero-distance "drags" and the pod never opened
    // (owner, 2026-09-30: "I hold my finger, feel a short vibration, and nothing happens"). Mouse and
    // touch are separate sensors (PointerSensor handled both), so a swipe scrolls instead of dragging.
    useSensor(MouseSensor, { activationConstraint: { distance: 8 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 400, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const byId = new Map(cards.map((c) => [c.slug, { ...c, live: live[c.slug] ?? c.live ?? null }]));
  const ordered = order.map((s) => byId.get(s)).filter(Boolean) as PodCardProps[];

  // Bulk "update idle pods" (cloud-only). The button's count and the modal's list are the SERVER's plan —
  // the same rules the action runs, never a client copy (the copy drifted and over-counted: "Update 4 idle
  // pods" started 3, then read "Update 1 idle pod", owner 2026-11-12). Polled with the live signals, and
  // re-read right after the action, so a queued or skipped pod never comes back as a stray button.
  const queryClient = useQueryClient();
  const { data: plan } = useQuery({
    queryKey: qk.bulkUpdatePlan(),
    queryFn: () => apiGet<BulkPlan>("/api/pods/update-plan"),
    enabled: bulkUpdate,
    refetchInterval: 10_000,
    placeholderData: keepPreviousData,
  });
  const bulkPods = bulkUpdate ? (plan?.pods ?? []) : [];
  const [bulkPending, startBulk] = useTransition();
  const [bulkMsg, setBulkMsg] = useState<string | null>(null);
  const [bulkOpen, setBulkOpen] = useState(false);

  // Auto-dismiss the "Updating N pods…" notice — it's an informational toast, not durable state. Left
  // to a plain setState it lingered until a page reload (owner, 2026-08-26); clear it once the updates
  // have had time to finish so it never sticks.
  useEffect(() => {
    if (!bulkMsg) return;
    const t = setTimeout(() => setBulkMsg(null), 30_000);
    return () => clearTimeout(t);
  }, [bulkMsg]);

  function confirmBulkUpdate() {
    setBulkMsg(null);
    // Close the modal RIGHT AWAY, before the server round-trip — leaving it open in a "Starting…"
    // busy state made its footer buttons flash/overlap the dialog as it later dismissed (owner,
    // 2026-09-11). Progress shows in the `bulkMsg` toast instead.
    setBulkOpen(false);
    const confirmed = new Set(bulkPods.map((p) => p.id));
    startBulk(async () => {
      const r = await updateIdlePods();
      // The plan the owner confirmed is spent: read the server's new one before the button can show again.
      await queryClient.refetchQueries({ queryKey: qk.bulkUpdatePlan() });
      // Name only the pods the owner was shown and did not start — not every behind pod (off, …).
      setBulkMsg("error" in r ? r.error : bulkResultLine(r.started, r.skipped.filter((s) => confirmed.has(s.id))));
    });
  }

  const onDragEnd = (e: DragEndEvent) => {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    // Save NOW, in the handler — not inside a setOrder updater. React runs updaters lazily at the next
    // render; on a slow phone that render was the user's next TAP, so the save (which refreshes
    // /dashboard) started with the tap and cancelled the navigation into the pod (CI flake, 2026-10-17).
    const next = arrayMove(order, order.indexOf(String(active.id)), order.indexOf(String(over.id)));
    setOrder(next);
    void reorderPods(next); // fire-and-forget; the next server render confirms
  };

  // Fleet reconnect summary — pods whose Claude/Codex login is expired or expiring within ~7 days, so
  // "N pods need me" reads at a glance instead of hunting the list (agent-auth-lifecycle).
  const RECONNECT_MS = 7 * 24 * 60 * 60 * 1000;
  const needReconnect = Object.values(live).filter((l) =>
    l.agents?.some(
      (a) =>
        agentNeedsReconnect(a) ||
        (agentSignedIn(a) && a.expiresAt != null && a.expiresAt > Date.now() && a.expiresAt - Date.now() < RECONNECT_MS),
    ),
  ).length;

  return (
    <>
      {needReconnect > 0 && (
        <div className="mb-3 flex items-center gap-2 rounded-lg border border-warning/35 bg-warning/[0.06] px-3 py-2 text-[12.5px] text-warning">
          <RefreshCw className="size-3.5 shrink-0" />
          {needReconnect} pod{needReconnect === 1 ? "" : "s"} need a reconnect — open the pod and use Reconnect
          in the Control tab.
        </div>
      )}
      <BulkUpdateDialog
        open={bulkOpen}
        onOpenChange={setBulkOpen}
        count={bulkPods.length}
        target={targetImage}
        bundle={targetBundle}
        pods={bulkPods}
        busy={bulkPending}
        onConfirm={confirmBulkUpdate}
      />
      {(bulkPods.length > 0 || bulkPending || bulkMsg) && (
        <div className="mb-3 flex items-center justify-end gap-3">
          {bulkMsg && (
            <span data-testid="bulk-update-result" className="text-[12.5px] text-muted-foreground">
              {bulkMsg}
            </span>
          )}
          {(bulkPods.length > 0 || bulkPending) && (
            <Button pending={bulkPending} pendingLabel="Starting…" variant="outline" size="sm" disabled={bulkPending} onClick={() => setBulkOpen(true)}>
              <RefreshCw className="mr-1.5 size-3.5" />
              {`Update ${bulkPods.length} idle pod${bulkPods.length === 1 ? "" : "s"}`}
            </Button>
          )}
        </div>
      )}
      <DndContext id={dndId} sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <SortableContext items={order} strategy={verticalListSortingStrategy}>
          <ul className="flex flex-col gap-3">
            {ordered.map((c) => (
              <SortableCard key={c.slug} card={c} />
            ))}
          </ul>
        </SortableContext>
      </DndContext>
    </>
  );
}
