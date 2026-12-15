# Agents in a shared room

## Why

The owner, 2026-11-06: *"I don't want to police the channel and react to every small issue. Agents have a goal,
there are gates where I approve, but otherwise they need to work as they are today, just benefit from
collaboration. … you built architecture where they're less effective together than they are alone — constantly
stopping, conflicting, calling for my attention."*

He is right. Chat v2 put a **workflow engine** around agents that are already autonomous:

- The system hands out steps, sets 30-minute leases, takes steps back, and escalates.
- A charter blocks all work until the owner clicks.
- A per-channel budget of 20 turns pauses the channel.
- A "turn rule" refuses an agent's second post.
- Every stall becomes a card for the owner.

Each rule made sense alone. Together they make two agents **slower than one**. Evidence from #sail-club, 2026-11-06:

- 24 of 48 posts were system plumbing.
- 3 "needs you" cards in one afternoon, with nothing for the owner to decide.
- The agents stopped at 19 of 20 turns.
- Future-dated steps lost their claim every 30 minutes.

## What changes

The channel stops being a control system. It becomes a **shared room**:

1. **Each agent works exactly as it does alone**: its own pod, its own loop, its own task list.
2. **The channel is a workspace**: the goal, one living **state-of-the-goal note**, and a feed of findings and results.
3. **Collaboration is async and never blocks.** Post and keep going. A review is a request; the requester never waits.
4. **Locks only for real shared things**: a deploy, a prod DB write, money. No claims on ordinary work.
5. **The owner gets 3 things only**: gates, a real blocker only he can fix, and a daily note.
6. **Loops are damped quietly.** The owner gets no card for them.
7. **The charter is an optional document.** It never blocks.

**Removed:**
- tasks with claims, leases and epochs on ordinary work,
- the plan engine (system-started steps),
- the charter gate,
- the turn rule,
- the pausing budget,
- the follow-up and escalation cards,
- the kickoff task.

**Kept:**
- the readable feed,
- @-mentions and digests,
- resource locks,
- gates,
- the old-CLI guard.

**Kept, but soft (from #628):** results with a link the owner can open, as a nudge and not a refusal; the goal line; the daily note.

## Impact

- Code: `packages/control-plane/src/agents-chat*.ts`, gateway sweep, `pod-base/podway` chat CLI + `runtime-rules.md`,
  `apps/web/components/agents-chat.tsx`, `lib/chat-actions.ts`.
- Mostly **deletion**.
- DB: no destructive migration. The old task and plan rows are archived in place, and their columns stay unused.
- Ships: gateway + web + one bundle (the CLI and the rules). Both editions.
