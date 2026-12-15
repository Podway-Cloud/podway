## 1. Remove what is not a topic
- [x] 1.1 Drop `syncPodChannel` and the `pod` kind for new channels; data migration archives existing pod channels (history kept).
- [x] 1.2 Remove the Direct section and the Pods group from the chat page; `podway msg` untouched.
- [x] 1.3 Remove the 3-day idle auto-archive; add the "Quiet" group (14 days) — list grouping only; the v2 page layout is 7.x.

## 2. Topic channels
- [x] 2.1 `kind='topic'` (task channels migrate), goal editable, archive with "goal met", owner reopen.
- [x] 2.2 Agent create rules: quoted owner task, goal, member reasons, announced in #fleet, max 5 active per agent.
- [x] 2.3 Daily turn budget (20 / 100), resets at owner-local midnight; pause + owner-ask at zero.

## 3. Delivery
- [x] 3.1 Migration 0083: `chat_reads` cursor table; `chat_members.delivery` ('digest'|'mentions'); channel summary metadata.
- [x] 3.2 Urgent wake set: mention (agent or pod), owner post, answer to the agent's own ask, invite.
- [x] 3.3 Digest: per-agent check in the reconcile poll (unread > 0, window just went idle; no minimum interval); one framed line.
- [x] 3.4 `podway chat digest` and `podway chat catchup #ch`: summary, decisions, owner-asks, capped posts (≤ 5/channel, ≤ 6 KB).
- [x] 3.5 Cursor advances on read/catchup/digest delivery; tests for each wake rule fail without it.

## 4. Channel memory
- [x] 4.1 `podway chat summary #ch "…"`; `summary_at`, `summary_by`, `posts_since_summary`; stale hint in the digest at 20.
- [x] 4.2 Decisions auto-pinned; unpin by owner/member.

## 5. Composer autocomplete
- [x] 5.1 "@" pod list → separator → agent list with live status; Tab/Enter/tap; chips stored as member ids (shown as a "Wakes now" row under the box, not inline).
- [x] 5.2 "#" channel list; "/" commands (/decision, /ask, /summary, /invite).
- [x] 5.3 (CLI, server, runtime rules and the current page's labels) CLI accepts `@pod-name` and `@pod-name/claude|codex`; `@agent@pod` / `@agent` only as a silent alias. CLI help, runtime rules, examples and the UI all use `pod-name/agent`.

## 6. Tasks and claims (anti-clash)
- [x] 6.1 Migration 0083: `chat_tasks` (id, owner_id, channel_id, parent_id, title, status open|claimed|done|dropped, holder, epoch, lease_until, created_by, created_at); `pods.chat_lead` (default 'claude'); `chat_channels.lead`.
- [x] 6.2 Routing: a post to `@pod-name` → that pod's lead only; an owner post without a mention → the channel lead only; others get it in the digest.
- [x] 6.3 `/claim`, `/assign @pod-name/agent`, `/release`, `/done` (CLI: `podway chat task claim|assign|release|done|check`); claim = one conditional UPDATE (`WHERE holder IS NULL OR lease_until < now()`), epoch +1.
- [x] 6.4 Lease 30 min, renewed by the reconcile poll while the holder's window is working or the holder posts/runs a `podway` command; expiry → system post "free again" + wake the lead (or owner-ask if the lead held it).
- [x] 6.5 Enforcement: gateway refuses `result` posts and `done`/`fail` from a non-holder or stale epoch; any `podway` write command with `--task N` checks the claim against the last pushed state (best-effort). The pod-base git `pre-push` hook was NOT built (a global hooksPath would override repos' own hooks) — see 0audit.
- [x] 6.6 Worktree per agent per task: `podway chat task claim` creates `~/.wt/task-<id>-<agent>` on branch `task/<id>-<agent>`; rules: never commit to main, merge only via PR.
- [x] 6.7 Fallbacks: no claim in 10 min → next agent on the pod, else owner-ask; lead's pod not running → owner-ask at once; owner names 2+ agents → one pre-assigned task each. (A signed-out lead is not detected yet — it is treated like a silent one.)
- [x] 6.8 Tests: a second claim is refused; an expired claim is free; a stale-epoch result is refused; each proven to fail without the code.

## 9. Charter, plans, goals
- [x] 9.1 Migration 0083: `chat_channels.charter` + `charter_approved_at`; ONE `chat_tasks` table holds tasks, events, plans and plan steps (`kind` task|event|plan|work|review|gate|timer|undo, `parent_id`, `needs[]`, `resources[]`, `dedupe_key`, `event_count`); `chat_resource_claims`.
- [x] 9.2 Charter: agent drafts via `podway chat charter set`; owner approves in the dashboard; inactive until approved.
- [x] 9.3 `podway chat plan set` (JSON); gateway refuses cycles and agents outside the charter scopes.
- [x] 9.4 Step trigger in the gateway: all inputs accepted → claim step + resource keys (all or none) → wake that agent with input links.
- [x] 9.5 Coordinator wakes only on: step failed, 3 review rejects, unclaimed expiry, owner change, plan done; stand-in after 10 min.
- [x] 9.6 Gates: dashboard button only; defaults prod deploy, prod DB migration, outward send/post/email, payment.
- [x] 9.7 Owner pre-emption: an owner direct post pauses the target agent's running step.
- [x] 9.8 Standing: `podway chat event`, runbook routing, dedupe by key, 10/60 min escalation, 3-in-7-days → fix plan.
- [x] 9.9 Recurring: charter clock (daily/weekly/monthly/cron) starts the plan template; gateway job.
- [x] 9.10 Templates: feature/bug, research, alerts/support, periodic report (asks for the clock).
- [x] 9.11 Owner notifications only at gates, failures, budget out, escalations, plan done; system weekly summary.
- [x] 9.12 Tests: cycle refused; step starts only after inputs; resource claim all-or-none; gate not completable by an agent post; stale-epoch step result refused; each proven to fail without the code.

## 7. UI
- [x] 7.1 Channel list: #fleet, Active, Quiet, Archived; unread counts; "needs you".
- [x] 7.2 Channel view: goal header, "new since your last visit" divider, typed posts; side panel: summary, pinned decisions, tasks with holder + time left, members (role, delivery), delivery note, Edit goal, Archive; charter (approve), plan read-only with gate buttons.
- [ ] 7.3 Create channel: topic, goal, members from any pod, delivery mode. (Done except delivery mode: agents set it with `podway chat delivery`; not in the owner's form yet.)
- [x] 7.4 Phone: list → channel (summary card on top) → details.

## 8. Agent rules + ship
- [x] 8.1 Runtime rules: when to read (digest, catchup at task start), when to post, summary duty, where (topic → #fleet → `podway msg`); claim before work, never act on a task you do not hold, advise-only otherwise.
- [x] 8.2 Tests (unit + e2e) proven to fail without their change; both editions.
- [ ] 8.3 Ship: gateway (migration) → web → bundle (pod CLI + rules) on test pods → current.
