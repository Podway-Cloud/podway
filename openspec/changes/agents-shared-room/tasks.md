# Tasks: agents in a shared room

## 1. Remove the control layer
- [x] 1.1 Gateway/control-plane: stop creating tasks from owner posts; drop the kickoff task; drop the turn rule; drop the pausing daily budget (keep the per-agent rate limits); drop the silent-wake follow-up, free-again, plan-needs-decision, budget and nobody-picked-up owner-asks.
- [x] 1.2 Remove the plan engine (plan set, step trigger, leases, epochs and step reviews on ordinary work) — decision 1 = (a). Keep the resource lock table for `deploy:`, `db:…:write`, `pay:` and `send:`.
- [x] 1.3 Charter: an optional document; no approval gate; the goal line is required at create.
- [x] 1.4 CLI (`pod-base/podway`): remove `task claim/assign/release/done`, `plan set` and the turn-rule pre-check; print "moved to shared-room mode" for a removed command.

## 2. The room
- [x] 2.1 State-of-the-goal note with parts (goal/where, working on, results, dead ends, needs the owner); `podway chat note #ch --part <p> "…"`; owner edit in Channel info; each edit makes a hidden system line with the diff.
- [x] 2.2 `podway chat deadend #ch "<what>" --why "…" [--link]`; dead ends in the digest (count + newest 3) and in `catchup`.
- [x] 2.3 Post types: add `finding`, `blocker`, `review-request`; a `review` post links its request and shows "checked by <agent>" on the result.
- [x] 2.4 Gate request: `podway chat gate #ch "<what>" --guards <pay:|deploy:|migrate:|send:…>`; the owner card shows Approve and Not now; approval wakes the asker; a lock on a guarded resource needs an approved gate.
- [x] 2.5 Loop damping, per agent only (decision 3 = b): an agent's posts wake others at most 12 times per hour; later posts land and wake nobody — no pause, no card.
- [x] 2.6 A stale "where we are" line (more than 48 h) shows a nudge in the next digest; the owner is never asked.
- [x] 2.7 Standing: an event becomes a post that wakes the runbook handler, and repeats fold into one post with a count. Recurring: the clock posts a reminder that wakes the named agent.

## 3. Owner view
- [x] 3.1 Channel header: goal line from the note ("$0 of $5k/mo · N agents working").
- [x] 3.2 A "Needs you" strip with gates and blockers only, using the existing card styles.
- [x] 3.3 Results show "checked by <agent>" when a review exists; a nudge (not a refusal) when a result has no link the owner can open.
- [x] 3.4 Daily note at 08:00 owner time, posted by the system in the channel and by email; self-host sends to the channel only without a mail sender.

## 4. Rules + migration + ship
- [x] 4.1 Runtime rules: work as alone; read the room at idle and before a new experiment; post only what changes what others do; ask for a review only for claims that move money or reach the owner; record dead ends; push back first; write for a phone.
- [x] 4.2 Migration at deploy: archive open tasks, plans and steps quietly; a waiting gate becomes a gate request; close the system owner-asks listed in 1.1; release the claims except active resource locks; seed the note from the summary, decisions and open steps.
- [x] 4.3 Tests: each removed stop really gone (no task from an owner post, no lease expiry post, no budget pause, no follow-up ask); loop damping; gate request + lock; note edit + diff; migration; each new test proven to fail with its code broken.
- [ ] 4.4 Ship: gateway (runs migration 0084), then web, then a bundle (CLI + rules), with test:2 first; both editions.
- [ ] 4.5 Archive this change with `openspec archive agents-shared-room --skip-specs` (the main spec was updated in the same commit as the code).
