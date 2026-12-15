"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Check, Info, Loader2, OctagonAlert, RotateCw, Wrench } from "lucide-react";
import type { PodIssue } from "@podway/shared";
import { agentJobOf } from "@podway/shared/protocol";
import { ago } from "@/components/incident-banner";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { runPodDoctor } from "@/lib/actions";
import { runAdminPodDoctor } from "@/lib/admin-pod-actions";
import { qk } from "@/lib/query-keys";

const TONE = {
  critical: { Icon: OctagonAlert, cls: "text-destructive" },
  warn: { Icon: AlertTriangle, cls: "text-warning" },
  info: { Icon: Info, cls: "text-muted-foreground" },
} as const;

/**
 * The full health picture, in Admin — everything the strip deliberately hides:
 * `info` findings, per-agent issues (which the cards show in their own language),
 * and the healthy state stated explicitly.
 *
 * Saying "no problems found" HERE is right, while saying it on the cockpit's happy
 * path would be noise: someone opening this panel asked the question, so silence
 * would read as "it didn't run".
 */
type Finding = PodIssue & { fixed?: boolean; invasive?: boolean; toldAt?: string | null };

/** What doctor returns per finding — the owner and admin actions agree on this
 * shape, so the panel maps one way for both. */
type DoctorFinding = {
  id: string;
  title: string;
  /** What the `podway doctor` CLI prints. May name a terminal command — do NOT render this. */
  detail: string;
  /** The same finding written for someone reading the COCKPIT, who has no terminal. Falls back to
   * `detail` for a check that hasn't been given owner-facing wording yet (podway-doctor defaults the
   * field), so nothing renders blank. */
  ownerDetail?: string;
  severity: string;
  fixed?: boolean;
  invasive?: boolean;
  agent?: string;
  toldAt?: string | null;
};

export default function HealthPanel({
  slug,
  running,
  onConfirm,
  admin = false,
  agentLabel = "Claude",
  agentConnected,
}: {
  /** Is an agent signed in and connected? The healthy line says so only when it is true (podway ops,
   * 2026-11-23: "Session alive, agents running" on a pod with no Claude). Unknown (admin view) → neither. */
  agentConnected?: boolean;
  /** Who podway messages about an agent's own failing job ("Claude was told"). */
  agentLabel?: string;
  slug: string;
  running: boolean;
  /** Operator view: reads through the admin-scoped action (the owner action 404s
   * on someone else's pod) and offers check + safe only — replacing a user's files
   * is a decision for the person whose files they are. */
  admin?: boolean;
  /** Opens the cockpit's confirm dialog — invasive repairs must be consented to
   * separately, never folded into "fix what's safe". */
  onConfirm?: (c: {
    title: string;
    message?: React.ReactNode;
    warning?: React.ReactNode;
    confirmLabel: string;
    run: () => void;
  }) => void;
}) {
  const queryClient = useQueryClient();

  /** Doctor is the ACTIVE check: it probes things /healthz can't see (a missing runtime, a stale
   * setup marker) and, with fix, repairs what is safe. The action's finding shape is normalized here
   * once — the on-open check and the fix mutations both go through it. */
  const mapFindings = (issues: DoctorFinding[]): Finding[] =>
    issues.map((i) => ({
      ...i,
      severity: (i.severity === "critical" ? "critical" : i.severity === "info" ? "info" : "warn") as PodIssue["severity"],
      fixable: !i.fixed,
    }));

  // Doctor on open, and doctor on demand — ONE source (qk.doctor). The panel used to load the pod's
  // PASSIVE findings and then let "Run doctor" replace them with a DIFFERENT check set, so the button
  // appeared to clear a finding that came straight back on the next page load (owner, 2026-07-29).
  // Doctor now includes /healthz's findings, so both paths agree by construction. react-query: bounded
  // retry (a reject no longer hangs the spinner), no polling (an explicit check, not a live signal).
  const {
    data: checkData,
    isFetching: checking,
    error: checkErr,
    refetch,
  } = useQuery({
    queryKey: qk.doctor(slug),
    enabled: running,
    // Auto-refresh on remount/refocus (NOT polling): a stale finding must not freeze on screen after
    // the pod recovers. A real owner saw "disk 0% free" long after it cleared, with no way to clear
    // it but a hard reload — staleTime:Infinity never re-checked. 15s re-runs the check when the panel
    // is reopened or the tab is refocused, so a resolved issue disappears on its own.
    staleTime: 15_000,
    refetchOnWindowFocus: true,
    refetchInterval: false,
    // The comment above promised a bounded retry; the code never set one, so this ran react-query's
    // DEFAULT (3 tries with backoff) against an action that reaches into the pod. A slow or
    // unreachable pod therefore held `isFetching` true for a long time — and the skeleton is gated on
    // exactly that, so it read as permanently stuck until a hard reload (owner, 2026-09-06). One
    // retry for a blip, then settle and let the error branch render.
    retry: 1,
    queryFn: async () => {
      const r = admin ? await runAdminPodDoctor(slug, "check") : await runPodDoctor(slug, "check");
      if ("error" in r) throw new Error(r.error);
      return mapFindings(r.issues);
    },
  });

  // A fix re-runs doctor in fix mode and returns the fresh finding set; write it straight into the
  // query cache so the panel reflects the post-fix state without a second round-trip.
  const fixMut = useMutation({
    mutationFn: async (mode: "safe" | "invasive") => {
      const r =
        admin && mode !== "invasive" ? await runAdminPodDoctor(slug, mode) : await runPodDoctor(slug, mode);
      if ("error" in r) throw new Error(r.error);
      return mapFindings(r.issues);
    },
    onSuccess: (findings) => queryClient.setQueryData(qk.doctor(slug), findings),
  });
  const fixing = fixMut.isPending;

  // Not running ⇒ the pod can't report on itself; don't show stale cached findings.
  const all: Finding[] | null = running ? (checkData ?? null) : null;
  // Alerts option B: an agent's own background job is not the owner's finding — it renders as a quiet
  // grey row below ("Claude was told · nothing for you to do") and never offers a fix button.
  const issues = all?.filter((i) => !agentJobOf(i.id)) ?? null;
  const agentRows = all?.filter((i) => agentJobOf(i.id)) ?? [];
  const error = checkErr ? (checkErr as Error).message : fixMut.error ? (fixMut.error as Error).message : null;

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between gap-3">
        <span className="text-[13px] text-muted-foreground">
          {!running
            ? "The pod isn’t running, so it can’t report on itself."
            : issues === null
              ? "Checking…"
              : issues.length === 0
                ? agentRows.length
                  ? "Nothing for you to do."
                  : "Doctor found no problems."
                : `${issues.length} finding${issues.length === 1 ? "" : "s"}`}
        </span>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={!running || checking || fixing}
            onClick={() => void refetch()}
          >
            {checking ? <Loader2 className="size-3.5 animate-spin" /> : <RotateCw className="size-3.5" />}
            Run doctor
          </Button>
          {issues && issues.some((i) => i.fixable && !i.invasive) && (
            <Button size="sm" disabled={!running || fixing} onClick={() => fixMut.mutate("safe")}>
              {fixing ? <Loader2 className="size-3.5 animate-spin" /> : <Wrench className="size-3.5" />}
              Fix what&apos;s safe
            </Button>
          )}
          {/* Replacing files gets its OWN consent, with the consequence stated —
              a "fix what's safe" button must never quietly overwrite anything. */}
          {issues && issues.some((i) => i.fixable && i.invasive) && onConfirm && !admin && (
            <Button
              variant="outline"
              size="sm"
              disabled={!running || fixing}
              onClick={() =>
                onConfirm({
                  title: "Repair by replacing files?",
                  message: (
                    <>
                      This replaces{" "}
                      {issues
                        .filter((i) => i.fixable && i.invasive)
                        .map((i) => i.title.toLowerCase())
                        .join(" and ")}
                      . Your work in <code className="font-mono">~/work</code> is never touched.
                    </>
                  ),
                  warning: (
                    <>
                      The existing files are kept alongside as{" "}
                      <code className="font-mono">&lt;name&gt;.broken-&lt;timestamp&gt;</code>, so
                      nothing is destroyed — but the pod uses the fresh copies from here on.
                    </>
                  ),
                  confirmLabel: "Replace and repair",
                  run: () => fixMut.mutate("invasive"),
                })
              }
            >
              Repair (replaces files)
            </Button>
          )}
        </div>
      </div>

      {/* Skeleton only while genuinely in flight AND nothing has failed — a settled failure renders the
          error line below instead. Showing a skeleton for a failed check is indistinguishable from a
          check that never finishes. */}
      {running && issues === null && checking && !checkErr && (
        <div className="flex flex-col gap-2.5">
          <Skeleton className="h-14 w-full rounded-lg" />
          <Skeleton className="h-14 w-full rounded-lg" />
        </div>
      )}

      {running && issues !== null && issues.length === 0 && (
        checking && agentRows.length === 0 ? (
          <p className="flex items-center gap-2 text-[13px] text-muted-foreground">
            <Loader2 className="size-4 shrink-0 animate-spin" />
            Running doctor…
          </p>
        ) : (
          <p className="flex items-center gap-2 text-[13px] text-success">
            <Check className="size-4 shrink-0" />
            {agentConnected === undefined
              ? "Pod healthy · disk healthy"
              : agentConnected
                ? "Pod healthy · agent connected · disk healthy"
                : "Pod healthy · no agent connected"}
          </p>
        )
      )}

      {agentRows.map((i) => (
        <div key={i.id} data-testid="agent-job-row" className="flex items-start gap-2.5 text-[12.5px] text-muted-foreground">
          <span aria-hidden className="mt-1.5 size-2 shrink-0 rounded-full border-[1.5px] border-muted-foreground" />
          <span className="leading-relaxed">
            <span className="text-foreground">{agentJobOf(i.id)} keeps exiting</span>
            <br />
            {i.toldAt ? `${agentLabel} was told · ${ago(i.toldAt)}` : `${agentLabel} is being told`} · nothing for you to do
          </span>
        </div>
      ))}

      {error && <p className="text-[12.5px] text-destructive">{error}</p>}

      {issues?.map((i) => {
        const { Icon, cls } = TONE[i.severity];
        return (
          <div key={i.id} className="flex items-start gap-2.5 rounded-lg border border-border/60 p-3">
            <Icon className={`mt-0.5 size-4 shrink-0 ${cls}`} />
            <div className="flex flex-col gap-0.5">
              <span className="text-[13px] font-medium">{i.title}</span>
              <span className="text-[12.5px] leading-relaxed text-muted-foreground">
                {i.ownerDetail || i.detail}
              </span>
              <span className="mt-0.5 flex items-center gap-2 font-mono text-[11px] text-muted-foreground/70">
                {i.id}
                {i.fixed && <span className="text-success">fixed</span>}
                {!i.fixed && i.invasive && <span className="text-warning">replaces files</span>}
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}
