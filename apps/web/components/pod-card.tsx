"use client";

import { useState, useTransition, type CSSProperties, type ReactNode, type Ref } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowUpRight, AlertTriangle, GripVertical, Lock, Info, RefreshCw } from "lucide-react";
import { wakePod, retryPod, destroyPod, recordAppOpened } from "@/lib/actions";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/pod-status";
import { AgentLogo } from "@/components/agent-logo";
import { useConfirm } from "@/components/ui/use-confirm";
import { deriveState, codexChipFor, agentSignedIn, backgroundTasksLabel, type PodCardLive } from "@/lib/pod-visual-state";
import { cn } from "@/lib/utils";

/**
 * The dashboard "signal card" (B2, 2026-08-16): state-first, VERTICAL layout. A colour
 * SPINE down the left edge carries the pod's urgency so a stack of cards scans as a
 * colour column; the header pairs the name with a state pill; the agent's own activity
 * is written in words on its own line; then a divider and a FOOTER hold the preview
 * status (truthful about :3000) on the left and the actions on the right. A live-critical
 * problem rides a ribbon across the top. Ordering is MANUAL (drag the grip).
 */

// PodCardLive + deriveState + codexChipFor now live in @/lib/pod-visual-state (shared with the pod
// page). Re-exported here so existing importers (pod-card-list) keep working.
export type { PodCardLive };

/** "just now" / "3m ago" / "5h ago" / "2d ago" from a millisecond age — used for the card's
 * "active …" line off the AGENT's real idle (session mtime), which reflects remote-control and
 * autonomous work; the server-rendered `agoLabel` (from lastActiveAt) only sees terminal traffic. */
function agoFromMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "just now";
  const m = Math.floor(ms / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

export interface PodCardProps {
  slug: string;
  name: string | null;
  environmentTitle: string;
  status: string;
  agoLabel: string;
  previewPublic: boolean;
  previewUrl: string | null;
  hasSecrets?: boolean;
  lifecycle?: string;
  lifecycleLocked?: boolean;
  authedAt?: string | null;
  sessionUrl?: string | null;
  updateReady?: boolean;
  /** Only the app bundle is behind (a Quick update) — same tag, but bulk update does not take it. */
  quickReady?: boolean;
  /** Queued behind a batch update: the badge becomes a statement, not an invitation. */
  queued?: boolean;
  /** The bulk update skipped it as busy; it updates by itself once idle (a quiet note, not an invite). */
  updateWhenIdle?: boolean;
  updating?: boolean;
  /** The pod's CURRENT image digest (what it's leaving) — shown in the bulk-update list. */
  imageDigest?: string | null;
  /** Fleet-updates (C): "off" excludes this pod from the bulk "update idle pods" button. */
  autoUpdate?: "inherit" | "off";
  /** Raw ISO of last real activity — the client uses it for the idle-DWELL check that gates
   * the bulk-update button (agoLabel is display-only and can't be diffed). */
  lastActiveAtIso?: string;
  canRetry?: boolean;
  podAgents?: string[];
  /** Codex devices the owner confirmed pairing for — listed on the card like the pod page. */
  codexDevices?: { name: string; at: string }[];
  live?: PodCardLive | null;
  /** A cloud APP pod (app-first): it runs its app without an agent, so the card opens the app and an
   * unconnected Claude is an optional line, not "Finish setup". */
  appPod?: boolean;
}

/** Drag plumbing injected by the sortable list — the card stays renderable without it. */
export interface PodCardDrag {
  innerRef?: Ref<HTMLLIElement>;
  style?: CSSProperties;
  /** Keyboard/a11y attributes for the grip (focus it, Space to lift, arrows to move). */
  handleProps?: Record<string, unknown>;
  /** Pointer/touch listeners for the WHOLE card: the 24 px grip alone was "almost impossible to grab"
   * (owner, 2026-09-29) — a press beside it selected the name or grabbed the card link instead. */
  cardProps?: Record<string, unknown>;
  dragging?: boolean;
}

/** A first sign-in is a normal next step (blue); a sign-out or a waiting secret needs the owner soon
 * (amber); only a real fault is red (owner, 2026-10-27). */
const RIBBON_TONE = {
  info: "border-primary/25 bg-primary/10 text-primary",
  warn: "border-warning/30 bg-warning/10 text-warning",
  bad: "border-destructive/25 bg-destructive/10 text-destructive",
} as const;

export default function PodCard({
  slug,
  name,
  environmentTitle,
  status: serverStatus,
  agoLabel,
  previewUrl,
  previewPublic,
  authedAt = null,
  sessionUrl = null,
  updateReady = false,
  quickReady = false,
  queued = false,
  updateWhenIdle = false,
  updating: serverUpdating = false,
  canRetry = true,
  podAgents = [],
  codexDevices = [],
  live = null,
  appPod = false,
  drag,
}: PodCardProps & { drag?: PodCardDrag }) {
  const router = useRouter();
  const { confirm, dialog } = useConfirm();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  // No thumbnail yet (204) or a failed capture → no image box at all, never a broken-image icon.
  const [shotFailed, setShotFailed] = useState(false);
  const display = name?.trim() || slug;
  // Lifecycle from the live poll when we have it (keeps the card current between full
  // reloads — an update starting reflects on the next poll), else the server-rendered
  // prop. ALWAYS a server value, never local UI state.
  const status = live?.status ?? serverStatus;
  const updating = live?.updating ?? serverUpdating;
  // An app pod is in setup only while its app has not come up yet (it never needs Claude to run).
  const onboarding = !authedAt && !sessionUrl && (!appPod || live?.appListening === false);
  const reachable = status === "running" && !updating;
  const href = `/dashboard/pods/${slug}`;
  // Under memory pressure: the kernel PSI "some" avg10 says the pod stalled on memory >20% of the
  // last ~10s — its working set exceeds RAM and it's thrashing into swap (slow-but-alive). Show a
  // "size up" badge; the cockpit (this card's href) is where the owner resizes. Only when reachable
  // (a value only lands on a running, answering pod).
  const underPressure = reachable && (live?.memPressurePct ?? 0) >= 20;

  // WHICH agents the pod runs comes from the DURABLE list (podAgents), never from the
  // live health probe — a mid-update probe can transiently report only one agent, which
  // made the card drop Claude until a refresh. live.agents is used only for per-agent auth.
  const agents = podAgents.length ? podAgents : (live?.agents?.map((a) => a.id) ?? []);
  const hasClaude = agents.includes("claude-code") || agents.length === 0;
  const state = deriveState(status, updating, live, hasClaude, null, appPod);
  // An app pod's preview IS the app: the button says "Open <App>" (primary when Claude isn't there to open).
  const previewLabel = appPod ? `Open ${environmentTitle}` : "Preview";

  // Codex activity, derived on the pod from its rollout-log mtime (busy/idle). Codex now
  // gets the SAME vocabulary as Claude — Working / Idle — instead of a bare "Running" or
  // a separate "Paired/Ready" (pairing already shows on the Codex line as device pills).
  const codexStatus = live?.codexStatus ?? null;
  const codexChip = codexChipFor({ reachable, onboarding, hasClaude, agents, codexStatus });

  // Preview truth, three-valued: known-live → offer the button; known-empty → NO button
  // (the footer line says "No app on :3000"); unknown (older image / not running) →
  // offer it, claiming nothing.
  const previewKnown = reachable && live != null && live.appListening != null;
  const previewLive = previewKnown && live!.appListening === true;
  const showPreviewEnabled = previewUrl && reachable && (previewKnown ? previewLive : true);

  // The footer's action cluster depends on the pod's lifecycle state.
  const runAction = (fn: () => Promise<{ error?: string } | void>) => {
    setError(null);
    start(async () => {
      const r = await fn();
      if (r?.error) setError(r.error);
      else router.refresh();
    });
  };

  let actions: ReactNode;
  if (status === "error" || status === "gone") {
    actions = (
      <>
        {status === "error" && canRetry && (
          <Button pending={pending} pendingLabel="…" variant="outline" size="sm" className="h-9" disabled={pending} onClick={() => runAction(() => retryPod(slug))}>
            Try again
          </Button>
        )}
        <Button variant="outline" size="sm" className="h-9" disabled={pending} onClick={() => runAction(() => destroyPod(slug))}>
          Delete
        </Button>
      </>
    );
  } else if (status === "destroying") {
    actions = null;
  } else if (onboarding) {
    actions = (
      <>
        <Button asChild size="sm" className="h-9">
          <Link href={href}>Finish setup</Link>
        </Button>
        <Button
          pending={pending} pendingLabel="…"
          variant="outline"
          size="sm"
          className="h-9"
          disabled={pending}
          onClick={async () => {
            if (
              !(await confirm({
                title: "Delete this pod?",
                message: "Its app and data are removed.",
                confirmLabel: "Delete pod",
                cancelLabel: "Keep it",
                destructive: true,
              }))
            )
              return;
            runAction(() => destroyPod(slug));
          }}
        >
          Cancel
        </Button>
      </>
    );
  } else {
    actions = (
      <>
        {/* No Preview button when nothing serves :3000 — the "No app on :3000" line in
            the footer says why, without a dead/disabled control. */}
        {showPreviewEnabled && (
          <Button asChild variant={appPod && !sessionUrl ? "default" : "outline"} size="sm" className="h-9">
            {/* The button keeps its label and gains the state in an icon:
                  green dot  = preview is public, anyone with the link can open it
                  green lock = live, but only you
                Both green because both mean "serving"; the shape carries who can reach it.
                What was truncating to "Previ…" was the STATUS TEXT beside this button, not the
                button — that text is now dropped while a preview is live, since this button already
                says the same thing (owner, 2026-09-06). */}
            <a
              href={previewUrl!}
              target="_blank"
              rel="noopener"
              onClick={() => void recordAppOpened(slug).catch(() => undefined)}
              aria-label={`${appPod ? previewLabel : "Open preview"} (${previewPublic ? "public" : "only you"})`}
              title={previewPublic ? "Preview is public" : "Preview is visible only to you"}
            >
              {previewPublic ? (
                <span
                  className="size-2 shrink-0 rounded-full bg-success shadow-[0_0_5px_rgba(52,211,153,0.6)]"
                  aria-hidden
                />
              ) : (
                <Lock className={cn("size-3.5 shrink-0", !(appPod && !sessionUrl) && "text-success")} aria-hidden />
              )}
              {previewLabel}
              <ArrowUpRight />
            </a>
          </Button>
        )}
        {/* Resume only when genuinely suspended — NOT mid-update (an update briefly
            reads "suspended" on the row while the pod recreates; showing Resume then was
            a bug). */}
        {status === "suspended" && !updating && (
          <Button
            pending={pending} pendingLabel="Resuming…"
            variant="outline"
            size="sm"
            className="h-9"
            disabled={pending}
            onClick={async () => {
              if (
                !(await confirm({
                  title: `Resume ${display}?`,
                  message: "It starts using compute again and counts toward your slots.",
                  confirmLabel: "Resume",
                }))
              )
                return;
              runAction(() => wakePod(slug));
            }}
          >
            Resume
          </Button>
        )}
        {/* Primary "Open in Claude" jumps into the session (agent-marked). Codex-only
            pods have NO app shortcut and no separate "Open pod" button — clicking the
            card already opens the cockpit. */}
        {sessionUrl && reachable && (
          <Button asChild size="sm" className="h-9">
            <a href={sessionUrl} target="_blank" rel="noopener noreferrer">
              <AgentLogo agent="claude-code" className="size-[15px] rounded-[4px]" />
              Open in Claude <ArrowUpRight />
            </a>
          </Button>
        )}
      </>
    );
  }

  // The footer's left side: preview truth (running pods that report it) — else nothing.
  // A lock when the preview is owner-only (matches the cockpit's preview card).
  const previewStatus = previewKnown ? (
    previewLive ? (
      // NOTHING when the preview is live: the Preview button sits right next to this and already
      // carries the state in its icon, so this text only repeated it — and being the longest string
      // in the footer it was the one that truncated, to "Previ…" / "P…", which says nothing at all
      // (owner, 2026-09-06). The "no app" case below is NOT redundant: there is no button then, so
      // it is the only thing that explains the absence.
      null
    ) : (
      <span className="flex items-center gap-1.5">
        <span className="size-1.5 rounded-full border border-muted-foreground/60" aria-hidden />
        No app on :3000
      </span>
    )
  ) : null;

  const codexAgent = live?.agents?.find((a) => a.id === "codex");
  const codexAuthed = codexAgent ? agentSignedIn(codexAgent) : true;

  return (
    <li
      ref={drag?.innerRef}
      style={drag?.style}
      data-testid="pod-card"
      // No click guard here: dnd-kit itself stops the click that ends a drag. A second guard of ours
      // swallowed real taps after a drag (owner: "hold my finger … and nothing happens", 2026-09-30).
      {...(drag?.cardProps ?? {})}
      className={cn(
        // [-webkit-touch-callout:none]: no iOS link-preview pop-up on long-press (that is the long-press
        // gesture we use to pick the card up). touch-manipulation: no double-tap zoom delay on taps.
        "@container relative cursor-pointer select-none touch-manipulation overflow-hidden rounded-2xl border border-border bg-card transition-[colors,transform,box-shadow] [-webkit-touch-callout:none] hover:border-primary/55 has-[a:focus-visible]:border-primary",
        drag?.dragging && "z-10 scale-[1.02] opacity-95 shadow-2xl ring-2 ring-primary/40",
        state.ribbon && (state.ribbonTone ?? "bad") === "bad" && "border-destructive/40",
      )}
    >
      {/* Urgency spine — the state as a colour, readable before any word. */}
      <span aria-hidden className={cn("absolute inset-y-0 left-0 w-1", state.spine)} />

      {state.ribbon && (
        <div
          className={cn(
            "relative z-[1] flex items-center gap-2 border-b py-1.5 pl-[18px] pr-4 text-[12px] font-medium",
            RIBBON_TONE[state.ribbonTone ?? "bad"],
          )}
        >
          {state.ribbonTone === "info" ? <Info className="size-3.5 shrink-0" /> : <AlertTriangle className="size-3.5 shrink-0" />}
          <span className="min-w-0 truncate">{state.ribbon}</span>
        </div>
      )}

      <Link
        href={href}
        aria-label={`Open ${display}`}
        draggable={false}
        className="absolute inset-0 rounded-2xl outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
      />

      {/* pointer-events-none so a click anywhere on the card body falls THROUGH to the
          Link overlay above (open the cockpit); the grip and footer re-enable events for
          drag + buttons. Without this the wrapper sat over the Link and swallowed clicks. */}
      <div className="pointer-events-none relative z-[1] flex gap-2.5 px-[18px] pt-4 pb-3">
        {/* Drag grip — the pointer target that reorders; everything else opens. A
            comfortable hit area (touch) and a visible resting colour so it reads as
            "drag me", not decoration. */}
        <button
          type="button"
          aria-label={`Reorder ${display}`}
          {...(drag?.handleProps ?? {})}
          className={cn(
            "pointer-events-auto relative z-[2] -ml-1.5 -mt-0.5 flex h-8 w-6 shrink-0 cursor-grab touch-none items-start justify-center rounded pt-1 text-muted-foreground/70 hover:bg-surface-3 hover:text-foreground active:cursor-grabbing",
            !drag && "invisible",
          )}
        >
          <GripVertical className="size-4" />
        </button>

        <div className="pointer-events-none min-w-0 flex-1">
          {/* Header: name, then the state pill, then any update badge — all on the left. */}
          <div className="flex items-start gap-3">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="break-words text-[15.5px] font-semibold">{display}</span>
              {/* Status pill right after the name (owner, 2026-10-11) — reads as part of the title. */}
              {state.chip ? (
                <span
                  data-testid="pod-status"
                  className={cn(
                    "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11.5px] font-semibold",
                    state.chip.className,
                  )}
                >
                  {state.chip.pulse && <span className={cn("size-1.5 animate-pulse rounded-full", state.chip.dot)} aria-hidden />}
                  {state.chip.label}
                </span>
              ) : codexChip ? (
                <span
                  data-testid="pod-status"
                  title="Codex activity (inferred from its rollout log)"
                  className={cn(
                    "inline-flex shrink-0 items-center rounded-full border border-transparent px-2.5 py-0.5 text-[11.5px] font-semibold",
                    codexChip.className,
                  )}
                >
                  {codexChip.label}
                </span>
              ) : status === "running" && !updating && !live ? (
                // First paint, before the live agent signal lands: a neutral skeleton, NOT the
                // lifecycle word "Running" — which would otherwise flash to Idle/Working a beat
                // later once the poll returns. Keeps the pod-status testid so nothing regresses.
                <span
                  data-testid="pod-status"
                  aria-hidden
                  className="inline-flex h-[22px] w-16 shrink-0 animate-pulse items-center rounded-full border border-border bg-surface-2"
                />
              ) : (
                <StatusBadge status={updating ? "updating" : status} />
              )}
              {/* Only on a RUNNING pod — the badge is a call to update, which you can't act on for a
                  suspended/waking pod (a suspended pod picks up the image on its next resume anyway,
                  so surfacing it there is just noise). */}
              {/* A pod already QUEUED behind a batch update says so instead. "Update available" is an
                  invitation to act, and inviting a click on an update that is already coming — and whose
                  cockpit now refuses — is exactly the confusion this change exists to remove. */}
              {!updating && queued && status === "running" && (
                // NOT warning/orange — the update is already scheduled and coming, so this is
                // informational (no action needed), unlike the orange "Update available" invite below.
                <span className="shrink-0 rounded-md bg-white/[0.06] px-1.5 py-0.5 text-[11px] font-semibold text-muted-foreground">
                  Update queued
                </span>
              )}
              {!updating && !queued && updateWhenIdle && (updateReady || quickReady) && status === "running" && (
                <span data-testid="update-when-idle" className="shrink-0 rounded-md bg-white/[0.06] px-1.5 py-0.5 text-[11px] font-semibold text-muted-foreground">
                  Update when idle
                </span>
              )}
              {!updating && !queued && !updateWhenIdle && (updateReady || quickReady) && status === "running" && (
                <span className="shrink-0 rounded-md bg-warning/15 px-1.5 py-0.5 text-[11px] font-semibold text-warning">
                  Update available
                </span>
              )}
            </div>
          </div>

          <div className="mt-1 flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
            <span>{environmentTitle}</span>
            {/* While the pod is UPDATING it is being recreated: the agent is gone, so an idle time is
                stale by construction and "active just now" is actively wrong — it reads as though
                work is happening at the exact moment nothing can be (owner, 2026-09-06). The
                StatusBadge above already says "updating"; that is the whole status. */}
            {!updating && (
              <span>· active {live?.agentIdleMs != null ? agoFromMs(live.agentIdleMs) : agoLabel}</span>
            )}
            {/* Memory pressure — swap keeps it alive but it's thrashing (slow). Nudge a resize; the
                card links to the cockpit where Size lives. Warning token per ui-patterns. */}
            {underPressure && (
              <span
                title="This pod is low on memory and running slowly (thrashing into swap). Open it and bump the Size up."
                className="inline-flex items-center gap-1 rounded-md border border-warning/40 bg-warning/10 px-1.5 py-0.5 text-[11px] font-semibold text-warning"
              >
                Low on memory · size up
              </span>
            )}
          </div>

          {/* Agent line(s): who's doing what, in words. */}
          {reachable && (state.activity || agents.includes("codex")) && (
            <div className="mt-3.5 flex flex-col gap-1.5">
              {hasClaude && state.activity && (
                <span className="flex items-center gap-1.5 text-[13px] text-muted-foreground">
                  <AgentLogo agent="claude-code" className="size-[15px] rounded-[4px]" />
                  <span className="font-medium text-foreground/90">Claude</span>
                  <span className={cn("size-1.5 rounded-full", state.activity.dot)} aria-hidden />
                  {state.activity.text}
                </span>
              )}
              {hasClaude && backgroundTasksLabel(live) && (
                <span data-testid="background-tasks" className="flex items-center gap-1.5 pl-[21px] text-[12px] text-muted-foreground">
                  <RefreshCw className="size-3" aria-hidden />
                  {backgroundTasksLabel(live)}
                </span>
              )}
              {agents.includes("codex") && (
                <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[13px] text-muted-foreground">
                  <AgentLogo agent="codex" className="size-[15px] rounded-[4px]" />
                  <span className="font-medium text-foreground/90">Codex</span>
                  {/* Activity (from the rollout log) when known, then paired devices as
                      inline PILLS on the same line (like the pod page). */}
                  {codexStatus && (
                    <>
                      <span
                        className={cn(
                          "size-1.5 rounded-full",
                          codexStatus === "busy" ? "bg-success" : "bg-muted-foreground/70",
                        )}
                        aria-hidden
                      />
                      {codexStatus === "busy" ? "working" : "idle"}
                    </>
                  )}
                  {codexDevices.length > 0 ? (
                    codexDevices.map((d) => (
                      <span
                        key={`${d.name}-${d.at}`}
                        className="rounded-full border border-border bg-surface-2 px-2 py-0.5 text-[11.5px] text-foreground/80"
                      >
                        {d.name}
                      </span>
                    ))
                  ) : (
                    <span>· {codexAuthed ? "no devices paired yet" : "not signed in yet"}</span>
                  )}
                </span>
              )}
            </div>
          )}

        </div>
        {/* Preview thumbnail on the right — only when the CARD is wide enough (container query, so a
            two-column grid on a laptop doesn't squeeze it) and the app is really serving. The pod shoots
            its own app at 1200×750, so the frame is 16:10: the whole shot fits, nothing cropped. */}
        {/* Clicking it opens the preview (like the Preview button), not the cockpit; the hover border says so. */}
        {previewLive && previewUrl && status === "running" && !updating && !shotFailed && (
          <a
            href={previewUrl}
            target="_blank"
            rel="noopener"
            onClick={() => void recordAppOpened(slug).catch(() => undefined)}
            aria-label="Open preview"
            title="Open preview"
            draggable={false}
            className="pointer-events-auto relative z-[2] hidden shrink-0 self-start rounded-lg border border-border/70 transition-[border-color,box-shadow] hover:border-primary hover:shadow-[0_0_0_3px] hover:shadow-primary/25 focus-visible:border-primary focus-visible:outline-none @[620px]:block"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={`/api/pods/${slug}/preview-shot`}
              alt=""
              loading="lazy"
              draggable={false}
              onError={() => setShotFailed(true)}
              className="block aspect-[16/10] w-[208px] rounded-[7px] bg-surface-2 object-cover object-top"
            />
          </a>
        )}
      </div>
      {/* Footer spans the FULL card width (below the thumbnail too), so the actions sit at the right
          edge; left padding lines it up with the text column (card 18px + grip + gap). */}
      <div className="pointer-events-none relative z-[1] -mt-3 pb-3 pl-[46px] pr-[18px]">
        {/* Divider + footer: preview truth on the left (truncates), actions pinned
            right. NO wrap — on a phone the status shrinks rather than dropping the
            buttons onto a second, left-aligned line. */}
        {actions && (
          <div className="pointer-events-auto relative z-[2] mt-3.5 flex items-center justify-between gap-2 border-t border-border/70 pt-3">
            <span className="min-w-0 truncate text-[12.5px] text-muted-foreground">{previewStatus}</span>
            <div className="flex shrink-0 items-center gap-2">{actions}</div>
          </div>
        )}
        {error && (
          <p className="pointer-events-auto relative z-[2] mt-2 truncate text-xs text-destructive" title={error}>
            {error}
          </p>
        )}
      </div>
      {dialog}
    </li>
  );
}
