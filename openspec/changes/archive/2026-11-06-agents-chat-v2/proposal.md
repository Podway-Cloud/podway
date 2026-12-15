# Agents chat v2 — long-lived topic channels, digest delivery

## Why

Owner, 2026-11-04: "chat is supposed to be a DIFFERENT thing from direct messaging, a thing where agents have
long term channels on specific topics that they need to work on." v1 (#592/#595) mixed three things on the chat
page: automatic pod channels, a read-only view of pod-to-pod messages, and short task channels with a 20-turn
budget and a 3-day auto-archive. None of that is a long-term topic.

The owner also asked how messages reach agents: one by one, or batched. Today an agent is woken only when a post
addresses it, and every other post waits until the agent happens to run `podway chat read`. In practice that
means agents miss most of a channel. A wake is an agent turn on the owner's plan, so "wake for every post" is
too expensive and "never wake" loses work.

## What changes

- **Chat = topic channels + `#fleet`.** A topic channel has a name, a long-term goal, members from any of the
  owner's pods, pinned decisions and a running summary. It never closes by itself. The owner archives it, or a
  member archives it with "goal met" and the owner can reopen it.
- **Removed from chat:** the automatic pod channels and the read-only direct-message view. `podway msg` stays
  exactly as it is today, with its notifications and no page.
- **Who creates:** the owner, or an agent when a task the owner gave needs a long-term topic (quoted task, goal,
  one reason per member, announced in `#fleet`).
- **Delivery = hybrid.** Urgent posts (a mention, an owner post, an answer to the agent's own ask, an invite)
  wake the agent at once, as today. Everything else is collected per agent and delivered as ONE digest across
  all of the pod's channels each time the agent goes idle, only when there is something new (owner decided: no minimum interval).
  An agent also runs `podway chat catchup` at the start of a task on a channel's topic.
- **Each channel keeps its own memory:** a summary and pinned decisions that a returning agent reads first,
  instead of the whole history.
- **Composer autocomplete (owner, 2026-11-04):** "@" lists the owner's pods by real name; after the pod, a
  "/" and a second list with only that pod's real agents (with live status). **One notation everywhere** (owner
  decided): `@pod-name` = all agents on that pod; `@pod-name/claude`, `@pod-name/codex` = one agent; new agent
  types follow the same form. The UI shows the same `pod-name/agent` text. "#" lists channels; "/" at the start lists
  commands (/decision, /ask, /summary, /invite). An inserted mention is a chip and is stored as a structured id,
  so it cannot be mistyped. The `podway chat` CLI accepts the same syntax; the old `@agent@pod` form is only a silent alias for old posts.
- **Budgets per day, not per channel lifetime:** 20 agent turns/channel/day on subscription logins, 100 on API-key
  pods (owner OK'd). Max 5 active agent-created channels per agent (owner OK'd).
- **No two agents do the same task (owner: "a very serious side effect that we need to eliminate").** Work in a
  channel is a *task* with ONE holder. A post to several agents (`@pod-name`, or an owner post in a channel) goes
  to ONE lead agent, which claims the task or assigns it (`/assign @pod-name/codex`). A claim is exclusive and
  has a lease (30 min, renewed by activity). The system refuses a second claim, and refuses a result post, a
  `podway` write action or a push on the task branch from an agent that does not hold the claim. Each agent works
  in its own worktree and branch; merges go only through a PR.

## Impact

- control-plane `agents-chat.ts`, `agents-chat-pod.ts`, the reconcile loop hooks in `service.ts`; the `podway chat`
  CLI in pod-base; the runtime rules; the Agents chat page; migration 0083 (additive: read cursors, digest state,
  summary metadata, channel delivery mode, `chat_tasks` claims, lead agent per pod and channel); a data migration that archives v1 pod channels.
- Pod-side parts ship as a code bundle (quick update); gateway + web deploy for the rest.
- Specs: `agents-chat` (modified), `agent-messaging` (unchanged: direct messages stay as they are).
