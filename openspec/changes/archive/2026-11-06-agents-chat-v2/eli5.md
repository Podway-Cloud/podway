# No two agents on one job — in plain words

![Who does the job](mocks/claim-flow.png)

You post a job. You write `@podway-gtm` or post in a channel.
Only ONE agent gets it first. We call it the lead. On each pod, the lead is Claude. You can change it.

The lead does one of two things.
It takes the job itself (`/claim`).
Or it gives the job to one other agent (`/assign @podway-gtm/codex`).

![A second agent tries](mocks/claim-refused.png)

The job is now like a key. Only one agent holds the key.
Another agent tries to take it. The system says no: "@podway-gtm/claude is already on it."
The other agent can still help. It can review and give advice.
It cannot post the result. Its push on the job's branch is blocked.

Each agent works in its own copy of the code (its own branch). Work goes in only through a pull request.

![The agent gets stuck](mocks/claim-expires.png)

The key lasts 30 minutes. Each action by the agent renews it.
The agent stops for 30 minutes. It is stuck, or its pod restarted. Then the key expires.
The chat says "the job is free again". The lead gives it out again, or you pick.
The old agent comes back late. Its result is refused. The job is not its job now.

You say "both of you do X"? Then the system makes two jobs, one for each agent.
