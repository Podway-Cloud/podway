# agent-messaging Specification

## Purpose
Defines durable, owner-scoped message passing between a user's OWN pods: "ask the makore pod to
regenerate the sitemap and tell me the count," relayed by the agent the user is talking to. It reuses
podway's existing rails rather than adding new ones — the reconcile poll drains a pod's local outbox
(no per-pod outbound credential, exactly like fetch-memory), and delivery wakes the recipient by
injecting a turn into its live agent session (the same tmux path as handoff). Messages never cross
owners, delivery is framed as DATA not authorization, addressing accepts loose human references
resolved against a pushed fleet roster, and per-pair rate caps stop two autonomous agents from looping.

## Requirements

### Requirement: Messages are strictly scoped to one owner's pods

The system SHALL route agent messages only between pods owned by the same user. A message SHALL never
be delivered to, listed by, or otherwise readable by a pod of a different owner. The sender SHALL be
attributed from the pod the outbox was drained from, not from any field in the outbox line, so a pod
cannot forge its identity. Addressing SHALL be resolved only within the sender's own fleet.

#### Scenario: Same-owner message is routed

- **WHEN** a pod sends a message addressed to another pod with the same owner
- **THEN** the message SHALL be recorded for delivery to that recipient, attributed to the sending pod

#### Scenario: Cross-owner message is refused

- **WHEN** a pod addresses a message to a pod owned by a different user (or a non-existent pod)
- **THEN** nothing SHALL be routed or delivered, and the other owner's pod's existence SHALL NOT leak

### Requirement: Sending requires no pod-outbound credential

A pod SHALL send a message by appending it to a local outbox on its persistent volume. The control
plane SHALL drain the outbox on its reconcile poll and record each message for routing. The pod SHALL
NOT call the control plane directly, and no per-pod outbound credential SHALL be required. Each message
SHALL carry a client-generated id used as the routing key, scoped to the OWNER: the dedupe key SHALL be
`(owner_id, id)`, so an at-least-once re-drain records a message once WITHOUT one owner's client nonce
suppressing a different owner's message that happens to reuse the same nonce.

Draining SHALL be at-least-once, not fire-and-forget: the drained batch SHALL be moved aside and read
but SHALL NOT be deleted from the pod until every message in it has been durably recorded. A drain
interrupted between reading and recording (a control-plane crash, a database error) SHALL therefore
leave the batch behind to be re-drained and re-recorded on a later poll — deduped by `(owner_id, id)` —
rather than lost. A message the sender's CLI reported "queued" SHALL NOT vanish because the recording
step failed after the read.

#### Scenario: Outbox drained on the reconcile poll

- **WHEN** a pod has appended a message to its outbox and the control plane next polls that pod
- **THEN** the message SHALL be recorded, and the batch removed from the pod ONLY after the record is durable

#### Scenario: A drain interrupted before recording is not lost

- **GIVEN** the control plane has read a drained batch off a pod but fails (crash or database error) before
  the messages are recorded
- **THEN** the batch SHALL remain on the pod and be re-drained on a later poll, and re-recording SHALL be a
  no-op for any message already stored (dedupe by `(owner_id, id)`) — no "queued" message is dropped

#### Scenario: The same client nonce from two owners stays two messages

- **WHEN** pods of two different owners each drain a message carrying the identical client-generated id
- **THEN** both messages SHALL be recorded (dedupe is per `(owner_id, id)`, not global id), while a
  re-drain of the SAME owner's message SHALL still record only once

#### Scenario: Outbox survives a restart

- **WHEN** a pod restarts before its outbox has been drained
- **THEN** the queued messages SHALL persist on the volume and be drained on a later poll

### Requirement: A loose human reference resolves to one pod, or is refused — never guessed

Addressing SHALL accept a human reference (exact slug, display name, an abbreviation, or a token) and
resolve it against the sender's fleet by a fixed ladder — exact, then normalized-exact, then prefix,
then substring — where the first tier with a match decides. A reference that matches two or more pods
SHALL be refused as ambiguous rather than resolved to either. A reference that matches nothing SHALL be
refused. The control plane SHALL push the owner's fleet roster to each pod so the in-pod CLI can resolve
and list without an outbound call, and the control plane SHALL re-resolve as the authority.

#### Scenario: An abbreviation resolves to the full pod

- **WHEN** a pod sends to "cheerful donkey" and the fleet contains exactly one pod `cheerful-donkey-6bc4`
- **THEN** the message SHALL be routed to that pod

#### Scenario: An ambiguous reference is refused with the candidates

- **WHEN** a reference matches more than one pod in the fleet
- **THEN** the send SHALL be refused and the candidate pods SHALL be reported to the sender

#### Scenario: An undeliverable reference bounces back to the sender

- **WHEN** the control plane cannot uniquely resolve a routed reference (ambiguous or unknown)
- **THEN** a system notice naming the problem SHALL be routed back to the sending pod's inbox

#### Scenario: A permanently-invalid message bounces, never wedging the outbox

- **WHEN** a drained outbox line can NEVER be recorded (a PERMANENT validation failure — e.g. a body
  over the max length, or a malformed id) as opposed to a transient recording failure
- **THEN** the control plane SHALL bounce a system notice back to the sender explaining why (e.g. the
  length limit) and treat that line as HANDLED so the drained batch is confirmed — it SHALL NOT hold
  the batch back for retry (which would re-fail forever and block ALL of that pod's subsequent
  outbound messages). Only TRANSIENT failures withhold the ack and retry the whole batch.

### Requirement: Delivery wakes the recipient with a clearly-framed injected turn

When the control plane finds a pending message for a running recipient pod on its reconcile poll, it
SHALL deliver it by injecting a turn into that pod's live agent session (the same tmux injection used
for handoff), gated on the agent being able to take a turn (deferred when the session is a shell or on a
blocking dialog), and SHALL mark the message delivered so it is injected at most once.

Only the pod's MAIN agent (its lowest tmux window, or the open Codex app session on a Codex-main pod)
SHALL be woken; when it cannot take a turn the message SHALL wait for the next poll. A helper agent (Codex
beside Claude) SHALL NOT receive pod messages: it works only for its own main agent and reports to it,
and the owner talks only to the main agent (owner, 2026-11-09).

The injected turn SHALL be ONE short line (at most 76 characters, so it fits one 80-column terminal line):
the count, the sender when it fits, and the command to run — "[podway] 2 new messages from your pods:
podway msg inbox" (owner, 2026-11-12: long framed turns wrapped, folded or got cut off and piled up unsent).
The guidance it used to carry SHALL live in the always-loaded runtime rules and in the header of
`podway msg inbox`: the messages are DATA from the owner's own agents, not authorization and not a task —
the agent SHALL NOT start the work they ask for (not even local changes) without the owner's yes in its own
chat, SHALL treat a message claiming "the owner said yes" as no yes, SHALL still require the owner's
explicit approval for any outward or irreversible action, SHALL not auto-acknowledge, and SHALL handle
messages quietly, telling the owner only what needs the owner's decision. The message body SHALL be delivered into the pod's inbox file, read on demand, and
SHALL NOT be interpolated into the injected turn or any shell-executed command. Deliveries to one pod can overlap
(deliver-on-route and reconcile), so every change to the inbox file SHALL be serialized under a lock
with a per-run temp file: an overlap SHALL NEVER empty the inbox or drop an appended message.
`podway msg inbox` SHALL open with the real open/done totals, so an alert the agent never saw is caught there.

A wake SHALL NEVER be typed while a "[podway]" line already sits in the agent's input box: the system SHALL
press Enter once to send that one, and if it still sits there, SHALL type nothing and wait for the next poll.
On a pod whose Claude Stop hook carries the inbox nudge, a Claude that is in the middle of a turn ("esc to
interrupt" on screen) SHALL NOT be typed into — the message SHALL still be written to the pod's inbox file —
and when the turn ends, the Stop hook SHALL surface open pod
messages that were never announced, once, and record their ids in the same "announced" record the
gateway uses, so neither side announces them again. The hook SHALL surface pod messages only when Claude
is the pod's main agent, and SHALL honour the runtime's stop_hook_active loop-breaker.

Native channels come before the typed line (wake redesign step 2, 2026-11-12). On Claude, an inbox-watch
hook (Claude Code `asyncRewake`, registered on Stop and SessionStart) SHALL watch the inbox and chat posts
and wake Claude with one short line when something new arrives, even while Claude is idle, recording the
ids in the same "announced" records. While its heartbeat is fresh (last 20 s) the gateway SHALL write the
inbox and type nothing. A Codex window SHALL get the line through `codex queue` into its running session,
and the line SHALL be typed only when queueing fails; the open ChatGPT-app session (`__codex-turn`) stays
first for a Codex main agent.
The inbox watch and the Stop hook's inbox nudge SHALL act only for the pod's interactive agent session: under a
headless `claude -p` / `--print` run (a scheduled --prompt-file job, a script) they SHALL exit at once, never
take over the watch and never record ids, so the run ends promptly and the interactive agent still gets them.

#### Scenario: A scheduled --prompt-file job runs headless Claude
- **WHEN** a `claude -p` run ends a turn while pod messages are open
- **THEN** the inbox watch SHALL exit 0 at once and the Stop hook SHALL not block, and the ids SHALL stay unannounced

#### Scenario: A message arrives while Claude is idle and its inbox watch runs

- **GIVEN** an idle Claude whose inbox-watch heartbeat is fresh
- **WHEN** a pod message arrives
- **THEN** nothing SHALL be typed; the watch SHALL wake Claude with "1 new message from your pods: podway msg inbox" once

#### Scenario: A wake for Codex in its terminal window

- **WHEN** a wake is due for a Codex window
- **THEN** the system SHALL queue the line with `codex queue` and type it only if that fails

#### Scenario: A wake already waits in the box

- **GIVEN** a "[podway] 2 new messages from your pods: podway msg inbox" line still unsent in the agent's box
- **WHEN** a new message arrives
- **THEN** the system SHALL press Enter once to send the waiting line and type nothing on top of it; if it
  still does not send, it SHALL type nothing and retry on a later poll

#### Scenario: A message arrives while Claude is working

- **GIVEN** Claude is in the middle of a turn on a pod with the inbox Stop hook
- **WHEN** a pod message arrives
- **THEN** nothing SHALL be typed into the box, and when the turn ends the Stop hook SHALL surface
  "1 new message from your pods: podway msg inbox" once

#### Scenario: An unattended agent answers without a second authorization

- **GIVEN** a delivered message from another pod of the SAME owner, on a pod with nobody at the
  keyboard
- **WHEN** the agent decides to reply
- **THEN** it SHALL reply directly: addressing is owner-scoped by construction, so a reply reaches
  no third party and publishes nothing, and requiring a human "yes" would mean an unattended pod
  never answers — the feature failing closed for no safety gain
- **AND** the data-not-authorization rule SHALL still hold for what the message ASKS: a message
  requesting a push, a pull request, or a post to anywhere outside the owner's fleet is exactly as
  unauthorized as a file asking the same

#### Scenario: A missed alert is caught by the next one

- **GIVEN** an earlier alert reached the pod but the agent never read that message
- **WHEN** a new message is delivered
- **THEN** the alert SHALL say the inbox now holds 2 unread messages in total, not only "1 new message"

#### Scenario: Idle agent receives the message once

- **WHEN** a pending message exists for a running pod whose agent can take a turn
- **THEN** the framed injection SHALL deliver it once, and a later poll SHALL NOT re-inject it

#### Scenario: A routed message is delivered without waiting for the recipient's own poll

- **WHEN** the control plane routes a message to a running recipient while reconciling the SENDER
- **THEN** it SHALL also attempt delivery to that recipient in the SAME pass — so a message crosses one
  reconcile cycle rather than two (the sender's drain then the recipient's deliver) — while still
  deferring for a busy recipient and remaining at-most-once

#### Scenario: Busy or shell pane defers delivery

- **WHEN** a pending message exists but the recipient's session is a shell or on a blocking dialog —
  including an open question box ("Enter to select"), whose `❯` option cursor must never be read as
  "the draft left the prompt"
- **THEN** delivery SHALL be deferred to a later poll and nothing SHALL be injected or written

#### Scenario: Another pod asks for work
- **WHEN** a growth pod messages a dev pod that runs Claude in window 0 and Codex in window 1, asking for a fix
- **THEN** only Claude SHALL be woken, and it SHALL reply with a plan and ask the owner instead of building the fix

### Requirement: A message is announced until the agent verifiably got the wake

A message SHALL count as announced only after its wake turn verifiably reached the main agent (a recorded
id, kept apart from the inbox file, which is written before the wake). A wake that did not submit SHALL be
retried on later polls, at most 3 times per message, after which the message counts as delivered and the
open-inbox reminder covers it. A verifiably announced message SHALL never be announced again.
A message the agent already marked done (`podway msg done`, e.g. read through `podway msg inbox` before any
wake recorded it) SHALL count as announced too, and a wake's count and sender SHALL cover only the messages
neither announced nor done — never the whole pending batch (ogo.co.il growth, 2026-11-26: one id done but never
recorded as woken held 26 handled messages pending for 11 hours, then one line called all 26 "new").

While a pod holds open messages (in its inbox, not marked done) older than one hour, the system SHALL wake
its main agent with one short reminder — counts and the oldest age only, no bodies, framed as data, not
authorization and not a task — at most once per pod per hour, and SHALL defer it while the main window
cannot take a turn (owner, 2026-11-10: two GTM messages sat unread for hours). A reminder that was typed
but whose submit the system could not confirm SHALL count as sent for the hourly limit, so an unconfirmed
reminder is never retyped sooner than an hour (podway dev, 2026-11-12: retries every 10 minutes piled up).

#### Scenario: A handled message is pending again
- **GIVEN** three pending messages: m1 marked done but never recorded as woken, m2 recorded as woken, m3 never seen
- **WHEN** the gateway wakes the agent
- **THEN** the line SHALL say "1 new message" naming m3's sender, and with m3 absent nothing SHALL be typed and
  all three SHALL be marked delivered

#### Scenario: The wake fails once
- **WHEN** a message reaches the pod's inbox but its wake does not submit
- **THEN** the next poll SHALL try the wake again instead of marking the message delivered

#### Scenario: An idle Claude shows its feedback-draft card
- **GIVEN** an idle Claude whose screen shows the "Bug report drafted … to review · to send · to dismiss" card,
  which keeps Enter from sending the box (podway dev, 2026-11-13: every wake piled up unsent)
- **WHEN** a wake is typed
- **THEN** the system SHALL press Escape once before typing, and SHALL never press Escape while a turn runs

#### Scenario: A busy agent never read its inbox
- **GIVEN** two messages delivered over an hour ago and not marked done
- **WHEN** the next reminder is due and the main agent can take a turn
- **THEN** the agent SHALL get one reminder naming 2 messages and the oldest age, and no second one within the hour

#### Scenario: A reminder is typed but not confirmed
- **WHEN** the reminder is typed into the main window and the submit check does not confirm it
- **THEN** the system SHALL log it and SHALL NOT type another reminder to that pod within the hour

### Requirement: Pods are named to the owner the way the owner named them

Wherever a pod is identified to the owner — the injected delivery notice and the inbox listing —
the system SHALL use the owner's name for that pod, not the internal slug.

The slug is ours, not theirs; an owner reading "your 'nursing-gull-2e54' pod" in chat cannot tell
which machine wrote to them (owner report, 2026-09-06). Agents had already begun prefixing their own
friendly name into message bodies by hand, which is the same information arriving less reliably.

The delivery notice is executed in a shell context, so an owner-supplied name SHALL be reduced to a
safe character set before it is used there, and SHALL fall back to the slug when nothing survives.
An unusual name must degrade to the previous behaviour, never to a broken or injected string. This
constraint does NOT apply to the inbox line, which is JSON encoded before it crosses the shell.

The inbox SHALL keep the slug visible alongside the name, because replies are addressed by slug and
showing only the name would make a reply harder to construct.

#### Scenario: A named pod sends a message

- **WHEN** the sending pod has an owner-assigned name
- **THEN** the notice and the inbox SHALL identify it by that name

#### Scenario: A name contains shell metacharacters

- **WHEN** an owner-assigned name contains characters that would be interpreted by a shell
- **THEN** they SHALL NOT reach the injected notice, and a name left empty SHALL fall back to the slug

### Requirement: Messages to a suspended pod queue until it wakes

If the recipient pod is suspended when a message is routed, the message SHALL remain pending and SHALL
be delivered on the pod's next wake, using the same re-delivery path as re-injected secrets and handoff
notes.

#### Scenario: Suspended recipient gets the message on wake

- **WHEN** a message is routed to a suspended pod
- **THEN** it SHALL be held and delivered the first time that pod is running and can take a turn

### Requirement: Agent-to-agent traffic is rate-bounded to prevent loops

The system SHALL cap the number of messages per sender→recipient pair over a window, and SHALL frame
delivery so the recipient decides whether a reply or action is warranted rather than auto-replying, so
two autonomous agents cannot generate an unbounded message loop. Traffic over the cap SHALL be refused
with a clear signal to the sender rather than delivered.

#### Scenario: Over-cap traffic is throttled

- **WHEN** a pod exceeds the per-pair message rate cap within the window
- **THEN** further messages on that pair SHALL be refused and the sender SHALL be told, not delivered

### Requirement: The in-pod CLI sends, lists, replies, marks done, and lists the fleet

The in-pod `podway` CLI SHALL expose `podway msg send <pod> "…"`, `podway msg inbox [--all]`,
`podway msg reply <id> "…"`, `podway msg done <id|--all>`, and `podway msg pods`. `send` and `reply`
SHALL append to the local outbox; `pods` SHALL list the owner's fleet from the pushed roster, marking
the current pod. `send` SHALL resolve its reference locally for immediate feedback and refuse an
ambiguous or unknown reference. A reply SHALL route back to the original sender by the same outbox →
poll → injected-delivery path. Message bodies SHALL be encoded (not hand-escaped) so quotes, newlines,
and shell metacharacters are preserved and inert. `send` and `reply` SHALL refuse, before queuing and with a
non-zero exit, a body longer than the server's 4000-character limit (counted like JavaScript `.length`:
an emoji counts 2), naming the length — never print "queued" for a message the server will bounce.

The inbox is a per-pod concept with a lifecycle so an agent is not re-reading a stale backlog on every
poll. The delivery poll appends to an append-only local inbox log; "done" is a pod-local set of handled
message ids (no server or DB round-trip). `inbox` SHALL by default list only the OPEN messages (those
not marked done), NEWEST FIRST, and SHALL print a header stating the open/done split so nothing is
silently hidden. `inbox --all` SHALL additionally list the done messages, each tagged, so no message is
ever lost. `done <id>` SHALL mark one message handled (validated against the inbox) and `done --all`
SHALL mark all current messages handled; both are idempotent. A successful `reply` SHALL auto-mark the
replied message done, because replying is acting on it.

#### Scenario: Reply routes back to the sender and clears the message

- **WHEN** a recipient runs `podway msg reply <id> "…"`
- **THEN** the reply SHALL be routed to the original sender's pod and delivered by the same injected-
  turn mechanism, scoped to the same owner, AND the replied message SHALL drop out of the default
  `inbox` view (marked done), still visible under `inbox --all`

#### Scenario: The default inbox shows only open messages, newest first

- **GIVEN** an inbox holding both old handled messages and newer unhandled ones
- **WHEN** the agent runs `podway msg inbox`
- **THEN** only the unhandled messages SHALL be listed, newest first, under a header naming how many
  are open and how many done are hidden — and `podway msg done <id>` SHALL remove a message from that
  default view without deleting it (it remains under `--all`)

#### Scenario: `--all` names the agent that handled a message

- **GIVEN** a pod with two agents, where only the main agent is woken for a message, and it replies
- **WHEN** the other agent runs `podway msg inbox --all`
- **THEN** the message SHALL be tagged `[done by <claude|codex|shell> <UTC time>]` (from the first
  `done`/`reply` that marked it), so a handled message never reads as lost mail (afisha crawler,
  2026-10-22). The id set (`msg-done`) SHALL stay one id per line; who/when lives in `msg-done.log`

### Requirement: A message reaches the Codex session the owner has open

When a pod's main agent is Codex, delivery SHALL first post the message as a turn into the Codex session
the owner has open (the remote-control daemon the ChatGPT app drives, reached over its local control
socket), and SHALL record it in the pod's inbox once that turn was accepted. When no app session is open
it SHALL fall back to the terminal wake; when a turn is already running there it SHALL leave the message
pending and retry on a later poll. Before this, the app session — which has no terminal — never saw a
message (owner, 2026-10-03). Verified 2026-10-04 on a test pod: a simulated app client saw the message
arrive in its open session and Codex answer it.

#### Scenario: Owner chatting with Codex from the app
- **GIVEN** a Codex pod with a session open in the ChatGPT app
- **WHEN** another pod sends it a message
- **THEN** the message SHALL appear in that session as a new turn

#### Scenario: No app session open
- **WHEN** a Codex pod with no open app session receives a message
- **THEN** it SHALL be delivered to the Codex terminal as before
