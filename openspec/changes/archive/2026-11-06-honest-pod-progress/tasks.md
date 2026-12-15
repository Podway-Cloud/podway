## 1. Model
- [x] 1.1 `@podway/shared/pod-operation`: step lists per kind, budgets, pure forward-only `advance`, `finish`, `overdueStep`. Unit tests (a backward write is ignored).
- [x] 1.2 Additive nullable column `pods.operation` (jsonb) + migration; store mapping (drizzle + in-memory).
- [x] 1.3 Service: start/step/finish helpers, serialized per pod; update, resize and quick update write them; `updatingSince`/`updateStage`/`maintenanceKind` kept in sync for old surfaces.

## 2. Always hand off
- [x] 2.1 Remove the idle skip from `requestHandoff`; timeout 75 s; return `{outcome: written|skipped|timeout, reason}`. Test per outcome; prove the idle case now asks.
- [x] 2.2 The Hand off step records the outcome text.

## 3. Honest flow
- [x] 3.1 Resize reports its steps (`resize(id, resources, onStage)`) and waits for the agent. Test: done only after the agent is ready.
- [x] 3.2 `reconcile` writes no status/event while a pod is updating. Test: no "suspended (reconciled)" during a resize.
- [x] 3.3 Stuck sweep: a step past its hard cap ends the operation `interrupted` with the step and limit named.

## 4. Screen (variant A)
- [x] 4.1 PodUpdating renders the operation's steps (done, skipped + reason, active + "longer than usual", failed), per-step durations, and the out-of-memory warning (count from the last 24 h).
- [ ] 4.2 Real screenshots desktop + phone sent to the owner before it ships.
- [x] 4.3 e2e: a resize/update/quick update shows its own steps; a skipped hand-off shows its reason.
