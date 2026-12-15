# agent-harness-toggle Specification

## Purpose
External agent harnesses (apps that take control of a pod's CLIs over their own relay — T3 Code was the
only one) are not offered in the product. T3 Code's UI was removed on 2026-11-26 (no pod used it); its
control-plane, provider, pod-agent and DB pieces stay in the tree, dormant, so it can be re-added later
without a migration. The per-harness `PODWAY_AGENT_HARNESS` flag went with the UI.

## Requirements

### Requirement: No external agent harness is offered in the web UI

The web app SHALL NOT show any way to enable, connect, pair, or turn off an external agent harness (T3
Code) — not in launch, not in the cockpit, not in agent rows, not on the dashboard cards, and not in
marketing or docs pages. The server actions that only those surfaces called SHALL NOT exist. Durable
harness state left on a pod row (`t3_control`, `t3_since`, `t3_stage`, `t3_connected`) SHALL be ignored
by the UI: the cockpit and the dashboard card render the pod from its normal lifecycle and agent signals.

#### Scenario: Launch and the cockpit show no T3 Code

- **WHEN** an owner opens the create wizard or a ready pod's cockpit
- **THEN** no T3 Code control, chip, status, or "Managed by T3" row SHALL be shown

#### Scenario: Old T3 wizard links open nothing

- **WHEN** an owner opens a pod URL carrying `?wiz=t3connect`, `?wiz=renew-then-t3`, `?wiz=renew-token`
  or `?enableT3=1`
- **THEN** the normal cockpit SHALL render and no T3 or 1-year-token flow SHALL open

#### Scenario: A pod with stale T3 state renders normally

- **WHEN** a pod row still has `t3_stage='error'` or `t3_control=true`
- **THEN** the cockpit and the dashboard card SHALL render without a T3 takeover, chip, or error, using
  the pod's lifecycle and live agent signals only
