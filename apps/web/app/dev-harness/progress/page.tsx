"use client";
// Dev-only visual harness for the honest progress screen (honest-pod-progress): the real PodUpdating
// with realistic step logs. `?case=resize|quick|interrupted`. Times are relative to page load.
import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import PodUpdating from "@/components/pod-updating";
import type { PodOperation } from "@podway/shared/pod-operation";

const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString();

const CASES: Record<string, { kind: "update" | "resize"; op: PodOperation; oom: number; elapsed: number }> = {
  // The 2026-11-04 incident, as the new screen tells it.
  resize: {
    kind: "resize",
    oom: 9,
    elapsed: 85,
    op: {
      id: "h1",
      kind: "resize",
      startedAt: ago(85),
      steps: [
        { key: "handoff", state: "skipped", startedAt: ago(85), endedAt: ago(48), reason: "Handoff skipped: the agent's window was not accepting input (a dialog or menu was open)" },
        { key: "stop", state: "active", startedAt: ago(48) },
      ],
    },
  },
  quick: {
    kind: "update",
    oom: 0,
    elapsed: 9,
    op: { id: "h2", kind: "quick", startedAt: ago(9), steps: [{ key: "switch", state: "done", startedAt: ago(9), endedAt: ago(3) }, { key: "agent", state: "active", startedAt: ago(3) }] },
  },
  interrupted: {
    kind: "update",
    oom: 0,
    elapsed: 312,
    op: {
      id: "h3",
      kind: "update",
      startedAt: ago(312),
      finishedAt: ago(1),
      outcome: "interrupted",
      reason: "Boot the pod took longer than its 240 s limit",
      steps: [
        { key: "handoff", state: "done", startedAt: ago(312), endedAt: ago(300), reason: "Handoff written" },
        { key: "stop", state: "done", startedAt: ago(300), endedAt: ago(281) },
        { key: "recreate", state: "done", startedAt: ago(281), endedAt: ago(262) },
        { key: "boot", state: "failed", startedAt: ago(262), endedAt: ago(1), reason: "Took longer than its 240 s limit, so it was stopped. Your pod was started again on its previous version." },
      ],
    },
  },
};

function Pick() {
  const c = CASES[useSearchParams().get("case") ?? "resize"] ?? CASES.resize;
  return (
    <PodUpdating
      name="crypto sail club"
      slug="conceptual-rodent-17eb"
      environmentName="byo-project"
      agentsLabel="Claude Code"
      kind={c.kind}
      stage={null}
      elapsedSec={c.elapsed}
      operation={c.op}
      oomLast24h={c.oom}
    />
  );
}

export default function Harness() {
  if (process.env.NODE_ENV === "production") return null;
  return (
    <Suspense>
      <Pick />
    </Suspense>
  );
}
