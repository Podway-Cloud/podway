# launch-config Specification

## Purpose
Governs launching a pod with a chosen name and the environment's declared required secrets: the launch UI blocks until required secrets are supplied, rejects undeclared keys, and drops blank values. Secret values are never echoed back and never leave the pod or database in plaintext.

## Requirements

### Requirement: Launch accepts a name and the env's required secrets

Launching an environment SHALL accept an optional pod name and values for the secrets the env
declares, and SHALL apply them to the new pod. Launch without any configuration SHALL remain
valid at the server (name defaults to the slug; no secrets set) — so a direct/API launch is never
hard-blocked — even though the guided wizard requires a name before it will submit (see the wizard
requirement below).

#### Scenario: Launch with a name and a required secret

- **WHEN** the owner launches `ai-chat` with a name and a value for `ANTHROPIC_API_KEY`
- **THEN** the created pod carries that name and the secret is stored for the pod, and the value
  is present in the pod's environment from first boot (not added afterward)

#### Scenario: Launch with no configuration still works

- **WHEN** the owner launches an env with no name and no secrets
- **THEN** a pod is created with the slug as its name and no secrets set

### Requirement: The launch UI requires declared-required secrets

The launch dialog SHALL mark the env's required secrets and SHALL keep Launch disabled until
every required secret has a value. The server SHALL NOT hard-block a launch with a required
secret unset — the "run now, add the secret later" path stays valid — but it SHALL reject any
secret key the env does not declare, before any pod is provisioned.

#### Scenario: Launch disabled until required secrets filled

- **WHEN** the owner opens the launch dialog for an env with a required secret
- **THEN** Launch is disabled until that secret has a value

#### Scenario: A generated secret is made at creation, not asked for

- **WHEN** the env declares a secret with `generate: true` (e.g. an app's `ADMIN_PASSWORD`) and the
  launch gives no value for it
- **THEN** the launch form does not ask for it, the server stores a random per-pod value for it at
  creation, and the owner can reveal it in the pod's Secrets tab; a value the launch does give wins

#### Scenario: A generated secret is the app's first sign-in

- **WHEN** a `generate: true` secret also declares `signIn` (`{ user: <account> }`, or `{}` when the app
  asks for the password or token alone)
- **THEN** the env detail carries it as the app's sign-in (`{ key, user }`) and a cloud app pod's landing
  shows it under "Open <app>" with Reveal + Copy (dashboard spec, app-first)

#### Scenario: Undeclared secret key is rejected

- **WHEN** a launch includes a secret key the env does not declare
- **THEN** the launch is rejected with an invalid-input error and no pod is created

#### Scenario: Blank values are dropped

- **WHEN** a launch provides a declared secret with a blank value
- **THEN** no empty secret is stored or injected, and the pod still launches

### Requirement: Secret fields are not password fields

Every secret value field (launch, the Secrets tab's requests, values and add-variable field) SHALL be a plain
`type="text"` field masked by a font whose every glyph is a disc (`text-security-disc`, OFL, vendored in
`public/fonts`), with `autocomplete="off"`, no autocapitalise/autocorrect/spellcheck, and marked for password
managers to ignore (`data-bwignore`, `data-1p-ignore`, `data-lpignore`, `data-form-type="other"`). It SHALL NOT
be `type="password"` — on the first render or ever (owner, 2026-11-16 and 11-20: iOS "Save Password?" and
Bitwarden) — and SHALL NOT use `-webkit-text-security`, which iOS Safari also treats as a password field and
offers "Use Strong Password?" (owner, 2026-11-22). No id, name or autocomplete hint on the field SHALL contain
the secret's key name or "password" (a key like `GOOGLE_PASSWORD` must not leak into the field's attributes).
The eye toggle shows the value in the normal font; the placeholder is always drawn in the normal font.

#### Scenario: Pasting and saving a secret
- **WHEN** the owner pastes a value into a secret field and saves it
- **THEN** the field is drawn as dots and the browser does not ask to save or generate a password

### Requirement: Secret values never leave the pod or DB in plaintext

Secret values supplied at launch SHALL be stored encrypted and SHALL NOT be logged, echoed back
to the client, or placed in the pod spec beyond the injected secrets file.

#### Scenario: Launch does not echo secret values

- **WHEN** a pod is launched with secrets
- **THEN** no response, log line, or pod record contains the plaintext secret value

### Requirement: Launch may offer a per-pod agent auth mode

The launch wizard MAY offer the pod's agent authentication mode — `subscription`
(default) or `api-key`. The api-key option is currently **shelved** (hidden behind a
flag): the interactive agent TUI does not run cleanly on a BYO key and Remote Control is
subscription-only, so every pod launches in `subscription` mode. When the option IS
offered and `api-key` is chosen, the wizard SHALL collect a BYO API key and refuse to
create the pod until one is entered; the key SHALL be handled like any secret (encrypted,
never echoed, never persisted in a launch draft), and the mode choice MAY be persisted in
the draft. The auth-mode plumbing (schema → pod-spec → boot → reserved-key vault) remains
in place regardless.

#### Scenario: api-key mode requires a key before create

- **WHEN** the user selects `api-key` mode but has not entered a key
- **THEN** the Create action SHALL be disabled with a clear hint, and no pod is created

#### Scenario: The key is not stashed in the draft

- **WHEN** the launch draft is persisted for reload-resume
- **THEN** the auth-mode choice MAY be saved but the API key value SHALL NOT be

### Requirement: One create flow: Pick, Name it, Set up, Ready

Creating a pod SHALL follow the same screens for every user, signed in or signed out: **Pick** (the
catalog), **Name it** (one screen), **Set up** (the cockpit), and **Ready** (create-wizard-v1). The Name it
screen SHALL hold the pod name, the inputs the environment needs — a GitHub repository (bring-your-own-repo),
a public project link (public-project), the declared secrets — under the name, a closed **"More options"**
with the pod size and the agents — no box: a "›" that turns down when open, with the current choice as
chips (e.g. "Small pod", "Claude Code") — the free or price line, and ONE **"Create my pod"** button. There SHALL be no Next/Back buttons,
no Review step, and no step counter. T3 Code SHALL NOT be offered at create, nor anywhere else (removed 2026-11-26): every new
pod launches with Podway control. "Create my pod" SHALL be disabled until the
name is set, a required repository or link is chosen, and required secrets are filled, with the reason shown
under it. Signed out, "Create my pod" SHALL lead to Google/GitHub sign-in and return to the same screen with
the choices kept. Launching SHALL send the same launch request as before and hand off to the post-create
phases (creating → login → agent → ready) unchanged.

#### Scenario: A non-BYO environment with a required secret
- **WHEN** a user opens the Name it screen for an environment that declares a required secret
- **THEN** the secret field is shown under the name, and "Create my pod" stays disabled until it is filled

#### Scenario: An environment that needs a link
- **WHEN** the user picks "Any public GitHub project" (signed in or out)
- **THEN** the Name it screen asks for the link under the name, and "Create my pod" stays disabled until
  a public project is found

#### Scenario: A bring-your-own-repo environment
- **WHEN** a user opens the Name it screen for a BYO-repo environment
- **THEN** the repository picker is shown under the name; the repository is optional, so "Create my
  pod" is enabled with or without one

#### Scenario: Changing the size or agent
- **WHEN** the user opens "More options"
- **THEN** they can pick a size and agents; a paying user sees each size's price there

#### Scenario: Connecting the GitHub account

- **WHEN** the user connects GitHub on the Name it screen and the web OAuth flow is configured (client id
  + secret)
- **THEN** the browser SHALL be sent to GitHub's authorization page for a single Authorize click and
  returned via a callback that stores the token — no device-code copy/paste
- **AND** the callback SHALL be `/api/auth/callback/github/connect`, a sub-path of the sign-in callback,
  so the ONE OAuth app that sign-in uses accepts it with no extra callback URL
- **AND** WHEN the web flow is NOT configured (or on self-host), the connect SHALL fall back to the
  device-code flow, so connecting always works

#### Scenario: Launch is unchanged downstream

- **WHEN** the user presses "Create my pod"
- **THEN** the same launch request SHALL be sent as the earlier multi-step wizard sent
- **AND** the post-create provisioning and setup phases SHALL behave identically

### Requirement: The launch wizard survives a page reload

An in-progress launch configuration SHALL be restored after a page reload — the fields already
entered — so a refresh does not discard the user's input. The draft SHALL be scoped
to the environment being launched, SHALL be cleared once a pod is successfully created, and SHALL NOT
persist beyond the browser tab.

#### Scenario: Reload mid-configuration

- **WHEN** a user has filled fields on the Name it screen and reloads the page
- **THEN** the entered fields SHALL still be populated

#### Scenario: Draft cleared after launch

- **WHEN** a pod is successfully created from the wizard
- **THEN** the saved draft for that environment SHALL be cleared

### Requirement: The Name it screen opens the phone keyboard only when it can

The Name it screen SHALL focus and select the pod name on open. On a touch device (coarse pointer),
iOS Safari raises the keyboard only for a focus made inside a user gesture, so a tap on any link into
the Name it screen (`/dashboard/pods/new?env=…`, `/start?app=…`) SHALL synchronously focus an off-screen
proxy input, and the name field SHALL take focus from it when it mounts (the keyboard stays up across an
input-to-input focus move). Without a primed proxy — a full page load, or a slow load that outlived it —
a touch device SHALL NOT focus the name field, so it never shows a focus ring with no keyboard. Desktop
keeps the plain autofocus.

#### Scenario: Tapping a create card on a phone

- **WHEN** a touch user taps "Your own project" (or any link into the Name it screen)
- **THEN** the proxy input takes focus in the tap and the name field holds focus once the screen renders

#### Scenario: Opening the Name it screen by a full page load on a phone

- **WHEN** a touch user lands on the Name it screen without a tap that primed the keyboard
- **THEN** the name field is not focused

### Requirement: The size picker honors an environment's minimum size

When an environment declares a minimum pod size, the launch size picker SHALL default the pod to at
least that size and SHALL prevent launching below it (with a clear reason). An environment with no
declared minimum behaves exactly as today (the global default, freely adjustable).

#### Scenario: The picker defaults up to the environment's floor
- **WHEN** the owner opens the launch flow for an environment whose minimum size is above the global
  default
- **THEN** the size picker starts at (at least) that minimum rather than the global default

#### Scenario: Below-floor launches are prevented
- **WHEN** the owner tries to launch an environment at a size below its declared minimum
- **THEN** the launch is prevented (or the picker disallows the below-floor choice), with a clear
  explanation of the floor

### Requirement: The create wizard can open prefilled from a deep link, with an explicit create

The pod-create wizard SHALL support being opened PREFILLED from a deep link: the target app already
selected and a pod name pre-generated, so the user's only remaining action is to confirm. The wizard
SHALL require a single explicit "Create" action and SHALL NOT auto-submit or otherwise create a pod
without that action, because a pod is a real, billable machine. Every create path (a deep link or the
app catalog) SHALL open with a friendly default name ("my <app>"), so a required, empty name never keeps
"Create my pod" disabled.

#### Scenario: Prefilled wizard still requires an explicit create

- **WHEN** the wizard opens prefilled from `/start?app=baserow` with a generated pod name
- **THEN** no pod SHALL be created until the user clicks Create; the app + name are editable before then

#### Scenario: No auto-create from a deep link

- **WHEN** a user follows a deep link and does not click Create (closes the tab, navigates away)
- **THEN** no pod SHALL have been provisioned and the user SHALL NOT be billed for one
