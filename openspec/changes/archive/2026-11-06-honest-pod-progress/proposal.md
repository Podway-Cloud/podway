# Honest pod progress (update, resize, quick update)

## Why

On 2026-11-04 the owner resized "crypto sail club" to XL. The progress screen showed "Handing off"
as done. About 30 s later it jumped BACK to "Handing off" and stayed there. Meanwhile the pod
stopped, resized and restarted. Claude got no hand-off message. The owner's verdict: "the whole
resize/update flow seems off".

The cause is in the design, not in one line. Progress is one mutable text field
(`pods.update_stage`). Several writers set it in the wrong order, some steps write nothing, a
skipped step looks the same as a running one, and the screen guesses from that one field.

## What changes

- Each update, resize or quick update is one **operation** with an append-only **step log**:
  the steps are fixed per kind and only move forward. Each step is `active`, `done`, `skipped` or
  `failed`, with a reason and a duration.
- The progress screen renders the step log, not a guessed stage. A skipped hand-off says so and why.
- **Always hand off:** the 3-minute idle skip is removed; the outcome is recorded and shown.
- An out-of-memory warning on the progress screen when the pod ran out of memory in the last 24 h.
- Every step has a time budget. Past the budget the screen says "taking longer than usual". Past a
  hard cap the operation fails with a reason, and is never left stuck or silently cleared.
- An operation ends only when the agent reports ready, for every kind.
- The reconciler writes no status and no event for a pod while it has an open operation.
- `updatingSince`/`updateStage` stay as derived fields, so the pods list and old clients keep working.

## Impact

- control-plane `service.ts` (resize, update, quick update, reconcile, stale sweep), `handoff.ts`
  (returns an outcome), provider `resize()` (reports steps and waits for the agent), web
  `pod-updating.tsx` and the cockpit progress poll.
- DB: one additive nullable JSON column `pods.operation`. Both editions.
- Specs: `dashboard` (progress requirements), `session-handoff` (outcome is shown).
