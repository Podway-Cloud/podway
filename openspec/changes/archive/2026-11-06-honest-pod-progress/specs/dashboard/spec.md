## ADDED Requirements

### Requirement: Pod progress is an ordered step log that never goes backwards

Each image update, resize and quick update SHALL be recorded as one operation with a fixed, ordered
list of steps for its kind. A step SHALL only move forward (pending, active, then done, skipped or
failed), and a write for an earlier step SHALL be ignored. The progress screen SHALL render that log:
each step's state, its duration, and, for a skipped or failed step, the reason in plain words.

#### Scenario: Resize shows each real step in order

- **WHEN** the owner resizes a running pod
- **THEN** the screen shows Hand off, Snapshot, Stop, Resize the machine, Boot and Wait for the agent
  in that order, and a step that is done never becomes active again

#### Scenario: The hand-off always runs and shows its outcome

- **WHEN** an update or resize starts on a running pod, even with an idle agent
- **THEN** the agent is asked to hand off, and the Hand off step shows "Handoff written",
  "Handoff skipped: <reason>" (no agent window, or its window is not accepting input), or
  "Handoff timed out after 75 s", and the operation continues

#### Scenario: Out-of-memory warning

- **WHEN** the pod ran out of memory at least once in the last 24 hours
- **THEN** the progress screen says how many times, with a hint that steps can be slow

#### Scenario: A quick update never looks like an image update

- **WHEN** a quick (bundle) update runs
- **THEN** the screen shows Download, Switch, Restart the agent and Wait for the agent, and does not
  show "Handing off" or "new pod image"

### Requirement: Pod operations end only when the agent is ready, within honest time budgets

An operation SHALL be finished only when the pod's agent reports ready. Each step SHALL have a usual
time and a hard cap. Past the usual time the screen SHALL say the step is taking longer than usual.
Past the hard cap the step SHALL fail with a reason, and the operation SHALL fail or roll back; it
SHALL NOT stay "updating" silently.

#### Scenario: A slow stop

- **WHEN** the Stop step runs longer than its usual time
- **THEN** the screen says it is taking longer than usual, and still counts the elapsed time

#### Scenario: An interrupted operation

- **WHEN** Podway restarts while an operation is open
- **THEN** the operation is marked interrupted with the pod's real state, and the owner sees that

### Requirement: The reconciler does not report on a pod during its own operation

While a pod has an open operation, the reconciler SHALL NOT change the pod's status or record
status events for it, because the stop and start are part of the operation.

#### Scenario: No false "suspended" during a resize

- **WHEN** a resize stops the pod's machine
- **THEN** no "suspended" or "back online" event is recorded for that stop
