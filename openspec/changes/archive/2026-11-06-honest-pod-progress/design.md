# Design: honest pod progress

## What happened on 2026-11-04 (crypto sail club, resize to XL)

| UTC | Real event | What the screen showed |
|---|---|---|
| 09:25:25 | `resize_started`; row stage = `stopping` (service.ts:1590-1594) | step 2 active, so "Handing off" shows ✓ |
| 09:25:25+ | stage = `handoff` (service.ts:1637), then `requestHandoff` waits up to 60 s (handoff.ts:29) | jumps back to step 1 "Handing off" |
| 09:25:32 | OOM kill of the dev server inside `podway-agent.service` (unrelated to the resize) | — |
| ~09:26:0x | hand-off ends: skipped or timed out. It is only LOGGED (handoff.ts:105/112/125/159); no row write | still "Handing off" |
| 09:26:0x–09:26:55 | snapshot, graceful stop (up to 60 s), limits patch, volume grow, start (provider.ts:606-629). `resize()` takes no stage callback, so nothing is written | still "Handing off" (1:25 at 09:26:50) |
| 09:26:53 | the reconciler saw the stopped VM and wrote `suspended` + 2 "reconciled" events (service.ts:5034-5037) | — |
| 09:26:55 | `resize()` returns right after `start` (provider.ts:627); row cleared; `resized` | the screen exits to the cockpit |
| 09:28:36 | the agent is actually ready (`running`, reconciled) | the cockpit has shown a booting pod for 1.5 min |

**Root cause (corrected 2026-11-04 with the pod's own logs):**
- The progress screen lied: the resize path writes `stopping` BEFORE `handoff` (backwards), writes no
  stage during stop/resize/boot, and ends before the agent is ready.
- No hand-off prompt reached Claude because `requestHandoff` SKIPPED it as `agent_idle`
  (`HANDOFF_IDLE_SKIP_MS` = 3 min, handoff.ts:32/103): Claude's last turn was at 09:16:31, so the
  text was never typed (the transcript has no user input between 09:16:31 and the stop).
- But the agent was NOT done: a background task ("Wait for all 12 kline files") was still running,
  and the stop KILLED it at 09:26:27. **Idle at the prompt is not "nothing in flight".**
- The 61 s from the click (09:25:25) to the resize note (09:26:26) is the VM thrashing: 4 GB RAM,
  swap 100 % full (kernel "Free swap = 236kB"), the 2.8 GB dev server OOM-killed at 09:25:32, so
  every `incus exec` was slow.
- pod-agent logs nothing for a hand-off by design (web → incus exec → tmux), and the skip was only a
  web log line: the owner had no way to see it.

## Every other way the flow can lie or stall (from the code)

1. **Image update also jumps backwards:** `markUpdateStarted` writes `starting` (service.ts:4306),
   then `handoff` (service.ts:4403). Step 4 shows first, then step 1.
2. **Quick update renders the wrong screen:** its stage `switching` (service.ts:4248) is not in the
   step list (pod-updating.tsx:17-29), so index 0, "Handing off", shows; the copy says "Updating to
   a new pod image" (pod-updating.tsx:116) although no image changes.
3. **Skipped or timed-out hand-off is silent:** `requestHandoff` returns `written[]`; skip and timeout
   are log lines only. The owner cannot tell "the agent saved its state" from "nobody asked it".
4. **Resize has no progress after the hand-off** (provider.ts:606, no `onStage`).
5. **Resize ends before the agent is ready** (provider.ts:627), unlike update (provider.ts:854 "waiting for agent").
6. **Reconciler writes during maintenance:** no `updatingSince` guard in `reconcile` (service.ts:4900-5040).
   It records `suspended` and "Back online after a restart" for our own stop; two concurrent
   reconciles emit it twice.
7. **Stage writes are fire-and-forget** (`void this.store.update`, service.ts:4438): writes can land
   out of order or be lost; nothing enforces forward-only.
8. **One shared field for 3 operation kinds:** no operation id, so a stale sweep, a second click, or
   the night run can overwrite another operation's stage (the bundle claim from #589 guards quick
   updates only).
9. **The operation runs in a fire-and-forget promise in the web process** (`void this.resizePod(...)`,
   service.ts:1596). A web deploy or crash mid-resize kills it; the row stays "updating" until the
   8-minute stale sweep clears it with no reason shown.
10. **Fixed budgets in copy, none in code:** "usually ~1-2 min" and "up to a minute" are text; nothing
    switches to "taking longer than usual", and an OOM-cycling pod (graceful stop slower) looks hung.
11. **Phone in background / second tab:** the 3 s poll stops while the tab sleeps; on return the screen
    shows the CURRENT stage only, never what was skipped or how long each step took.
12. **Night run vs click:** image updates rely on `updatingSince` only; there is no per-operation lock
    like the bundle claim, so the night run and a click can still race on image updates.

## The model (one source of truth)

1. An **operation** = `{id, podId, kind: update|resize|quick, startedAt, finishedAt?, outcome?: ok|failed|rolled_back|interrupted, reason?}`.
2. Each kind has a **fixed step list** (below). The open (and the last) operation lives on the pod row
   as one nullable JSON column `pods.operation` with its steps appended in order. One slot per pod is
   also the "one open operation per pod" rule.
3. A step can only move **forward**: `pending → active → done|skipped|failed`. A write for an earlier
   step is ignored (enforced in one `advance(op, step, state)` helper, awaited, not fire-and-forget).
4. The **screen renders the log**: ✓ done, – skipped (+ reason in plain words), spinner active, ✗ failed,
   duration per step. No guessing from one field.
5. **Budgets per step** (usual + hard cap). Past "usual": "taking longer than usual". Past the cap:
   the step fails with a reason and the operation fails or rolls back. Never a silent 8-minute clear.
6. **Done means the agent is ready** (`/healthz` ready) for every kind.
7. **One open operation per pod** (the #589 claim, extended to image updates and resizes).
8. **Reconciler is quiet** for a pod with an open operation: no status writes, no events.
9. **Interrupted runs are honest:** a step past its hard cap (a hung provider call, or the process that
   ran it restarted) ends the operation as `interrupted` with "<step> took longer than its N s limit",
   and the existing stuck-update sweep recovers the pod.
10. `updatingSince`/`updateStage`/`maintenanceKind` become derived from the open operation, so the
    pods list and old code paths keep working during the rollout.

### Step lists

| Kind | Steps (usual / hard cap) |
|---|---|
| update | Hand off (20 s / 75 s) → Stop (30 s / 90 s) → Recreate (20 s / 3 min) → Boot (40 s / 4 min) → Wait for the agent (20 s / 3 min) |
| resize | Hand off → Stop → Resize the machine (10 s / 2 min) → Boot → Wait for the agent |
| quick | Download and switch the code (15 s / 3 min) → Check the agent (10 s / 90 s; a failed check rolls back) |

**Always hand off (owner, 2026-11-04):** the idle skip is removed for every caller. An idle agent
answers fast, and an idle prompt can still have background work in flight. The step records and SHOWS
its outcome: "Handoff written" · "Handoff skipped: <plain reason>" (no agent window; the agent's
window is not accepting input, e.g. a dialog is open) · "Handoff timed out after 75 s".

**Out-of-memory warning (owner, 2026-11-04):** when the pod's memory was exhausted in the last 24 h,
the progress screen shows "This pod ran out of memory N times today" plus a hint ("Steps can be slow;
a bigger size or a lighter dev server helps").

## UX

Two variants (screenshots in the PR):

- **A · Honest step list (recommended).** Today's layout, but each row shows its real state, a duration,
  and a plain reason when skipped. A warning note when the pod is unhealthy (e.g. repeated OOM) and
  steps may be slow. Desktop + phone.
- **B · One line + details.** The current step in one line, with "Details" opening a timestamped log.
  Calmer, but hides what was skipped unless opened.

Both use the existing tokens (`text-success`, `text-warning`, `text-destructive`, `bg-card`,
`border-border`) and the existing PodUpdating full-page pattern.

## Alternatives considered

- **Patch the order and add stage writes to resize.** Fixes today's symptom (≈20 lines) but keeps the
  single mutable field, the silent skip and the reconciler race. Rejected as the end state, kept as
  phase 0 because it is cheap and immediate.
- **Derive progress from `pod_events`.** Events already exist, but they mix audit with progress, have no
  step order or budgets, and are written by the reconciler too. A dedicated step log is clearer.

## Rollout (owner, 2026-11-04: full model only, no phase 0)

One PR: the operation model + always-hand-off + the honest screen (variant A, screenshots before it
ships) + the reconciler guard + step caps in the stuck sweep. Deferred, with reason: running the
operation in the gateway instead of the web request (the step caps already end an orphaned run
honestly; moving the runner is a separate, riskier change).

## Risks

- Two progress sources during the rollout. Mitigation: derived `updateStage` from the log from phase 1.
- More DB writes per operation (≈15 rows). Negligible.
