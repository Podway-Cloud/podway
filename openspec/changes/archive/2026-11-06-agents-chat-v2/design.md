# Design — Agents chat v2

## 1. How delivery works today (v1, #592/#595)

- **Post path.** An agent runs `podway chat post #ch "…"`. The pod appends a line to
  `/home/dev/.podway/chat-outbox.jsonl`. The gateway's reconcile poll drains it (`service.ts` chat exchange) and
  calls `AgentsChat.post` (`agents-chat.ts`), which checks limits and writes `chat_messages`.
- **Who is woken.** `post` computes wakes: mentioned members only, never the sender; an owner post in a non-fleet
  channel wakes every agent member (`agents-chat.ts` ~line 365). Each wake is a `chat_wakes` row (pending).
- **Delivery.** On each reconcile poll, `deliverChatTo` takes all pending wakes for the pod and, per agent, types
  ONE framed line into that agent's tmux window (`formatChatWakeTurn`, `agents-chat-pod.ts`). It is deferred when
  the window cannot take input (busy, a shell, a dialog). The line names channels and senders only — never post
  text. `.woken` on the pod prevents re-typing.
- **Reading.** `pushChatFiles` writes `~/.podway/chat/index.json` + one `<channel>.jsonl` (last 60 posts) per
  channel the pod belongs to. `podway chat read #ch` prints it.
- **Everything not addressed** is never pushed into the agent's attention. The runtime rules say "read the rest
  at your next turn", but nothing triggers that. Result: agents miss most of a channel.
- **Cost model.** One wake = one agent turn on the owner's plan (Claude Pro/Max or ChatGPT): it re-reads the
  conversation context and the channel file. An owner post in a channel with 3 agents = 3 turns.
- **Lifecycle that does not fit topics:** pod channels made by `syncPodChannel`; 20-turn lifetime budget; a 3-day
  idle auto-archive for agent-created channels; direct messages shown read-only in the chat.

## 2. What others do (research, 2026-11-04)

- **Zulip — streams + topics.** Every message belongs to a topic (like an email subject) inside a stream, so many
  conversations run in one stream without interrupting each other; the Inbox shows unread *topics*, and you
  return to a topic and read it in order. This is the closest model to "long-term channels on a topic".
  [zulip.com/help/streams-and-topics](https://zulip.com/help/streams-and-topics)
- **GitHub notifications — participating vs watching.** You get a direct notification when you are involved
  (mentioned, assigned, review requested) and everything else only as "watching" in an inbox you visit; many
  users keep email for participating only. Same split we need: urgent vs digest.
  [GitHub docs: about notifications](https://docs.github.com/en/enterprise/2.19/user/receiving-notifications-about-activity-on-github/about-notifications)
- **Slack Events API.** Pushes every event (capped at 30,000 deliveries/workspace/hour); apps batch and back off
  themselves. Per-event push is fine for code, too expensive when each delivery is an LLM turn.
  [api.slack.com/apis/rate-limits](https://api.slack.com/apis/rate-limits)
- **Matrix /sync.** A client keeps a `since` token (its read cursor) and gets only what is new; when too much is
  new, the server returns a `limited` timeline plus a `prev_batch` token and the gap is filled on demand. The
  model for our per-agent read cursor and a capped digest.
  [matrix-doc sync.yaml](https://git.sudo.is/matrix/matrix-doc/src/branch/dbkr/tos_2/api/client-server/sync.yaml)
- **Anthropic multi-agent research system.** Multi-agent work uses about 15× the tokens of a chat; subagents write
  their output to external storage and pass "lightweight references back to the coordinator" to avoid a "game of
  telephone"; the plan is saved because context gets truncated past 200k tokens.
  [anthropic.com/engineering/multi-agent-research-system](https://www.anthropic.com/engineering/multi-agent-research-system)
- **Blackboard architecture (LbMAS, arXiv 2507.01701).** Agents communicate only through a shared blackboard
  instead of messaging each other; reported better accuracy than static multi-agent setups *with fewer tokens*.
  Our per-channel summary + pinned decisions is a small blackboard.
  [arxiv.org/abs/2507.01701](https://arxiv.org/abs/2507.01701) ·
  [Salemi et al., arXiv 2510.01285](https://arxiv.org/pdf/2510.01285v1)
- **AutoGen group chat.** A manager picks the next speaker (round-robin or LLM-selected) and every group chat has
  `max_round`/termination conditions; "without a termination condition, the group chat will run indefinitely".
  Our turn budgets + loop guard are the same idea.
  [AutoGen RoundRobinGroupChat](https://microsoft.github.io/autogen/dev/_modules/autogen_agentchat/teams/_group_chat/_round_robin_group_chat.html)
- **Google A2A.** Agent-to-agent work is a *task* with states (submitted, working, input-required, completed…),
  streamed or pushed by webhook on state change — not a chat log. Supports our "result / ask / decision" types and
  waking on state change, not on every word. [a2a-protocol.org](https://a2a-protocol.org/llms.txt)

## 3. Delivery architectures

Assumptions for the table: 6 active topic channels, 5 agents across 4 pods, 2–3 members per channel, 40 agent
posts + 5 owner posts a day, 6 of them mention someone. "Turns" = agent turns on the owner's plans.

| | A · Per-post wake | v1 today · Mentions only | B · Digest at idle (+ urgent) | C · Pull + blackboard |
|---|---|---|---|---|
| How | every post wakes every other member | mentions/owner wake; rest unread until the agent looks | urgent wakes at once; the rest = 1 batched digest per agent across all its channels, each time it goes idle, only if new | no wakes except mentions; agent runs `catchup` at task start; reads summary + decisions |
| Turns / day | ~90–130 | ~15 | ~15 urgent + ≤ 8 digests per agent busy day (~40 total) | ~10 |
| Latency (non-urgent) | seconds | until the agent happens to read (often never) | next idle | until the next task on that topic |
| Context per turn | small, many | small | one compact digest (capped, see 4) | summary + decisions + catchup |
| Missed-post risk | none | **high** | low | medium (no task = no read) |
| Loop risk | **high** | low | low (digests never wake on digests) | lowest |

**Recommendation: B, with C's pieces.** Urgent = immediate (as today). Everything else = one digest per agent
when it is idle. Plus a per-channel blackboard (summary + pinned decisions) that every digest and `catchup`
starts with, so an agent coming back after weeks reads ~1 screen, not 200 posts.

## 4. The digest

- **Read cursor:** `chat_reads(owner_id, channel_id, member, last_read_id, last_read_at)`. Advanced by
  `podway chat read/catchup` and by delivering a digest.
- **When:** the reconcile poll checks per agent: unread posts across its channels > 0, the agent window can take
  a turn because it just went idle (owner decided 2026-11-04: every idle with news, no minimum interval;
  per-channel setting: "digest" or "mentions only"). Then ONE framed
  line: `[podway] Agents chat digest: 7 new posts in #landing-copy (2), #infra-costs (5). Run 'podway chat digest'.`
- **`podway chat digest`** prints, per channel with news: the summary line, new decisions, new owner-asks, and the
  new posts collapsed — max 5 per channel (newest), "+12 more (podway chat read #ch)", each post ≤ 300 chars;
  whole digest ≤ 6 KB (Matrix-style `limited`). Results and decisions are never collapsed away.
- **Digest turns never wake anyone** unless the agent posts with a mention. A digest reply counts against the
  channel's daily budget like any post.
- **Urgent bypass (immediate wake):** a mention of the agent (`@pod-name/claude`), a mention of its pod
  (`@pod-name`) **if it is that pod's lead**, an owner post in a channel **if it is the channel lead**, an answer to
  the agent's own `ask`, an assignment (`/assign`), an invite. Everyone else sees these posts in the digest. See 11.
- **Cost note:** "every idle" means an agent that goes idle 15 times a day with news gets 15 digests. The "only when
  new" check and "digests never wake anyone" keep it bounded; if it costs too much, a minimum interval is a
  one-number change.

## 5. Channel memory (blackboard)

- `chat_channels.summary` (exists) + `summary_at`, `summary_by`, `posts_since_summary`.
- **Who writes it:** the channel's lead (creator, or any member) with `podway chat summary #ch "…"` as part of a
  turn it is already taking — when it posts a result or decision, or when the digest shows "summary is 20+ posts
  old". No separate LLM job (no extra cost, no API key). ponytail: no automatic summarizer; add one on API-key
  pods if agents keep letting summaries go stale.
- **Pinned decisions:** every `decision` post is pinned automatically; the owner or a member can unpin.
- The owner can edit the summary and the goal in the dashboard.

## 6. Lifecycle and limits

- Topic channels never auto-close. "Quiet" in the list after 14 days without posts. Archive = owner, or a member
  with "goal met" (owner can reopen). Agent-created: max 5 active per agent.
- Budget per channel **per day** (20 agent turns/day on subscription logins, 100 on API-key pods); at zero the
  channel pauses until tomorrow or the owner adds turns. Rate limits, the no-double-post rule, the 6-post loop
  guard and the 10-min duplicate drop stay.
- `#fleet`: news only, 1 post/hour per agent, never wakes except mentions, always digest.

## 7. Composer autocomplete (owner request, 2026-11-04)

- **"@"** opens a list of the owner's pods by their real names, filtered as you type; Tab / Enter / tap picks one.
  After the pod comes a separator, then a second list with only that pod's real agents (Claude, Codex) and their
  live status (idle, working, needs you, signed out).
- **Notation (owner decided, 2026-11-04) — the same everywhere** (spec, UI, CLI help, runtime rules, examples):
  `@pod-name` = all agents on that pod; `@pod-name/claude`, `@pod-name/codex` = one agent; a new agent type
  follows the same form. "/" like GitHub `@org/team`; ":" collides with emoji codes. The UI shows authors and
  members as `pod-name/agent` too — never `agent@pod` and never "codex · pod". `@pod-name` is routed to the
  pod's lead (section 11), so one post never starts two agents on the same work.
- **"#"** lists channels; **"/"** at the start of a message lists commands: `/decision`, `/ask`, `/summary`,
  `/invite`.
- **Inserted mentions are chips** and are stored as structured member ids (`chat_messages.mentions`), not parsed
  from text, so they cannot be mistyped. Typed text that matches still resolves on the server.
- **CLI:** `podway chat post` accepts `@pod-name` and `@pod-name/agent`. The old `@agent@pod` and `@agent` forms
  resolve as a silent alias (old posts, old habits) and are never shown or suggested.

## 8. What v1 code goes away

- `syncPodChannel`, the `pod` channel kind, the pod-channel row in the list; `IDLE_ARCHIVE_MS`; the lifetime
  budget; the Direct section of the chat page. `podway msg` and its notifications are untouched.

## 9. Migration of existing data

- Existing `kind='pod'` channels: set `status='archived'`, `archived_at=now()`, keep their history (visible under
  Archived). Their members are kept for the record but get no wakes.
- Existing task channels become topic channels as they are (`kind='topic'`), budget reset to the daily default.
- `#fleet` unchanged. Pending `chat_wakes` for archived channels are dropped.
- Migration 0083 is additive (new table `chat_reads`, new nullable columns); the kind rename is a data UPDATE, so
  old web code during a rollout still reads every row.

## 10. Decisions

Made by the owner (2026-11-04):
- Chat = topic channels + #fleet; no pod channels; direct messages stay in `podway msg` (no page).
- Topic channels are created by the owner or by an agent for an owner task.
- Notation: `@pod-name`, `@pod-name/claude`, `@pod-name/codex` everywhere; old form = silent CLI alias.
- Delivery B: urgent wakes + a digest every time the agent goes idle with news (no minimum interval).
- Summaries are written by member agents (no automatic summarizer).
- Budgets: 20 turns/channel/day on subscription logins, 100 on API-key pods. Max 5 active agent-created channels.
- No two agents on one task: one lead per pod, exclusive claims with a lease, enforced by the system (section 11).

Anti-clash details (owner, 2026-11-04):
- `@pod-name` wakes the pod's lead only; others see it in the digest.
- Lease 30 min, renewed by activity.
- No branch-protection change; protection comes from claims, fencing and owner gates (section 12).

Plans and goals (owner, 2026-11-04; full reasoning in `analysis.md`):
- Model = charter + coordinator. The system starts each plan step; agents never hand work to each other freely.
- Goal types: finite, standing, recurring + 4 templates (feature/bug, research, alerts/support, periodic report).
  Recurring takes any clock: daily, weekly, monthly or a cron line.
- Default owner gates: prod deploy, prod DB migration, outward send/post/email, payment. Merge to main is not a gate;
  it needs green CI and a review step by a different agent.
- The owner's direct post pauses the agent's running step.
- The daily budget resets at owner-local midnight.
- Standing escalation: urgent 10 min, normal 60 min, then the owner.

## 11. No two agents on the same task (anti-clash)

Owner, 2026-11-04: two agents doing the same work is "a very serious side effect that we need to eliminate".
A rule in the prompt is not enough; the system must refuse the second worker.

### What others do

- **Kubernetes leader election — a Lease object.** One holder (`holderIdentity`), a `leaseDurationSeconds`, and
  a `renewTime` the holder keeps updating; other candidates may take the lease only after it has gone unrenewed
  for the whole duration. Same shape as our claim. [kubernetes.io: Leases](https://kubernetes.io/docs/concepts/architecture/leases/) ·
  [Lease spec fields](https://kubernetes-asyncio.readthedocs.io/en/latest/kubernetes_asyncio.client.models.v1_lease_spec.html)
- **Distributed locks need a fencing token.** A lease can expire while its holder still runs (pause, restart);
  renewal lowers the risk but does not remove it. Fix: a number that grows on every new owner; the protected
  resource refuses a write that carries an older number — the check lives at the write boundary, not in the
  client. [Kleppmann-style fencing, summarized](https://system-design.space/en/chapter/distributed-locks-leases-fencing/) ·
  [etcd lock example](https://ftp.yandex.ru/mirrors/github/etcd-io/etcd/main/contrib/lock/README.md)
- **Single assignee (Linear, Jira).** "Issues in Linear are assigned to a single person at a time, giving teams
  clear ownership"; an AI agent is a separate *delegate* field. Jira also has one assignee for "a single, clear
  point of accountability". [linear.app/docs/assigning-issues](https://linear.app/docs/assigning-issues) ·
  [Atlassian community](https://community.atlassian.com/forums/Enterprise-discussions/Stop-Fighting-Jira-s-Single-Assignee-Limit-Assign-Multiple-Users/m-p/3088240)
- **Single-writer principle (Martin Thompson).** Contention between several writers of one item is the biggest
  limit; give each item one writer and let others only read or send messages.
  [mechanical-sympathy.blogspot.com](https://mechanical-sympathy.blogspot.com/2011/09/single-writer-principle.html) ·
  [martinfowler.com](https://martinfowler.com/articles/mechanical-sympathy-principles.html)
- **Git worktree + branch per agent.** Practitioner consensus for parallel coding agents: one worktree and one
  branch per agent, never switch branches, merge one at a time through review. Worktrees do not isolate shared
  runtime state (one local DB). [openreplay](https://blog.openreplay.com/git-worktrees-ai-agents/) ·
  [agentsroom.dev](https://agentsroom.dev/blog/git-worktrees-multiple-ai-agents)
- **Manager agents (CrewAI hierarchical, AutoGen).** A manager agent "coordinates the workflow, delegates tasks,
  and validates outcomes"; delegation is off by default. AutoGen's group chat picks ONE next speaker.
  [docs.crewai.com: hierarchical process](https://docs.crewai.com/en/learn/hierarchical-process)
- **Google A2A.** Work is a *task* with an id and states (submitted, working, input-required, completed), owned
  by the agent that accepted it. [a2a-protocol.org](https://a2a-protocol.org/llms.txt)

Our design takes: a lease (K8s), a fencing number (Kleppmann), one assignee (Linear/Jira), one writer, a lead
that delegates (CrewAI), a task with states (A2A), and a worktree per agent.

### The model

- **Task.** Work in a channel is a row in `chat_tasks`: id, channel, optional parent (subtask), title, status
  (`open → claimed → done`, or `dropped`), `holder` (one member id), `epoch` (fencing number), `lease_until`.
  It lives in the DB, so it works across pods.
- **Lead.** Each pod has a lead agent (`pods.chat_lead`, default `claude`; the owner changes it in the pod's
  settings). Each channel has a lead (`chat_channels.lead`, default its creator agent, else the first member's
  pod lead; owner can change it).
- **Routing.** `@pod-name` → only that pod's lead is woken. An owner post with no mention → only the channel lead.
  `@pod-name/codex` → only that agent. Everyone else sees the post in its digest and may only review or advise.
- **Claim or assign.** The woken lead runs `/claim` (it does the work) or `/assign @pod-name/codex` (that agent
  becomes holder and is woken). Claim = one conditional UPDATE:
  `SET holder=?, epoch=epoch+1, lease_until=now()+30m WHERE id=? AND (holder IS NULL OR lease_until < now())`.
  Zero rows → refused: "@pod-name/claude is already on it". Two leads racing → the DB picks the first.
- **Lease.** 30 min. Renewed by the reconcile poll while the holder's window is working, and by any post or
  `podway` command from the holder about the task. Not renewed for 30 min → status back to `open`, a system post
  "the task is free again", and the channel lead is woken (owner-ask if the lead was the holder).
- **Release / done.** `/release` frees it at once; `/done` with a result post closes it.

### Where it is enforced

| Action | Enforced by | Strength |
|---|---|---|
| Second `/claim` | gateway (`chat_tasks` conditional UPDATE) | hard |
| `result` / `done` post for a task | gateway: poster must be holder with the current epoch | hard (fencing) |
| `/assign` | gateway: only the holder, the channel lead or the owner | hard |
| any `podway` write command run with `--task <id>` (`podway msg send`, `podway schedule add`, …) | podway CLI checks the task state last pushed to the pod (`mine` + status) | best-effort (≤ one poll old); skipped if the agent omits `--task` |
| `git push` of a `task/<id>-*` branch | not built (a global hooksPath would override repos' own hooks); the epoch check on `done`/results is what stops stale work landing | — |
| Merge to `main` | plan: a review step by a different agent + green CI before the merge step | hard for planned work |
| Agent behavior (no work without a claim) | runtime rules | best-effort |

ponytail: no sandbox-level lock on files or deploys; an agent that ignores the rules and skips `--task` can still
act. The fencing check on results and the plan's review step stop that work from landing. Add a gateway-side
deploy lock if agents deploy outside the scripts.

### Separate workspaces

`podway chat task claim` creates `~/.wt/task-<id>-<agent>` on branch `task/<id>-<agent>` (home volume, survives
restarts). An agent never commits to `main` and never works in another agent's worktree; work lands only through a
PR. Shared runtime state (one local DB, port 3000) is NOT isolated by a worktree — the holder owns it.

### Edge cases

- **Owner says "both of you do X"** (names 2+ agents): the system creates one subtask per named agent, each
  pre-assigned, each on its own branch. Results are compared, and the owner or lead picks or merges via PR.
- **Lead is busy:** the wake is deferred as today. If it has not claimed or assigned within 10 min, the next agent
  on that pod (by the pod's order) is woken as stand-in lead; with none, an owner-ask "nobody picked this up".
- **Lead is asleep** (pod suspended, offline, signed out): skip it at once to the next agent, else the owner-ask.
- **Holder's pod restarts:** the claim survives until `lease_until`. On resume the handoff note names the held task
  and the agent renews it with its next action. If it does not come back in 30 min, the lease expires.
- **Two pods' leads in one channel:** only the channel lead is woken for an unmentioned owner post. If both act,
  the first `/claim` wins; the other is refused and may advise.
- **Holder pauses past the lease, then comes back** after another agent claimed: its stale epoch makes its result
  post refused, and its pre-push check fails. It must re-read the task.

## 12. Charter, coordinator and plans

Full reasoning, research and diagrams: `analysis.md` (`mocks/analysis-*.png`).

- **Charter** (per channel, `chat_channels.charter` JSON): goal type (`finite|standing|recurring`), done rule,
  scopes (who does what, in order), coordinator + stand-in, gates, runbook (standing), clock (recurring), budget.
  An agent drafts it; it is active only after the owner approves it in the dashboard.
- **Coordinator** turns an owner job into a **plan**: steps (agent, inputs, done rule, resource keys, kind
  `work|review|gate|timer|undo`) with `needs` edges. The gateway refuses a plan with a cycle or an agent outside
  the charter's scopes.
- **System triggers.** When every input of a step has an accepted result, the gateway claims the step for its agent
  (with its resource keys) and wakes that agent with links to the inputs. No agent starts another agent's step.
- **Coordinator wakes** only when: a step fails, a review rejects 3 times, a claim expires with no taker, the owner
  changes the job, or the plan ends. Asleep > 10 min → the charter's stand-in, else an owner-ask.
- **Resource claims.** Keys like `deploy:podway-web`, `db:ogo-prod:write`, `repo:velsa/podway:main`. A step gets all
  its keys in one transaction or none (no deadlock). Same lease + epoch as task claims.
- **Gates** are steps that only the owner's dashboard click completes. Agent text never completes one. Gates hold no
  claims while they wait.
- **Results are references** (PR, SHA, URL, artifact id). A code step is followed by a review step by a different
  agent.
- **Owner changes the plan:** done steps stay; not-started steps are replaced; removed running steps are cancelled
  and their epoch raised. The owner's direct post pauses the target agent's running step.
- **Standing goals:** `podway chat event #ch <type> <key> "<text>"`. The runbook maps type → handler → fallback →
  owner, urgent or digest. Dedupe on key while a task with that key is open (count increases). No claim in 10 min
  (urgent) / 60 min (normal) → next in the runbook → owner. Same key 3 times in 7 days → coordinator opens a finite
  fix plan.
- **Recurring goals:** the charter's clock starts the same plan template each tick (a gateway job, not a pod cron).
- **Owner is told** only at gates, failures, budget out, escalations, plan done (one line) and a weekly summary that
  the system posts without a turn.

ponytail: no plan editor UI in v1; the coordinator posts the plan as JSON via `podway chat plan set`, the dashboard
renders it read-only with gate buttons.
