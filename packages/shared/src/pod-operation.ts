/**
 * One pod operation — an image update, a resize or a quick (bundle) update — as an ordered,
 * forward-only step log (honest-pod-progress, owner 2026-11-04). The pod row holds the open (or the
 * last) operation; the progress screen renders it instead of guessing from one stage string.
 * Pure: no I/O, so the server and the browser share it.
 */

export type OperationKind = "update" | "resize" | "quick" | "resume";
export type StepState = "active" | "done" | "skipped" | "failed";
export type OperationOutcome = "ok" | "failed" | "rolled_back" | "interrupted";

export interface OperationStep {
  key: string;
  state: StepState;
  startedAt: string;
  endedAt?: string;
  /** Plain words for the owner: why a step was skipped/failed, or what a done step produced. */
  reason?: string;
}

export interface PodOperation {
  id: string;
  kind: OperationKind;
  startedAt: string;
  finishedAt?: string;
  outcome?: OperationOutcome;
  reason?: string;
  /** Recorded steps, in step-list order. A step never in here was not reached. */
  steps: OperationStep[];
}

export interface StepDef {
  key: string;
  label: string;
  /** What it usually takes. Past it the screen says "taking longer than usual". */
  usualSec: number;
  /** Hard limit. Past it the step fails and the operation ends as interrupted. */
  capSec: number;
}

const HANDOFF: StepDef = { key: "handoff", label: "Hand off to the agent", usualSec: 20, capSec: 75 };
const STOP: StepDef = { key: "stop", label: "Stop the pod", usualSec: 30, capSec: 90 };
const BOOT: StepDef = { key: "boot", label: "Boot the pod", usualSec: 40, capSec: 240 };
const AGENT: StepDef = { key: "agent", label: "Wait for the agent", usualSec: 20, capSec: 180 };

/** The fixed step list per kind (owner-approved limits: hand-off 75 s, stop 90 s, boot 4 min). */
export const OPERATION_STEPS: Record<OperationKind, StepDef[]> = {
  // "bundle": the new image boots on the app files it was built with; the latest bundle goes on right after,
  // in the same update, so the pod ends fully current (owner, 2026-11-05: a bulk image update left 3 pods
  // showing "Update available" again). Skipped when the image is already current.
  update: [
    HANDOFF, STOP, { key: "recreate", label: "Recreate the machine", usualSec: 20, capSec: 180 }, BOOT, AGENT,
    { key: "bundle", label: "Latest app files", usualSec: 15, capSec: 180 },
  ],
  resize: [HANDOFF, STOP, { key: "resize", label: "Resize the machine", usualSec: 10, capSec: 120 }, BOOT, AGENT],
  // Quick updates restart the pod-agent, which ends the agent's background tasks: they hand off first too
  // (owner, 2026-11-11: "a little longer, but safer").
  quick: [
    HANDOFF,
    { key: "switch", label: "Download and switch the code", usualSec: 15, capSec: 180 },
    { key: "agent", label: "Check the agent", usualSec: 10, capSec: 90 },
  ],
  // Resume of a pod whose machine was removed while it was suspended (suspend-archive step 1).
  resume: [{ key: "recreate", label: "Set up a new machine", usualSec: 20, capSec: 180 }, BOOT, AGENT],
};

/** The provider's raw update stages (incus provider.ts `stage(...)`) → this model's step. Unknown → null. */
const PROVIDER_STAGE_TO_STEP: Record<string, string> = {
  stopping: "stop",
  recreating: "recreate",
  resizing: "resize",
  starting: "boot",
  booting: "boot",
  "restarting agent": "agent",
  "waiting for agent": "agent",
};
export function stepForProviderStage(stage: string): string | null {
  return PROVIDER_STAGE_TO_STEP[stage] ?? null;
}

export function newOperation(id: string, kind: OperationKind, now: string): PodOperation {
  return { id, kind, startedAt: now, steps: [] };
}

function order(kind: OperationKind, key: string): number {
  return OPERATION_STEPS[kind].findIndex((s) => s.key === key);
}

/**
 * Move the operation FORWARD. Starting step K closes every still-active earlier step as done. A write
 * for a step before the newest recorded one, an unknown step, or any write to a finished operation is
 * ignored — so a late or out-of-order stage report can never send the screen backwards.
 */
export function advance(op: PodOperation, key: string, state: StepState, now: string, reason?: string): PodOperation {
  if (op.finishedAt) return op;
  const idx = order(op.kind, key);
  if (idx < 0) return op;
  const last = op.steps[op.steps.length - 1];
  const lastIdx = last ? order(op.kind, last.key) : -1;
  if (idx < lastIdx) return op;
  if (idx === lastIdx) {
    if (last.state !== "active" || state === "active") return op; // already closed, or a repeat start
    const steps = op.steps.slice(0, -1).concat({ ...last, state, endedAt: now, ...(reason ? { reason } : {}) });
    return { ...op, steps };
  }
  const closed = op.steps.map((s) => (s.state === "active" ? { ...s, state: "done" as const, endedAt: now } : s));
  const step: OperationStep = { key, state, startedAt: now, ...(state === "active" ? {} : { endedAt: now }), ...(reason ? { reason } : {}) };
  return { ...op, steps: closed.concat(step) };
}

/** End the operation. A still-active step becomes done on success, failed otherwise. Idempotent. */
export function finish(op: PodOperation, outcome: OperationOutcome, now: string, reason?: string): PodOperation {
  if (op.finishedAt) return op;
  const end: StepState = outcome === "ok" ? "done" : "failed";
  const steps = op.steps.map((s) => (s.state === "active" ? { ...s, state: end, endedAt: now } : s));
  return { ...op, steps, finishedAt: now, outcome, ...(reason ? { reason } : {}) };
}

/** The active step if it has passed its hard limit, else null. */
export function overdueStep(op: PodOperation, nowMs: number): { step: OperationStep; def: StepDef } | null {
  if (op.finishedAt) return null;
  const step = op.steps.find((s) => s.state === "active");
  if (!step) return null;
  const def = OPERATION_STEPS[op.kind].find((d) => d.key === step.key);
  if (!def) return null;
  return nowMs - Date.parse(step.startedAt) > def.capSec * 1000 ? { step, def } : null;
}

/** The newest recorded step key (for the legacy `updateStage` column the pods list still reads). */
export function currentStepKey(op: PodOperation): string | null {
  return op.steps[op.steps.length - 1]?.key ?? null;
}
