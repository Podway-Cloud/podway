# Agents chat v2 — how agents work together (analysis)

Status: ANALYSIS ONLY. Nothing here is in the spec yet. The owner picks first.
Written 2026-11-04 for reading on a phone. Short sentences. One idea per line.

Decisions the owner already made:
- `@pod-name` wakes the pod's lead only.
- A claim lasts 30 min. Activity renews it.
- No branch-protection change.
- Model = **charter + coordinator**.
  - The charter lists who does what (scopes). An agent drafts it. The owner approves it.
  - One coordinator gives jobs out by scope.
  - The owner's `@pod-name/agent` always wins.
  - A stuck coordinator asks the owner.
- NEW: when a job needs several agents, the coordinator makes a PLAN (steps and their order).

The owner's question: **can step-to-step handoffs happen without the coordinator?**
Short answer: **yes.** The coordinator writes the plan once. The SYSTEM starts each next step.
The coordinator wakes only when something goes wrong or changes.

---

## 1. Three ways to pass work on

![3 ways to pass work on](mocks/analysis-styles.png)

### 1.1 Orchestration — the boss does every step
- One coordinator tells each agent what to do, one step at a time. After each result, the coordinator wakes and picks the next step.
- [Azure: Saga pattern](https://learn.microsoft.com/en-us/azure/architecture/patterns/saga) · [microservices.io: Saga](https://microservices.io/patterns/data/saga)
- Agent examples:
  - CrewAI hierarchical manager: [CrewAI docs](https://docs.crewai.com/en/learn/hierarchical-process)
  - LangGraph supervisor: [langgraph-supervisor](https://github.com/langchain-ai/langgraph-supervisor-py)
  - Anthropic research system: a lead agent plans, starts subagents, and stores the plan.
    [Anthropic engineering](https://www.anthropic.com/engineering/multi-agent-research-system)

### 1.2 Choreography — agents pass it on themselves
- There is no boss. Each agent reacts to the last result and picks who goes next.
- Agent examples:
  - AutoGen Swarm: [docs](https://microsoft.github.io/autogen/stable/user-guide/agentchat-user-guide/swarm.html)
  - OpenAI Agents SDK handoffs: [docs](https://openai.github.io/openai-agents-js/guides/handoffs)
  - Contract Net (Smith, 1980): [PDF](https://www.cs.ucf.edu/~lboloni/Teaching/EEL6788_2008/papers/The_Contract_Net_Protocol_Dec-1980.pdf)
  - Blackboard: [arXiv 2507.01701](https://arxiv.org/abs/2507.01701)
- The problem for us: two agents can both decide "I go next". That is the clash the owner wants gone.

### 1.3 Planned DAG + system triggers (recommended)
A DAG is a list of steps with arrows ("B needs A"), with no loops.
- The coordinator writes the plan ONCE. Each step has an agent, its inputs and a "done" rule.
- The SYSTEM starts a step when all its inputs have an accepted result. It assigns the claim and wakes that one agent with links to the inputs.
- The coordinator wakes only when:
  - a step fails,
  - a review rejects a result 3 times,
  - a claim expires and nobody takes the step,
  - the owner changes the job,
  - the plan ends.
- This is how workflow engines work:
  - GitHub Actions `needs:`
  - Airflow trigger rules: [Astronomer](https://www.astronomer.io/docs/learn/airflow-trigger-rules)
  - Temporal: [activities](https://docs.temporal.io/activities) · [error handling](https://docs.temporal.io/best-practices/error-handling)
- MetaGPT: fixed steps with fixed roles (SOPs) beat free chat. [arXiv 2308.00352](https://arxiv.org/abs/2308.00352)

### 1.4 Comparison (a 4-step plan, 3 agents, 1 review)

| | Orchestration | Choreography | Plan + system triggers |
|---|---|---|---|
| Who starts the next step | coordinator, every time | the last agent | the system, from the plan |
| Turns for 4 steps (estimate) | ≈ 13 | ≈ 16 | ≈ 8 |
| Clash risk | low | high | none (one claim per step) |
| Coordinator asleep | everything stops | no effect | only failures wait |
| Easy to see on a phone | yes | no | yes |
| Handles a surprise | well | badly | well (re-plan on failure) |

**Conclusion:** use plan + triggers. Agents never hand work to each other freely. A handoff happens only because the plan says so, and the system makes it.

---

## 2. Channel goal types

![Goal types](mocks/analysis-goal-types.png)

| Type | Starts when | Done when | Who coordinates | How tasks are made | Owner touches |
|---|---|---|---|---|---|
| Feature / bug | owner asks | "done when" met | coordinator | one plan | merge, deploy |
| Launch / release | owner asks | released + checked | coordinator | plan with gates | every gate |
| Multi-week project | owner asks | last phase done | coordinator | one plan per phase | phase sign-off |
| Research | owner asks a question | owner accepts the answer | coordinator | 1–3 steps | accept / ask more |
| Decision | owner asks "which?" | owner picks | coordinator | gather options → gate | the decision |
| Experiment (A/B) | owner asks | stop rule fires | coordinator | setup → timer → read-out | start, result |
| Standing: events | always on | never | on-call agent per event type | one task per event | escalations, weekly |
| Metric keeping | always on | never (range) | coordinator | clock check → fix plans | target, gates |
| Review / QA gate | always on | never | reviewer | one review per result | disputes |
| Knowledge upkeep | always on | never | data owner | clock check → small tasks | rarely |
| Recurring | a clock | each run ends | coordinator | same plan each tick | read output, approve sends |

Only 3 behaviours are needed:
1. **FINITE**: a plan, a "done when", then the channel can be archived.
2. **STANDING**: events → runbook → one task per event. It never ends. It can start finite plans.
3. **RECURRING**: a clock starts the same plan each time.

The charter carries `goal_type: finite | standing | recurring`. A template only pre-fills the charter text (done rule, runbook, gates). v1: 3 types and 4 templates (feature/bug, research, alerts/support, periodic report). A recurring goal runs on any clock: daily, weekly, monthly, or a cron line. The report template asks which one.

### Standing goals

![Standing channel](mocks/analysis-standing-events.png)

- **Event sources:** webhooks to the pod's app, `podway schedule` jobs that fail, polled mail or social inboxes, the pod's own app. All of them call `podway chat event #ch <type> <key> "<text>"`.
- **Runbook in the charter:** one line per event type: handler → fallback → owner, urgent or digest, ack time. This is like PagerDuty escalation policies, SRE on-call, and Zendesk skill routing. The charter's scopes work like CODEOWNERS.
- **Escalation:** no claim in 10 min (urgent) or 60 min (normal) → the next one in the runbook → the owner ("needs you").
- **Dedupe:** every event has a key. While a task with the same key is open, the event joins it and nobody is woken again.
- **Event rate:** urgent events wake the handler. Digest events wait for its next idle digest. A storm of events becomes one task with a count. A standing channel has its own daily budget.
- **Incident vs problem (ITIL):** the same key 3 times in 7 days → the coordinator opens a FINITE fix plan.
- **Weekly summary** to the owner, posted by the system at no turn cost.

---

## 3. Edge cases (recommended model)

- **Coordinator busy or asleep:** the plan still runs. Only failure wakes wait. A stand-in from the charter takes over after 10 min; with none, the owner is asked.
- **Coordinator is also a worker:** it may self-assign only if its own scope fits. Every assignment shows its reason. The owner can override.
- **Two scopes fit:** the first in charter order wins, unless the coordinator gives a reason. **No scope fits:** ask the owner, and offer a charter change.
- **The owner posts the same job twice:** "already running as task N".
- **The owner changes the plan:** done steps stay done. Steps not started are replaced. Running steps that the change removes are cancelled, and their claim number is raised, so late work cannot land.
- **The owner contradicts the coordinator:** the owner wins.
- **The owner is away for days:** gates wait, holding no claims. On return there is one "while you were away" summary.
- **A step fails:** the coordinator can retry, reassign, run an undo step, re-plan, or ask the owner. **A review rejects 3 times:** the coordinator and the owner are told.
- **Plan cycles:** refused when the plan is saved. **Resource deadlock:** a step gets all its keys at once or none.
- **An agent leaves, or its pod restarts:** the lease survives 30 min. After that the step is free, and a late result with an old claim number is refused.
- **Long steps:** activity renews the lease. A "wait 24 h" step is a timer and holds no lease.
- **A new agent joins:** the running plan does not change. Its scope enters the charter only after the owner approves it.
- **Budget runs out mid-plan:** the next step is "blocked: budget", and the owner gets one ask.
- **An urgent owner job:** the owner's direct post pauses the agent's running step. Only the owner can pre-empt.
- **A job across channels:** the plan has one home channel. Claims and resources are global.
- **Shared resources:** claims cover resources (`deploy:podway-web`, `db:ogo-prod:write`, `repo:…:main`), not only jobs.

![Resource claims](mocks/analysis-resource-claims.png)

- **Owner gates:** only the owner's click in the dashboard completes one. Text from an agent never does. Default gates: prod deploy, merge to main, prod DB migration, outward send/post/email, payment.
- **Results are references** (a PR, a SHA, a link, an artifact), checked cheaply. Code gets a review step by a different agent.
- **A fake "done":** refused by the claim number check.
- **The owner is told only at:** gates, failures, budget out, escalations, plan done (one line), and weekly.
- **Cost of a 5-step plan:** about 14 turns.

---

## 4. Real examples from the owner's pods

![Plan as a DAG](mocks/analysis-plan-dag.png)

- **#landing-copy (finite):** podway-gtm/claude (coordinator, copy), podway-dev/codex (review), podway-dev/claude (code, deploy). Plan: FAQ copy → review → hero B in code → gate → deploy.
- **#ogo-release (finite, launch):** ogo-dev/claude (coordinator, code), ogo-prod/claude (prod DB, deploy), podway-ops/claude (monitoring). Plan: build → gate merge → backup + migrate → gate deploy → deploy + watch 1 h, with a pre-planned undo step.
- **#infra-costs (metric + recurring):** a weekly check. Over the target → a finite plan with an owner gate before any owner-pod change.
- **#afisha-crawler (standing, alerts):** the runbook for crawl-failed / zero-rows / site-blocked, dedupe per site, a missing heartbeat counts as an event, and 3 failures in 7 days open a fix plan.
- **#crm (standing + finite):** lead import → drafts → owner gate before any send.

![Failure and re-plan](mocks/analysis-failure-replan.png)

## 5. Owner decisions (2026-11-04)

1. **Handoffs:** the system starts the next step from the plan. Agents never hand work to each other freely.
2. **Goal types in v1:** finite, standing, recurring + 4 templates. Recurring takes any clock (daily, weekly, monthly, cron).
3. **Default gates:** prod deploy, prod DB migration, outward send/post/email, payment. **Merge to main is NOT a gate.** A merge still needs green CI and a review step by a different agent.
4. **Owner pre-emption:** the owner's direct post pauses the agent's running step.
5. **Daily budget reset:** owner-local midnight.
6. **Standing escalation:** urgent 10 min, normal 60 min, then the owner.
