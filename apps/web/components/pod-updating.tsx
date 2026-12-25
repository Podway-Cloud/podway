"use client";

import { useEffect, useState } from "react";
import { PhaseHeader } from "@/components/phase-header";
import { Check, Loader2, Minus, X } from "lucide-react";
import { OPERATION_STEPS, type OperationStep, type PodOperation } from "@podway/shared/pod-operation";
import { Card, CardContent } from "@/components/ui/card";

/**
 * Full-page state shown WHILE a pod is updating (or resizing) — it REPLACES the cockpit,
 * because during a transition the only thing that matters is the transition. Terminal, stats,
 * secrets, preview and settings are gone until it finishes (the parent flips back to the
 * cockpit automatically when `updating` clears). Reuses the real backend stages + elapsed.
 */

/** The real provider stages (packages/provider/src/incus/provider.ts), in order, with owner-
 * friendly labels. The backend emits the raw key as `update_stage`; we map it to this list. */
const STAGES: { key: string; label: string; hint?: string }[] = [
  // The control plane emits "handoff" first (it asks the agent to save + pause before any stop). It
  // had NO entry here, so it fell through to index 0 and rendered as "Stopping the pod" with a frozen
  // bar — the "looks stuck" complaint. Naming it (and the bounded graceful-stop wait) makes the wait
  // legible instead of a hang.
  { key: "handoff", label: "Handing off to the agent", hint: "letting it save and pause — up to a minute" },
  { key: "stopping", label: "Stopping the pod", hint: "waiting for a clean shutdown to protect your files — up to a minute" },
  { key: "recreating", label: "Recreating the machine", hint: "new image — your volume is kept" },
  { key: "starting", label: "Starting" },
  { key: "booting", label: "Booting the pod" },
  { key: "restarting agent", label: "Restarting the agent" },
  { key: "waiting for agent", label: "Waiting for the agent", hint: "until it reports ready" },
  { key: "finishing", label: "Finishing up" },
];

function mmss(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.max(0, sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

export default function PodUpdating({
  name,
  slug,
  environmentName,
  agentsLabel,
  kind,
  stage,
  elapsedSec,
  aheadCount = null,
  operation = null,
  oomLast24h = 0,
}: {
  name: string | null;
  slug: string;
  environmentName: string;
  agentsLabel: string;
  kind: "update" | "resize" | "queued" | "resume";
  stage: string | null;
  elapsedSec: number;
  /** Pods still ahead of this one in the batch. Derived at render time, so it can be null. */
  aheadCount?: number | null;
  /** The pod's operation step log (honest-pod-progress). When present it is the ONLY source of the
   * step list; `stage` is the fallback for rows written before it existed. */
  operation?: PodOperation | null;
  /** Out-of-memory kills in the last 24 h: steps can be slow, so the screen says so. */
  oomLast24h?: number;
}) {
  // A live seconds tick so the elapsed counter moves even between the parent's poll cycles.
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  void tick;

  const verb = kind === "resume" ? "Resuming" : kind === "resize" ? "Resizing" : kind === "queued" ? "Queued" : "Updating";
  // Active stage = the emitted key; unknown/null → treat as the first (we've only just started).
  const activeIdx = Math.max(0, STAGES.findIndex((s) => s.key === stage));
  const pct = Math.min(100, Math.round(((activeIdx + 0.5) / STAGES.length) * 100));

  // QUEUED is a different screen, not a stage of this one: there is no progress to show, because
  // nothing has started. It takes over the cockpit for the same reason an update does — a bulk
  // update recreates pods one at a time, so this pod may wait ~36 minutes in a 24-pod batch, and an
  // owner who starts editing in that window gets cut off mid-change when its turn arrives.
  //
  // Deliberately NO elapsed timer and NO stage list: both would imply work is happening. The honest
  // signal is the queue position, which shrinks as the batch drains.
  if (kind === "queued") {
    return (
      <div className="mx-auto w-full max-w-xl px-4 py-8">
        <PhaseHeader title={name || slug} label="Queued for update" tone="warning" />
        <p className="font-mono text-[12px] text-muted-foreground/70">
          {environmentName} · {agentsLabel}
        </p>
        <p className="mt-2 text-[13.5px] text-muted-foreground">
          This pod restarts shortly as part of a batch update. Your workspace stays exactly as it is,
          and the cockpit comes back automatically when it&apos;s done.
        </p>
        <Card className="mt-6">
          <CardContent className="flex items-center gap-3 py-4">
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-warning" aria-hidden />
            <span className="text-[13.5px] text-foreground">
              {aheadCount === null
                ? "Waiting for its turn"
                : aheadCount === 0
                  ? "Starting next"
                  : `About ${aheadCount} pod${aheadCount === 1 ? "" : "s"} ahead`}
            </span>
          </CardContent>
        </Card>
        <p className="mt-4 text-[12.5px] text-muted-foreground/70">
          Controls are paused so a change you make now isn&apos;t interrupted part-way through. The web
          terminal still works if you need the pod before then.
        </p>
      </div>
    );
  }

  // RESUMING a suspended pod: nothing to step through — the machine starts, then its agent answers. Same
  // full-page takeover so the set-up wizard never flashes in between (podway ops, 2026-11-23). A pod whose
  // machine was removed has real steps (its operation), shown by the step list below.
  if (kind === "resume" && operation?.kind !== "resume") {
    return (
      <div className="mx-auto w-full max-w-xl px-4 py-8" data-testid="pod-resuming">
        <PhaseHeader title={name || slug} label="Resuming" tone="warning" />
        <p className="font-mono text-[12px] text-muted-foreground/70">
          {environmentName} · {agentsLabel}
        </p>
        <Card className="mt-6">
          <CardContent className="flex items-center gap-3 py-4">
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-warning" aria-hidden />
            <span className="text-[13.5px] text-foreground">Resuming…</span>
          </CardContent>
        </Card>
        <p className="mt-4 text-[12.5px] text-muted-foreground/70">
          Your files are exactly as you left them. The cockpit comes back by itself when the pod is up.
        </p>
      </div>
    );
  }

  const opKind = operation?.kind ?? (kind === "resize" ? "resize" : "update");
  const intro =
    opKind === "quick"
      ? "Updating Podway's code on this pod. Your apps keep running"
      : opKind === "resume"
        ? "Building a new machine for this pod. Your files are kept"
      : opKind === "resize"
        ? "Resizing this pod. Your workspace stays exactly as it is"
        : "Updating to a new pod image. Your workspace stays exactly as it is";

  return (
    <div className="mx-auto w-full max-w-xl px-4 py-8">
      <PhaseHeader title={name || slug} label={verb} tone="warning" />
      <p className="font-mono text-[12px] text-muted-foreground/70">
        {environmentName} · {agentsLabel}
      </p>
      <p className="mt-2 text-[13.5px] text-muted-foreground">
        {intro}, and the cockpit comes back automatically when it&apos;s done.
      </p>
      {operation ? (
        <OperationSteps op={operation} elapsedSec={elapsedSec} oomLast24h={oomLast24h} />
      ) : (
        <LegacyStages stage={stage} elapsedSec={elapsedSec} activeIdx={activeIdx} pct={pct} />
      )}
    </div>
  );
}

/** One row per step of the operation's kind, from the recorded log (never guessed). */
function OperationSteps({ op, elapsedSec, oomLast24h }: { op: PodOperation; elapsedSec: number; oomLast24h: number }) {
  // Times come from the clock, which differs between the server render and hydration (a hydration
  // mismatch the dev overlay showed as "1 Issue"). Render them only once mounted in the browser.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const defs = OPERATION_STEPS[op.kind];
  const byKey = new Map<string, OperationStep>(op.steps.map((s) => [s.key, s]));
  const newest = op.steps.length ? defs.findIndex((d) => d.key === op.steps[op.steps.length - 1].key) : -1;
  const now = mounted ? Date.now() : null;
  const rows = defs.map((def, i) => {
    const rec = byKey.get(def.key);
    // A step before the newest recorded one that never reported itself was passed without a report.
    const state = rec?.state ?? (i < newest ? "done" : "pending");
    const end = rec?.endedAt ? Date.parse(rec.endedAt) : now;
    const secs = rec && end !== null ? Math.max(0, Math.round((end - Date.parse(rec.startedAt)) / 1000)) : null;
    return { def, rec, state, secs };
  });
  const closed = rows.filter((r) => r.state === "done" || r.state === "skipped" || r.state === "failed").length;
  const active = rows.findIndex((r) => r.state === "active");
  const usualMin = Math.max(1, Math.round(defs.reduce((n, d) => n + d.usualSec, 0) / 60));
  const pct = Math.min(100, Math.round(((closed + (active >= 0 ? 0.5 : 0)) / defs.length) * 100));

  return (
    <>
      <div className="mt-6 mb-1.5 flex flex-wrap items-baseline gap-x-2.5">
        <span className="font-mono text-3xl font-semibold tabular-nums tracking-tight">{mounted ? mmss(elapsedSec) : "0:00"}</span>
        <span className="text-[12px] text-muted-foreground/70">
          {active >= 0 ? `step ${active + 1} of ${defs.length} · ` : ""}usually about {usualMin} min
        </span>
      </div>
      <div className="mb-5 h-1.5 overflow-hidden rounded-full bg-border" data-testid="operation-bar">
        <div className="h-full rounded-full bg-warning transition-all duration-700" style={{ width: `${pct}%` }} />
      </div>
      <Card>
        <CardContent className="py-1">
          <ul className="flex flex-col" data-testid="operation-steps">
            {rows.map(({ def, rec, state, secs }) => {
              const slow = state === "active" && secs !== null && secs > def.usualSec;
              return (
                <li
                  key={def.key}
                  data-step={def.key}
                  data-state={state}
                  className="flex items-start gap-3 border-t border-border py-2.5 first:border-t-0"
                >
                  <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full">
                    {state === "done" ? (
                      <Check className="size-4 text-success" />
                    ) : state === "skipped" ? (
                      <Minus className="size-4 text-warning" />
                    ) : state === "failed" ? (
                      <X className="size-4 text-destructive" />
                    ) : state === "active" ? (
                      <Loader2 className="size-4 animate-spin text-warning" />
                    ) : (
                      <span className="size-2 rounded-full bg-muted-foreground/25" />
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className={`text-[13.5px] ${state === "pending" ? "text-muted-foreground" : "font-medium"}`}>
                      {def.label}
                    </div>
                    {rec?.reason && (
                      <div
                        className={`text-[12px] ${
                          state === "skipped" ? "text-warning" : state === "failed" ? "text-destructive" : "text-muted-foreground/80"
                        }`}
                      >
                        {rec.reason}
                      </div>
                    )}
                    {slow && (
                      <div className="text-[12px] text-warning">
                        Taking longer than usual (usually {def.usualSec} s, limit {def.capSec} s)
                      </div>
                    )}
                  </div>
                  {secs !== null && (
                    <span className="shrink-0 pt-0.5 font-mono text-[12px] tabular-nums text-muted-foreground">{mmss(secs)}</span>
                  )}
                </li>
              );
            })}
          </ul>
        </CardContent>
      </Card>
      {oomLast24h > 0 && (
        <p
          role="note"
          className="mt-3 rounded-lg border border-warning/40 bg-warning/[0.06] px-3 py-2 text-[12.5px] leading-relaxed text-warning"
        >
          This pod ran out of memory {oomLast24h === 1 ? "once" : `${oomLast24h} times`} today, so its steps can be slow.
          A bigger size, or a lighter dev server, helps.
        </p>
      )}
    </>
  );
}

/** Rows written before the step log existed: the old single-stage view. */
function LegacyStages({ stage, elapsedSec, activeIdx, pct }: { stage: string | null; elapsedSec: number; activeIdx: number; pct: number }) {
  void stage;
  return (
    <>
      <div className="mt-6 mb-1.5 flex items-baseline gap-2.5">
        {/* Clock-derived: server and browser disagree by a second (old rows only). */}
        <span className="font-mono text-3xl font-semibold tabular-nums tracking-tight" suppressHydrationWarning>
          {mmss(elapsedSec)}
        </span>
        <span className="text-[12px] text-muted-foreground/70">elapsed · usually ~1–2 min</span>
      </div>
      <div className="mb-5 h-1.5 overflow-hidden rounded-full bg-border">
        <div
          className="h-full rounded-full bg-warning transition-all duration-700"
          style={{ width: `${pct}%` }}
        />
      </div>

      <Card>
        <CardContent className="py-1">
          <ul className="flex flex-col">
            {STAGES.map((st, i) => {
              const state = i < activeIdx ? "done" : i === activeIdx ? "active" : "pending";
              return (
                <li
                  key={st.key}
                  className="flex items-start gap-3 border-t border-border py-2.5 first:border-t-0"
                >
                  <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full">
                    {state === "done" ? (
                      <Check className="size-4 text-success" />
                    ) : state === "active" ? (
                      <Loader2 className="size-4 animate-spin text-warning" />
                    ) : (
                      <span className="size-2 rounded-full bg-muted-foreground/25" />
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div
                      className={`text-[13.5px] ${state === "pending" ? "text-muted-foreground" : "font-medium"}`}
                    >
                      {st.label}
                    </div>
                    {st.hint && (
                      <div className="text-[12px] text-muted-foreground/70">{st.hint}</div>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </CardContent>
      </Card>
    </>
  );
}
