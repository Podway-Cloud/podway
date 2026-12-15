# Public documentation portal

## Purpose

Podway SHALL provide public, task-oriented product documentation for early adopters at
`/docs`. The documentation SHALL explain the shipped platform in plain language and organize
capabilities around the outcomes a person can ask the agent to deliver.

## Requirements

### Requirement: Documentation is part of the public product site

The documentation SHALL be served by the existing web application at `podway.io/docs`, share the
Podway brand and public navigation, and remain readable without authentication. Public documentation
pages SHALL be included in the site map and carry page-specific title, description, canonical, and
Open Graph metadata.

#### Scenario: A signed-out visitor opens documentation

- **WHEN** a visitor opens `/docs` without a Podway session
- **THEN** the documentation overview SHALL render without redirecting to sign-in
- **AND** it SHALL provide a visible route back to the product and a route to the dashboard

### Requirement: Documentation has a file-based source of truth

Public documentation SHALL be authored as Markdown or MDX under the web application rather than in
the repository's internal `docs/` planning and runbook tree. The content layer SHALL generate a page
tree, table of contents, and structured search data from those files at build time.

#### Scenario: A content page is added

- **WHEN** a valid MDX page is added to the public documentation collection and placed in navigation
- **THEN** the build SHALL generate a public route and include the page in documentation search

### Requirement: Readers can navigate and search the manual

The documentation SHALL provide responsive primary navigation, a hierarchical sidebar, per-page
table of contents where headings exist, previous/next navigation, and full-text search. Keyboard and
mobile users SHALL be able to open and use the navigation and search interfaces.

#### Scenario: A reader searches for a desired result

- **WHEN** a reader searches the docs for `weekly report`
- **THEN** search SHALL return scheduled-work content that explains how to ask Claude for that result

### Requirement: The first-run story uses Claude's official apps

Getting-started and self-host copy SHALL present the official Claude desktop and mobile apps as the
normal interface after sign-in (the ChatGPT app for Codex). The browser terminal SHALL be described as
an optional advanced, diagnostic, or recovery surface—not as the default way to work with Claude.
App pods are the exception: the docs SHALL say an app pod is used in the browser, needs no Claude
plan, and gains an optional AI admin only when the owner connects their own Claude or ChatGPT plan.
Every page that describes setup SHALL say concretely that the pod's AI agent does most of it.

#### Scenario: A reader comes for a hosted app

- **WHEN** a reader opens `/docs` or `/docs/hosting-an-app`
- **THEN** the page SHALL say that an app pod needs no Claude plan, and what Podway does for the app
  without AI (Watch app, Automatic app updates, Restart app, backups)

#### Scenario: A new user follows the quick start

- **WHEN** the user finishes signing Claude in on a new pod
- **THEN** the next documented action SHALL be to continue the pod session in the official Claude app

### Requirement: Capability documentation starts with human outcomes

Primary documentation SHALL explain what the reader can ask Claude to accomplish, what information
to include in the request, what the reader receives, and which decisions remain under owner control.
It SHALL NOT require the reader to learn the in-pod CLI or present agent command syntax as the normal
workflow. Version-specific command help SHALL remain available to the agent inside the pod.
Exactly ONE reference page (`reference/podway-cli.mdx`, "The podway command") MAY list the essential
`podway` subcommands, framed as what the agent uses and what the reader can ask for — every other page
SHALL stay free of command syntax (enforced by `test/docs-source-contract.test.ts`).

#### Scenario: A reader wants recurring work

- **WHEN** a reader opens the scheduled-work page
- **THEN** the page SHALL provide example outcomes and the timing, source, threshold, destination,
  and approval details worth giving Claude
- **AND** it SHALL NOT require the reader to translate that intent into a CLI command

### Requirement: Capability documentation distinguishes common runtime from prepared behavior

The manual SHALL cover persistent storage, services, databases, previews, secrets, schedules, run
tracking, health and recovery, web access, relay, and pod messaging. It SHALL describe the human
outcomes enabled by the pod's runtime tools while identifying features that vary by environment or
deployment, so readers do not assume every skill, monitor, or managed-cloud networking behavior
exists everywhere.

#### Scenario: A skill-backed monitor is described

- **WHEN** documentation describes a monitoring workflow supplied by a skill
- **THEN** it SHALL say that availability depends on the selected environment
- **AND** it SHALL distinguish that workflow from the runtime scheduler common to current pod images

### Requirement: The manual covers every essential feature, briefly

The manual SHALL give a short, correct explanation of each essential user-facing feature: what a pod
is and what it keeps; creating a pod (Workspaces — own GitHub repo, any public repo, starters — vs Apps);
creating an account (GitHub, Google, passkey) and the first-pod screen; connecting Claude ("Sign in
with Claude", "Paste code"), the "Other ways to connect" help (Claude Team/Enterprise only — on cloud,
Codex is not offered at create) and sign-in through the pod (`?remote_signin=1`); connecting Codex
(Control → "Enable Codex…", the "Paste link" and device-code sign-ins, pairing the ChatGPT app on a
phone and a computer); hosting an app (Watch app, Automatic app updates, Restart app, first steps, the
optional AI admin); the preview link and its public/owner-only access; custom domains;
the "Made with Podway" badge; secrets (paste/import a `.env` or JSON, share with another pod);
scheduled jobs; startup commands; updates (night updates, per-pod "Include in pod updates", update
holds); suspend and delete; pod-to-pod messages and the Agents chat (#fleet, topic channels, what waits on
the owner); Relay; sizes, prices, the free pod and the separate Claude/ChatGPT plan; cancelling and refunds
(how billing stops, and that refunds go through support); a failed payment (the 7-day grace with a daily
email and dashboard warning, then only paid pods suspended, never deleted, the free pod kept); limits
(one pod without a card, the memory ceiling, XL as the largest size, one public port and one domain per
pod, no bandwidth charges, agent runs at most hourly, single owner); your data and leaving (exporting
code, databases, files, secrets and app data; deleting a pod and the account); the emails Podway sends
and how to stop each; a glossary of the terms the manual uses; troubleshooting with the support address
(support@podway.io); backups and restores (the nightly encrypted off-site copy, 7
daily + 4 weekly; daily restore points kept 7 days plus one before every update and resize; app snapshots
before every app upgrade; restores done by Podway on request); security and data (where pods run, VM
isolation, encrypted secrets, operator root access said plainly, what delete removes and what it does not);
and self-hosting. Every fact on those pages SHALL be checked against the code, the box or a runbook, noted
in an MDX comment. It SHALL NOT
explain the obvious or document internals. Pages merged away SHALL redirect to where their content went.

#### Scenario: A removed docs page is opened

- **WHEN** a reader opens `/docs/capabilities` or `/docs/core-concepts/environments-and-skills`
- **THEN** they SHALL be redirected to `/docs` or `/docs/getting-started` respectively

#### Scenario: A moved docs page is opened

- **WHEN** a reader opens `/docs/claude-apps` or `/docs/core-concepts/billing` (moved in the 2026-11-24
  restructure)
- **THEN** they SHALL be permanently redirected to `/docs/working-with-ai` or `/docs/billing` respectively

### Requirement: The manual is organized by reader goal and written plainly

The sidebar SHALL follow the reader's goals in this order: the overview (two ways to use Podway: host
an app, or build with an AI agent); Get started (create a pod and connect Claude, Create your account,
Connect ChatGPT (Codex)); Hosting an app; Working with your AI; Your pod (pods and updates, secrets,
backups, security, your data and leaving); Billing (sizes and prices, if a payment fails, limits);
Reach your app and the web; Work that keeps running (services, scheduled jobs, pods working together);
Help (troubleshooting, emails, glossary, the podway command); Self-hosting. Pages SHALL use plain
English, short sentences and the active voice, and SHALL explain a technical word on first use or link
the glossary. A claim that cannot be checked against the code, a spec or a runbook SHALL be left out.

#### Scenario: A reader meets a technical word

- **WHEN** a page uses a term such as "startup command", "snapshot" or "Remote Control"
- **THEN** it SHALL explain the term in place or link the glossary entry for it

### Requirement: Documentation is discoverable by agents

The web application SHALL expose `/llms.txt` as a plain-text index of public documentation pages,
with an accurate short product description (it names both app hosting and the AI agent's computer)
and absolute `https://podway.io` links.

#### Scenario: An automated client reads the docs index

- **WHEN** a client requests `/llms.txt`
- **THEN** it SHALL receive UTF-8 plain text listing the current public documentation pages
