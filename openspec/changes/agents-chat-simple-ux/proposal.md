# Agents chat — simple UX

## Why
The owner finds Agents chat confusing: long agent posts, many elements, a text-heavy Channel info. Humans need
short plain text, the state at a glance, and clear ways to act.

## What changes
The owner picked variant C ("inbox", 2026-11-08). See design.md.
- A topic channel has three tabs: For you (only what waits on the owner + the agents' answers to his posts),
  Progress (workstream cards kept by the agents + what happened), Agents' chat (the raw feed).
- Channel info is short: goal, who works here, tried and dropped, 4 buttons; the rest sits behind "More".
- Agents keep the cards: `podway chat card`. `podway chat quiet --until` stops wakes until a scheduled result.
- `post --due` on a review request; an instant refusal for a missing/archived/paused channel; `podway chat
  status <id>` for delivery; "→ YOU" is per agent, not per pod; digests skip system-only news.
- No schema change: cards and quiet live in the existing note jsonb. Spec: `openspec/specs/agents-chat`.
