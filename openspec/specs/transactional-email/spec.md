# transactional-email Specification

## Purpose

How Podway sends email to owners and the operator: one branded layout with a plain-text alternative,
one sender, best-effort delivery that never breaks the action that triggered it.

## Requirements

### Requirement: Every email uses the shared layout with a text alternative

Every owner- or operator-facing email SHALL be sent as `multipart/alternative` with a plain-text part
and an HTML part rendered from ONE shared layout: the Podway wordmark, a greeting by the recipient's name
(falling back to "there"), short body paragraphs, at most ONE primary button, and a footer that says why
the recipient got the email. The HTML SHALL be table-based with inline styles so it renders in major
clients (Gmail, Outlook, Apple Mail) and in dark mode. A body paragraph MAY mark a name as `**name**`: the
HTML part SHALL render it bold (after escaping, so it can never inject markup), with an invisible
zero-width non-joiner after each dot so mail apps do not turn a dotted name ("ogo.co.il growth") into a
link, and the text part SHALL show it plain.

#### Scenario: A named owner gets a reminder
- **WHEN** an email is sent to an owner whose name is "Dana"
- **THEN** both parts SHALL greet "Hi Dana", and the HTML part SHALL show the one primary button whose
  link also appears in the text part

#### Scenario: No name on file
- **WHEN** the owner has no name
- **THEN** the greeting SHALL be "Hi there"

### Requirement: Sending never breaks the triggering action

Email SHALL be sent from the configured sender (`PODWAY_FROM_EMAIL`, today `Itzhak · Podway
<hi@podway.io>`) through the Gmail API. A missing configuration SHALL be a silent no-op, and a failed send
SHALL be recorded and swallowed — never thrown into the signup, billing or reminder flow.

#### Scenario: Gmail rejects the send
- **WHEN** the Gmail API returns an error
- **THEN** the failure SHALL be reported to the send-failure log and the caller SHALL continue normally

### Requirement: One reminder to an owner who stalled

Cloud only: the gateway SHALL send ONE "Your pod is ready for you" email, from 24 h to 72 h after sign-up,
to an owner who made a pod and then stalled — no agent signed in on any of their pods and no `app_opened`
event. Never more than once per user: `user.stall_reminder_at` is claimed (set where null) before sending,
so two gateway machines send one email. It respects the owner's reminder-email setting
(`user.reminder_emails`). The 72 h ceiling means a deploy never mails everyone who stalled in the past. An
owner with no pod gets no email. Plain words (ASD-STE100): it says the AI agent does most of the setup, has
one button ("Open my pod", to the newest pod's cockpit), and a footer that says why it came and how to stop
reminder emails.

#### Scenario: A stalled owner
- **WHEN** an owner signed up 25 h ago, made a pod, and neither signed in an agent nor opened the app
- **THEN** one email is sent, and a later sweep sends nothing

#### Scenario: The owner turned reminders off
- **WHEN** the same owner switched off reminder emails in Settings
- **THEN** no email is sent

