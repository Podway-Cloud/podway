# landing-experience Specification

## Purpose
Defines the public landing page: an outcome-led narrative with distinct sections, rotating illustrative build examples, a starter catalog, and subscription positioning, presented truthfully without overstating unavailable capabilities. It ensures the page is responsive, respects reduced-motion and keyboard navigation, carries proper metadata, and emits interaction analytics that degrade gracefully when no backend is present.
## Requirements
### Requirement: Stable self-host landing
The public site SHALL expose an app-hosting landing at `/selfhost` with its own canonical
metadata. It SHALL explain that supported open-source apps run in dedicated, always-on Podway
Cloud pods, while the visitor uses an AI admin in Claude with their own Pro or Max subscription.
The page SHALL pair the headline "Self-host anything. Your AI admin runs it." with copy and a FAQ
that identify Podway's cloud as the hosting location. Its availability at `/selfhost` SHALL NOT
depend on whether administrators also promote it to `/`.
All FAQ questions and answers SHALL be visible in a static Q&A layout without collapse controls.
The public sitemap SHALL list only indexable pages (no /signin) without a fake "now" lastmod, and every
web deploy SHALL ping IndexNow with the sitemap URLs (best-effort; key file served from the site root).
The example Claude conversation SHALL show realistic jobs on an app that is ALREADY installed (never
"deploy it" — owner, 2026-10-08), one scene per app (today: Uptime Kuma monitoring, a Listmonk
newsletter import and schedule, a Ghost upgrade that fails and rolls back), in plain words, one scene at a
time: the request types, the admin "thinks", the reply streams and stays up long enough to be read,
then the next scene fades in; it loops while visible. Reduced-motion visitors SHALL see the first
scene complete and still.
After the hero and before the upkeep section, the landing SHALL show the prose block "What Podway does for
your app, and what your AI admin adds": four paragraphs with bold leads (Podway installs it / keeps it up to
date / watches it; your AI admin does what you ask), no bullet list, separating what Podway itself does from
the optional AI admin on the user's own Claude or ChatGPT plan.

The page SHALL explain the sign-in and review steps before launch beside the supported app catalog.
Its primary hosting calls to action, full-catalog link, and pricing "Pick an app" links SHALL open
the Apps tab of Create a pod, preserving that destination through sign-in.
Supported app cards SHALL lead with each app's use, a starting hosting price derived from its
minimum pod size, and a named service it can replace. They SHALL NOT show a competing price as a
like-for-like comparison or add a redundant badge or setup label to every card. The self-host
landing SHALL identify these cards as examples and link to the full supported-app catalog, naming its size
("Explore all <N> supported apps") with N counted from the visible catalog, and SHALL take each app's display
name from the catalog (QA F12, F25). It SHALL
use a shared, limited typography scale across sections; only its chat example MAY
use a distinct monospace face.
The page SHALL explain where apps run and
qualify maintenance promises to setup, backups, requested upgrades, problem investigation, and
recovery after an upgraded app fails its health check.

The route SHALL resolve authentication at request time so returning cloud users see their account
and dashboard actions rather than an anonymously cached page. In the OSS edition, `/selfhost` SHALL
redirect to the dashboard instead of exposing cloud marketing metadata on the owner's installation.
When the page is promoted to `/`, the root title, description, canonical URL, Open Graph, and Twitter
metadata SHALL describe the self-host experience rendered in the body.

Before the supported-app catalog, the page SHALL show source-linked public maintenance reports
about supported apps. Immediately after the catalog, a features section SHALL cover app setup,
problem investigation, credential handling, and backup and recovery after a failed upgrade. Its
included-features list SHALL appear in this section before pricing. It SHALL NOT imply unattended
upstream monitoring, automatic updates, or that every possible change is reversible.

#### Scenario: Visitor opens the secondary self-host landing
- **WHEN** a visitor opens `/selfhost`
- **THEN** the page SHALL render the cloud-hosted app offer, supported-app outcomes and starting
  prices, the launch path, maintenance boundaries, Claude subscription message, and a hosting call to action

#### Scenario: Homepage promotion is disabled
- **GIVEN** an administrator has chosen Keep only at `/selfhost`
- **WHEN** a visitor opens `/selfhost`
- **THEN** the self-host landing SHALL remain available with `/selfhost` as its canonical URL

#### Scenario: Returning user opens the self-host landing
- **GIVEN** a cloud user is signed in
- **WHEN** they open `/selfhost`
- **THEN** the request-time page SHALL show their account and dashboard actions rather than anonymous
  access-request actions

#### Scenario: Self-host owner opens the marketing path
- **GIVEN** Podway is running in the OSS edition
- **WHEN** the owner opens `/selfhost`
- **THEN** they SHALL be redirected to the dashboard

#### Scenario: Self-host landing owns the homepage
- **GIVEN** an administrator has promoted the self-host landing to `/`
- **WHEN** a crawler or visitor opens `/`
- **THEN** the root metadata and rendered body SHALL both describe the self-host experience while the
  canonical URL remains `https://podway.io/`

#### Scenario: Visitor evaluates admin features
- **WHEN** a visitor finishes the supported-app catalog
- **THEN** the page SHALL explain setup, troubleshooting, private credentials and upgrade
  recovery, then list included features before showing hosting prices

#### Scenario: Visitor evaluates the hidden cost of self-hosting
- **WHEN** a visitor moves from the hero toward the app catalog
- **THEN** the page SHALL show source-linked reports about the supported apps without presenting
  the reporters as Podway customers

### Requirement: A signed-in visitor is shown the way back to their machines

When a signed-in user views the landing page, the primary navigation SHALL present their account mark
— their avatar, or their initial when they have no image — as part of the link to the dashboard.

A plain "Dashboard" text link reads as site navigation rather than as *their* account, so a returning
user hunts for the way back into their own pods. The mark is also the signal that they are already
signed in, which the page otherwise states nowhere.

The mark SHALL be part of the same link, not adjacent to it, and SHALL NOT increase the height of the
navigation row.

#### Scenario: Signed-in visitor on the landing page

- **WHEN** a signed-in user loads the landing page
- **THEN** the navigation SHALL show their avatar or initial within the dashboard link, and the
  navigation row SHALL be no taller than it is for an anonymous visitor

### Requirement: The marketing CTA follows the signed-in state

Every marketing page's main call to action SHALL be the shared `AccountCta`
(`apps/web/components/account-cta.tsx`). Signed out it SHALL show the page's own label and link ("Start free",
"Create my free pod", ...). Signed in it SHALL show "Open dashboard" (`/dashboard`) when the user has at least one
pod that is not gone, and "Create your first pod" (`/dashboard/create`) when they have none. Dynamic landings
(`/`, `/business`, `/business/shift-log`, `/selfhost`, `/agent-computer`) SHALL decide it on the server from the
pods table (no provider reconcile) and render the right label with no flash. The static `/host/*` pages SHALL stay
static: their nav "Sign in" asks `GET /api/account-cta` (a state name only, `private, no-store`) after load. The
per-app "Start my <App>" buttons and blog body links are not this CTA and stay as they are.

The business landing's pricing section SHALL compare credit- or task-based pricing as neutral, dated rows taken
from each product's own pricing page, each with a source link, and SHALL NOT quote complaint reviews of named
products.

#### Scenario: Signed-in visitor with a pod
- **WHEN** a signed-in user with a pod opens the home page, `/pricing` or a `/host` page
- **THEN** the CTA SHALL read "Open dashboard" and link to `/dashboard`, and no "Start free" SHALL show

#### Scenario: Signed-in visitor with no pod
- **WHEN** a signed-in user with no pod opens the same pages
- **THEN** the CTA SHALL read "Create your first pod" and link to `/dashboard/create`

### Requirement: Outcome-led landing narrative
The `outcomes` bundle SHALL preserve the stable headline “Build the idea. Skip the setup.” while
describing removed infrastructure burden without promising literally zero setup. The
`agent-computer` bundle SHALL lead with the benefit that work continues after the visitor's laptop
closes and explain the always-on computer that enables it. The `agent-home` bundle SHALL lead with
a capable home the agent knows how to use and immediately decode that metaphor into project,
services, recurring work, and a live address. Each bundle SHALL expose its primary access CTA in
the first viewport.

#### Scenario: Visitor reads the outcomes first viewport
- **GIVEN** the `outcomes` variant is rendered
- **WHEN** a visitor opens the landing page
- **THEN** the first viewport SHALL identify the build outcome, handled infrastructure setup,
  primary access CTA, and representative conceptual proof without claiming that every user action
  or credential step disappears

#### Scenario: Search engines index /agent-computer

- **WHEN** a crawler reads `https://podway.io/agent-computer` or `sitemap.xml`
- **THEN** the page SHALL be indexable with its own URL as canonical, and SHALL be listed in the sitemap
  (owner, 2026-10-13; it was noindex with canonical "/" while it was only an experiment arm)

#### Scenario: Visitor reads the agent-computer first viewport
- **GIVEN** the `agent-computer` variant is rendered
- **WHEN** a visitor opens the landing page
- **THEN** the first viewport SHALL state that the coding agent keeps working after the visitor's
  laptop closes, identify native Claude desktop and mobile apps as the normal control surfaces,
  identify the always-on cloud computer that connects them, include the primary access CTA, and
  make bring-your-own-subscription behavior visible without scrolling

#### Scenario: Visitor sees the free-pod video as the hero visual
- **GIVEN** the `agent-computer` landing or the default `/selfhost` hero is displayed
- **WHEN** the visitor looks next to the H1
- **THEN** the hero visual SHALL be that landing's step-by-step video (`/video/free-pod.mp4` on the main landing, its own cut `/video/free-pod-selfhost.mp4` on `/selfhost`) in a
  16:9 box with its poster, native controls, no autoplay (it has a voiceover) and an English captions
  track that is off by default (captions are burned into the picture); on a phone it SHALL stack under
  the copy at full width (2026-12-14, replacing the Commute film and the self-host conversation animation); on `/selfhost` at desktop width the video's top SHALL line up with the h1's top
- **AND** the first play in a page view SHALL fire `hero_video_play` with `landing` = `main` or `selfhost`

#### Scenario: Continuity sequence remains legible across viewports
- **GIVEN** the `agent-computer` continuity walkthrough is displayed
- **WHEN** the visitor follows the desktop, pod, and phone sequence
- **THEN** “Start on desktop”, “Pod runs 24/7”, and “Continue on phone” SHALL appear as external
  narrative steps, the always-on Podway virtual workspace SHALL be the visually emphasized center
  stage rather than a closed laptop, one project line SHALL connect the desktop, pod, and phone, and
  the diagram SHALL use transparent outer space without a surrounding card or frame and SHALL
  remain a compact supporting proof rather than filling the wide content area;
  narrow viewports SHALL preserve the same labeled order without horizontal overflow

#### Scenario: Abstract Claude continuity diagram crosses devices
- **GIVEN** the Agent Computer continuity visual uses abstract conversation shapes without invented
  customer, project, or outcome data
- **WHEN** the visitor follows the session from desktop to phone
- **THEN** the center substrate SHALL be visibly identified as a Podway workspace and the diagram
  MAY omit a conceptual-data disclaimer because it does not present customer activity or output

#### Scenario: Continuity substrate stays visually quiet
- **GIVEN** the Agent Computer continuity diagram is displayed
- **WHEN** the visitor scans the center workspace
- **THEN** decorative top telemetry SHALL be omitted and the status line SHALL use the Podway mark
  beside the always-on state

#### Scenario: Visitor reads the agent-home first viewport
- **GIVEN** the `agent-home` variant is rendered
- **WHEN** a visitor opens the landing page
- **THEN** the first viewport SHALL promise a home the agent knows how to use and SHALL visualize
  one request becoming a running application with local data, prepared recurring work, and a
  private live address

### Requirement: Distinct section responsibilities
The landing page SHALL use a lean narrative in which the hero, starter catalog, concrete capability
proof, differentiation, and closing CTA each add new information rather than restating the hero
promise.

Public-facing landing prose, labels, alternative text, and metadata SHALL NOT use em dash
punctuation.

Every in-page `#anchor` link on a landing (`/`, `/agent-computer`, `/business`, `/selfhost`) SHALL
point at an element id that exists on that page (e2e: `access.spec.ts`).

#### Scenario: Visitor scans the full page
- **GIVEN** the landing page is rendered
- **WHEN** the visitor moves from one section to the next
- **THEN** each section SHALL answer a distinct question about relevance, product substance,
  differentiation, or next action

#### Scenario: Landing copy is rendered
- **GIVEN** any landing variant or its metadata is rendered
- **WHEN** a visitor reads its public-facing copy
- **THEN** the copy SHALL express pauses and contrasts without the em dash character

#### Scenario: Visitor sees the whole-project capability
- **GIVEN** the `agent-computer` capability section is displayed
- **WHEN** the visitor scans the runtime, application, and delivery states
- **THEN** the page SHALL explain that a pod can run development servers, databases, background
  workers, scheduled jobs, monitors, and project-specific skills; SHALL explain that a pod can be
  used for development with a live preview or can run the production server directly; and SHALL
  depict separate pods for research, development, scheduled work, and production

#### Scenario: Visitor interprets the pod fleet
- **GIVEN** the whole-project pod network is displayed
- **WHEN** the visitor scans the separate pod roles and their connections
- **THEN** the diagram SHALL keep every pod role legible without animation, SHALL depict moving
  packets as durable owner-scoped messages rather than direct network or filesystem access, and
  SHALL hide the moving packets when the visitor requests reduced motion

### Requirement: Without/with comparison is bounded by the rest of the page

The landing page MAY carry a comparison of working without a pod against working with one. Every
claim in it SHALL restate a claim the page already makes in a section of its own; a comparison SHALL
NOT introduce a capability that appears nowhere else.

A comparison table is the easiest place on a landing page to drift into a promise the product does
not keep — the format invites a tidy pairing more than it invites accuracy — so the constraint is
structural: unbacked row, no row. This is the same bar as "Truthful product proof", applied where it
is easiest to breach.

The comparison SHALL frame the difference as one of ENVIRONMENT, not of tool. The agent is the same
in both columns; what changes is where it runs. The "without" column SHALL read as context rather
than as a competitor being disparaged.

It SHALL remain legible on a phone. A three-column comparison cannot stay readable at that width, so
it SHALL restructure rather than scroll horizontally, and each value SHALL keep a visible label for
which side it belongs to once the column headers are gone.

#### Scenario: A row has no supporting section

- **WHEN** a comparison row states a capability not covered elsewhere on the page
- **THEN** that row SHALL be removed or the capability SHALL be given its own section

#### Scenario: The page is read on a phone

- **WHEN** the viewport is too narrow for the comparison's columns
- **THEN** each row SHALL stack with its own labels, and the page SHALL NOT scroll horizontally

### Requirement: Rotating build examples
The `outcomes` control hero SHALL preserve its deterministic sequence of useful-app, automation,
and bot examples while keeping the headline, supporting copy, layout dimensions, and CTA stable.
The sequence SHALL provide manual selection and SHALL NOT randomize the initial example. The
`agent-computer` treatment SHALL NOT reuse this conceptual rotation as its primary proof.

#### Scenario: Automatic control example progression
- **GIVEN** the `outcomes` variant is rendered, motion is allowed, and the visitor has not
  interacted with the example
- **WHEN** the hero remains visible for the configured hold period
- **THEN** the example SHALL progress in a fixed order and its matching outcome visual SHALL appear
  without moving or obscuring surrounding content

#### Scenario: Visitor selects a control example
- **GIVEN** the `outcomes` example controls are visible
- **WHEN** the visitor selects the app, automation, or bot control
- **THEN** the chosen copy and matching outcome visual SHALL appear and automatic progression SHALL
  pause

#### Scenario: Control example is not a launch input
- **GIVEN** prompt-first project launch is unavailable
- **WHEN** the visitor sees the typed control example
- **THEN** it SHALL be presented as an example of directing an agent and SHALL NOT appear to submit
  or launch a project from the landing page

### Requirement: Starter catalog
Landing bundles that present playbooks SHALL derive availability from the current catalog plus an
explicit release-readiness gate. A launchable card SHALL represent a playbook that is both present
and release-ready; a pilot SHALL be visibly unavailable and SHALL NOT link to a launch action. The
`outcomes` and `agent-computer` bundles SHALL use consistent readiness for the same playbook.

#### Scenario: Visitor evaluates launchable starting points
- **GIVEN** Bring Your Project and Ask Your Docs are present and release-ready
- **WHEN** either catalog-bearing landing bundle renders their cards
- **THEN** the cards SHALL be identified as ready and SHALL link to the applicable sign-in or launch
  action

#### Scenario: Visitor evaluates pilot starting points
- **GIVEN** First 10 Customers or Morning Ops Robot has not passed its release gate
- **WHEN** either catalog-bearing landing bundle renders that playbook
- **THEN** it SHALL be visibly identified as a pilot or unavailable and SHALL NOT link to a launch
  action

### Requirement: Truthful product proof
Primary landing graphics SHALL be visibly distinguishable as real product captures, real playbook
outputs, conceptual examples, or simulated walkthroughs. Repeated imagery SHALL not be used merely
to inflate proof density. All public claims SHALL match behavior available at release. The page
SHALL NOT fabricate customer proof, usage metrics, managed production infrastructure, client
support, session retention, malicious-skill prevention, egress protection, or starter availability.

#### Scenario: Conceptual outcome is displayed
- **GIVEN** an illustrative mockup rather than captured product output is used
- **WHEN** a visitor views the visual
- **THEN** a visual containing invented application, project, or customer output SHALL include a
  persistent readable cue that it is conceptual and SHALL NOT attribute the outcome to a customer;
  a clearly abstract relationship diagram without such data MAY omit the cue

#### Scenario: Simulated workspace walkthrough is displayed
- **GIVEN** a landing shows continuity, local services, recurring work, or live-preview behavior
  with invented project content
- **WHEN** the visual is published
- **THEN** shipped Podway behavior SHALL support the depicted capability and the visual SHALL
  identify the project data as simulated

#### Scenario: A named capability is unavailable
- **GIVEN** Codex parity, native-client reach, arbitrary terminal access, always-on behavior,
  scheduling, local Postgres, public/private preview, or a named playbook is not production-ready
- **WHEN** landing copy and availability language are reviewed
- **THEN** the unavailable claim SHALL be removed, explicitly qualified, or the affected bundle
  SHALL remain blocked from measured delivery

### Requirement: Subscription positioning
All three variants SHALL state that users bring their own supported agent subscription and that
Podway uses the official CLI without token markup. The `agent-computer` and `agent-home` bundles
SHALL make the existing-subscription behavior visible in the first viewport, while the official-CLI
and no-token-markup distinctions MAY appear later in the `agent-computer` page. No variant SHALL
imply pooled subscriptions, modified official CLIs, model-auth proxying, or control over vendor
billing.

#### Scenario: Agent-computer or agent-home visitor reads the first viewport
- **GIVEN** the `agent-computer` or `agent-home` variant is rendered
- **WHEN** the first viewport is displayed
- **THEN** it SHALL state that Podway hosts the workspace while the visitor uses the supported
  subscription they already pay for; the `agent-computer` first-viewport reassurance MAY present
  that message without secondary API-key, usage-markup, or qualified agent-support lines

#### Scenario: Runtime application requires separate model credentials
- **GIVEN** a playbook's deployed application requires an API key in addition to the coding-agent
  subscription
- **WHEN** that playbook is described
- **THEN** the page SHALL NOT imply that application runtime usage is included in the coding-agent
  subscription

#### Scenario: Visitor reads subscription differentiation
- **GIVEN** the visitor reaches the differentiation content
- **WHEN** subscription behavior is described
- **THEN** the copy SHALL distinguish the Podway workspace from the user's existing AI
  subscription without making an unverified vendor claim

### Requirement: Responsive and accessible motion
The landing page SHALL remain usable and visually coherent from 320px mobile through wide desktop,
with keyboard-accessible controls, visible focus, stable media dimensions, meaningful alternative
text, and a reduced-motion experience that disables typing and autoplay.

#### Scenario: Visitor prefers reduced motion
- **GIVEN** the browser reports `prefers-reduced-motion: reduce`
- **WHEN** the landing page loads
- **THEN** one stable example SHALL be shown without typing or autoplay and manual selection SHALL
  remain available

#### Scenario: Visitor uses keyboard navigation
- **GIVEN** the visitor navigates without a pointer
- **WHEN** focus reaches example or CTA controls
- **THEN** each control SHALL expose its purpose and state, show visible focus, and operate from the
  keyboard

#### Scenario: Visitor opens a narrow viewport
- **GIVEN** the viewport is 320px wide
- **WHEN** the landing page renders and examples change
- **THEN** text, controls, visuals, and CTA SHALL remain readable without horizontal overflow or
  incoherent overlap

### Requirement: Landing metadata
The canonical landing page SHALL publish one stable, truthful metadata description independent of
random experiment assignment. Forced-preview routes SHALL not compete with the canonical landing
page in search indexes. Public discovery URLs, canonical URLs, and structured-data identifiers SHALL
use `https://podway.io`; the retired application origin SHALL NOT be published as the canonical site.
Organization and software-application structured data SHALL be scoped to the public acquisition and
self-host landings rather than inherited by authenticated or internal application routes. Both
landings SHALL provide explicit Open Graph and Twitter images for link previews. Every page in the sitemap SHALL
publish an `og:image`; a page with its own `openGraph` object must name one, because that object replaces the
root layout's, picture included (#991, `e2e/og-image.spec.ts`).

#### Scenario: Canonical landing metadata is rendered
- **GIVEN** a crawler or link preview requests `/`
- **WHEN** title, description, and canonical metadata are produced
- **THEN** they SHALL identify Podway as an always-on cloud workspace for coding agents, mention the
  supported bring-your-own-subscription model, use `https://podway.io/` as the canonical URL, and
  publish complete Open Graph, Twitter, Organization, and SoftwareApplication metadata

#### Scenario: /agent-computer has its own large social card and derived prices
- **WHEN** a crawler or link preview requests `/agent-computer`
- **THEN** it publishes Open Graph and a `summary_large_image` Twitter card with the page's own title,
  and every price on the page and in its structured data comes from the shared tier table (no literal
  dollar amounts); the free offer is stated next to the prices in the shared `FREE_OFFER` words

#### Scenario: Public landing footer identifies the canonical brand domain
- **WHEN** a visitor reaches the footer of a public landing page
- **THEN** its visible brand-domain label SHALL read `podway.io`; operational email addresses MAY
  continue using a separately configured mail domain

#### Scenario: Preview metadata is rendered
- **GIVEN** a crawler requests a semantic preview route
- **WHEN** metadata is produced
- **THEN** it SHALL include `noindex` and identify `/` as canonical

### Requirement: Public pages stay navigable on every screen

An unknown URL SHALL get the site 404, titled "Page not found · Podway", with the landing header (Pricing, Docs,
theme, account), links to the home page, the app catalog and the docs, and the landing footer; a missing docs page
SHALL get a docs 404 inside the docs layout (QA F06). Pages that set no title of their own (such as `/start`)
SHALL carry the homepage's title. On a phone, landing headers SHALL keep Pricing and Docs visible (section links
may hide), and header and footer links SHALL be at least 44 px tall (QA F17, F18). The landing theme toggle's
accessible name SHALL say what a press does ("Switch to dark theme" / "Switch to light theme"), with
`aria-pressed` carrying the state (QA F19).

#### Scenario: A dead link
- **WHEN** a visitor opens a URL that does not exist
- **THEN** they SHALL see "Page not found" with the site navigation and a link home, and the tab reads
  "Page not found · Podway"

### Requirement: Landing interaction event contract
The landing experience SHALL expose stable, variant-aware analytics events for experiment exposure,
primary CTA activation, and variant-specific interactions through a non-blocking same-origin
adapter. Every primary CTA in all three measured bundles SHALL be instrumented. Event delivery SHALL
remain safe for navigation when the ingestion backend is absent or unavailable.

#### Scenario: Analytics backend is unavailable
- **GIVEN** the landing event endpoint cannot accept an event
- **WHEN** a visitor triggers an instrumented interaction
- **THEN** navigation and interaction SHALL complete normally without surfacing an error

#### Scenario: Instrumented interaction occurs
- **GIVEN** an eligible assigned visitor activates a primary CTA, selects an outcomes example, or
  selects a presented playbook
- **WHEN** the adapter submits the event
- **THEN** it SHALL persist the active experiment identifier, semantic variant, stable event name,
  and selected item identifier when applicable

### Requirement: Agent-home landing narrative
The `agent-home` landing concept SHALL lead with Podway as a persistent, capable place the coding
agent understands and can operate. It SHALL explain the metaphor with concrete workspace
capabilities before introducing always-on infrastructure, prepared playbooks, or marketplace
content.

#### Scenario: Visitor reads the agent-home first viewport
- **GIVEN** the `agent-home` landing is rendered
- **WHEN** a visitor opens the page
- **THEN** the first viewport SHALL contain the “A home your agent knows how to use” promise, name
  concrete capabilities available in that home, present one primary access CTA, and show one
  request becoming a running system

#### Scenario: Visitor scans beyond the hero
- **GIVEN** the visitor continues through the `agent-home` page
- **WHEN** each section enters the reading order
- **THEN** the sections SHALL separately establish capability, reduced assembly work,
  differentiation, ownership, and the final action without adding a playbook catalog

### Requirement: Agent-home conversion hierarchy
The `agent-home` page SHALL make “Give my agent a home” the dominant signed-out action and SHALL
reduce uncertainty near that action with accurate access, authentication, and subscription cues.
Signed-in visitors SHALL receive the existing dashboard action.

#### Scenario: Signed-out visitor evaluates the primary action
- **GIVEN** a signed-out visitor sees the first viewport
- **WHEN** they evaluate the primary CTA
- **THEN** the CTA SHALL visually dominate secondary navigation and SHALL be accompanied by a clear
  private-alpha, GitHub-sign-in, own-subscription, and official-CLI expectation

#### Scenario: Signed-in visitor evaluates the primary action
- **GIVEN** an authenticated visitor sees the `agent-home` page
- **WHEN** they evaluate the primary CTA or account navigation
- **THEN** both SHALL lead back to the dashboard rather than presenting an alpha-access request

### Requirement: Agent-home capability proof
The primary `agent-home` graphic SHALL use one coherent simulated project to demonstrate an
application, local Postgres, prepared recurring work, and an owner-only live URL in the same
workspace. The page SHALL visually and textually identify the demonstration as simulated product
data.

#### Scenario: Visitor interprets the hero graphic
- **GIVEN** the visitor sees the request-to-running-system graphic
- **WHEN** they scan its statuses and result
- **THEN** they SHALL be able to identify what the visitor requested, what the agent configured,
  the access boundary of the URL, and the completed result without relying on animation

#### Scenario: Visitor interprets infrastructure scope
- **GIVEN** the page describes Postgres, recurring work, or a live URL
- **WHEN** the visitor reads the associated proof or differentiation content
- **THEN** the page SHALL NOT describe the local database as managed production infrastructure,
  the preview as a production deployment, or scheduling as universally configured for every pod

### Requirement: Agent-home responsive and accessible presentation
The `agent-home` layout SHALL remain coherent from 320px through wide desktop, preserve a visible
primary CTA and readable proof hierarchy, provide visible keyboard focus, and communicate all
status without depending on color or motion.

#### Scenario: Visitor uses a narrow mobile viewport
- **GIVEN** the viewport is 320px wide
- **WHEN** the `agent-home` page renders
- **THEN** the hero copy, CTA, request, capability statuses, URL, and section content SHALL remain
  readable without horizontal page overflow

#### Scenario: Visitor prefers reduced motion
- **GIVEN** the browser reports `prefers-reduced-motion: reduce`
- **WHEN** the `agent-home` page loads
- **THEN** nonessential animation SHALL be disabled while every capability and completion state
  remains visible

#### Scenario: Visitor navigates with a keyboard
- **GIVEN** the visitor uses keyboard navigation
- **WHEN** focus reaches navigation or CTA links
- **THEN** each link SHALL show a visible focus indicator and expose a meaningful accessible name

### Requirement: The business hero writes an employment agreement

The /business hero (owner, 2026-11-01) SHALL say "Hire an AI that works while you sleep." with a "Start
free" button that goes straight to creating a pod. The price section and the closing section SHALL carry the
same kind of button. Below the hero SHALL come real owner requests, each quoted word for word with its
source, then a box whose placeholder text animates through those requests. The placeholder SHALL never
change the box's value or show an agreement. The agreement SHALL stay hidden until the visitor presses
"Write my agreement" with text in the box; with an empty box the button SHALL only move the cursor to the
box. One short line by the box SHALL say that we keep the text for 90 days and send it to an AI service, with a
link to the Privacy Policy; the box's accessible description SHALL include it. Enter SHALL make a new line. "Use this" on a request SHALL put it in the box, log
landing_example_select, and write nothing.

Text that matches an owner-approved preset SHALL get that agreement without an AI call. Any other text SHALL
be written by Claude Haiku 5.5 with the eval'd system prompt; a broken, empty, failed or slower than 6 s
answer SHALL be retried once with Claude Sonnet 5.5. AI agreements SHALL be capped at 5 per visitor and
400 for the site per day. Every agreement SHALL be stored (landing_agreements: visitor, ref, preset or AI,
prompt, agreement, model, time, cost) for 90 days and tied to the account and pod when the visitor signs.

"Sign & hire" SHALL carry the agreement id through /start and sign-up to launch; the agreement SHALL be
appended to the new pod's kickoff (a reserved, hidden, encrypted pod-secret), fenced as data, so the agent
greets the owner with the job and the agreement's two questions.

#### Scenario: A visitor reads the page and does nothing
- **WHEN** a visitor watches the box's placeholder animate
- **THEN** the box SHALL stay empty and no agreement SHALL appear

#### Scenario: A visitor types their own job
- **WHEN** a visitor types their own request and presses "Write my agreement"
- **THEN** Claude SHALL write an agreement in the visitor's language, and a failed first answer SHALL be retried with the backup model

#### Scenario: The signed agreement reaches the pod
- **WHEN** a visitor signs an agreement and launches the pod it offers
- **THEN** the pod's kickoff SHALL contain the agreement, and the agreement row SHALL record the account and pod

### Requirement: The legal pages name every real processor

The Privacy Policy (`/privacy` §6) SHALL list every third party the code actually sends personal data to, with
its purpose, its location where known, and a link to its privacy policy: Hetzner (the pod servers and pod
backups, Falkenstein), Fly.io (website and app, Frankfurt), Neon (the database, Frankfurt), PostHog, Google
(Analytics and Ads tags with consent, Google sign-in, Google Workspace email), Stripe (cards and billing),
Anthropic / OpenAI, OpenRouter, GitHub, Cloudflare (only when the owner connects it for a custom domain), Jina AI
(the pod fetch tool's reader rung) and Telegram (internal sign-up alerts). Legal pages MAY name hosting providers
(data-processing law needs it), unlike blog and app pages (content rulebook §8). The pages SHALL NOT promise what
the product does not do: secrets are encrypted and the owner can reveal or copy them (each reveal logged);
account deletion is by email to support@podway.io (there is no self-serve button); pod backups can outlive a
deleted pod, so no deletion deadline is promised for them. Terms §3 names the sign-in providers (GitHub, Google).
A change to either page bumps its "Last updated" date.

#### Scenario: A new third party is added
- **WHEN** the code starts sending user data to a new provider
- **THEN** the same change adds it to `/privacy` §6 and bumps "Last updated"
