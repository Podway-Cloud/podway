# dashboard-redesign Specification

## Purpose
The dashboard's shell and pod presentation: a persistent sidebar with a bottom user menu, pods
rendered as a single-column list of full-width row cards, and inline-renamable pod names. Pod cards
expose the highest-value action inline (open, resume, or finish setup) and link to the pod's cockpit
for the full set of controls; launching a new environment lives on a dedicated environments page.
## Requirements
### Requirement: The dashboard uses a sidebar shell with a bottom user menu

The dashboard SHALL present a persistent sidebar with a clickable logo (→ `/dashboard`), primary
nav, and a user menu pinned to the bottom that holds Sign out. The primary nav SHALL be Pods, Create a
pod, Billing (when shown) and Settings; Agents chat is NOT in the menu (owner, 2026-12-07) though its page
`/dashboard/chat` still works. There is no account-level login
management here — agent logins live per pod on each pod's own volume.

#### Scenario: User menu holds the sign-out action

- **WHEN** the user opens the bottom user menu
- **THEN** it shows a Sign out action (not in the top-right or a page footer) and no account-level
  login management

### Requirement: Account Settings is one page with tabs on top

The menu SHALL list Settings as ONE item (no sub-items, desktop rail and phone sheet alike) linking to
`/dashboard/settings`. The page SHALL show the title "Settings" and a tab strip on top — the pod cockpit's
tab look — with one tab per category, in this order: **Notifications** (sign-in reminder emails),
**Updates** (overnight updates of idle pods + timezone), **Connections** (the account GitHub connection,
then the relay — titled "Home connection (relay)" — under an "Advanced · rarely needed" heading, visible,
at the anchor `#relay`), **Sign-in** (passkeys) and **Appearance** (theme). Each tab SHALL open with a
one-line intro, and every row SHALL say in plain words what it does and when you would want it.

The tab SHALL live in the path: `/dashboard/settings` opens the first tab and `/dashboard/settings/<id>`
opens that tab, so the former per-category links keep working with no redirect. Switching tabs SHALL be
instant (no server round trip) and SHALL rewrite the path to the new tab, so a refresh or a shared link
reopens it. On a phone the strip SHALL scroll sideways inside itself; the page SHALL NOT scroll sideways.
The link for an owner whose relay is needed (`podway relay status` / `podway info` print it) SHALL be
`<dashboard origin>/dashboard/settings/connections#relay`. The open phone sheet SHALL cover the cookie bar
rather than make room for it, so the account item sits at the bottom of the sheet.

Editions: a category whose every card is unavailable in the running edition SHALL be omitted from the tab
strip and its URL SHALL be not found — on self-host that is **Updates** (night auto-update is cloud-only)
and **Connections** (the relay and the account-level GitHub connection are cloud-only). **Sign-in** SHALL
appear only where passkeys are enabled.

#### Scenario: One Settings item, tabs on the page

- **WHEN** the owner opens the menu (desktop rail or phone sheet)
- **THEN** Settings SHALL be a single item with no sub-items, and a tap SHALL open `/dashboard/settings` on
  the Notifications tab (closing the phone sheet)
- **WHEN** the owner taps the Appearance tab
- **THEN** the Appearance panel SHALL show, the path SHALL be `/dashboard/settings/appearance`, and a
  refresh SHALL stay on Appearance

#### Scenario: An old category link lands on its tab

- **WHEN** the owner opens `/dashboard/settings/connections#relay`
- **THEN** the Connections tab SHALL be selected and the relay row SHALL show

#### Scenario: Cookie bar shown under the phone menu

- **WHEN** the cookie bar is showing and the owner opens the phone menu
- **THEN** the account item SHALL sit at the sheet's bottom (only its own padding below it) and be tappable

#### Scenario: Self-host hides empty categories

- **WHEN** the edition is self-host
- **THEN** the tab strip SHALL NOT show Updates or Connections, and `/dashboard/settings/connections`
  SHALL return not found

### Requirement: Pods render as a single-column list of row cards

Pods SHALL render as a single-column list of full-width row cards. Each card SHALL reflow within
itself to the viewport (a horizontal row on wider widths, stacking vertically on mobile) with no
horizontal overflow and no button wrapping.

#### Scenario: Cards reflow on mobile

- **WHEN** the dashboard is viewed at a mobile width
- **THEN** each card's contents stack vertically and no controls overflow or wrap awkwardly

#### Scenario: Card exposes a primary action and links to the cockpit

- **WHEN** a pod card renders
- **THEN** it shows the highest-value primary action for the pod's state (Open in Claude when
  running, Resume when suspended, Finish setup while onboarding), an optional Preview link, and the
  whole card links to the pod's cockpit where the full controls (Suspend, Resize, Delete) live. The
  card-level cockpit link SHALL be separate from its action buttons so keyboard and
  assistive-technology users do not encounter nested links.

### Requirement: A pod has an editable name

A pod SHALL have an optional name (falling back to its slug) that the owner can rename inline.

#### Scenario: Rename persists

- **WHEN** the owner renames a pod on its card
- **THEN** the new name persists and is shown on reload; clearing it falls back to the slug

#### Scenario: Rename is owner-scoped

- **WHEN** a non-owner attempts to rename a pod
- **THEN** the operation is rejected

### Requirement: The dashboard routes to a dedicated "Create a pod" page to launch

The dashboard SHALL NOT embed the environment gallery. Instead it SHALL offer a launch entry point
(a "New pod" action, and a "Create your first pod" call-to-action in the empty state) that routes
to the dedicated catalog page (`/dashboard/create`), which hosts the gallery of launchable
environments. The page was renamed from "Environments" to "Create a pod"; the old
`/dashboard/environments` path SHALL remain reachable as a redirect to `/dashboard/create` so
existing bookmarks and links keep working.

#### Scenario: Empty state offers a single launch CTA

- **WHEN** the user has zero pods
- **THEN** the dashboard shows a "No pods yet" box with exactly one "Create your first pod" CTA
  that routes to `/dashboard/create`

#### Scenario: Launch entry point is present with pods too

- **WHEN** the user has one or more pods
- **THEN** the dashboard still offers a "New pod" action that routes to `/dashboard/create`

#### Scenario: The legacy environments path still resolves

- **WHEN** a request hits `/dashboard/environments`
- **THEN** it SHALL redirect to `/dashboard/create` rather than 404 or render stale content

### Requirement: Pod cards show a live status dot

Each pod card SHALL show a live status dot reflecting the pod's status (running, suspended,
building, and so on). It does not render a mini-terminal-preview slot or a separate agent-state dot.

#### Scenario: Card shows a status indicator

- **WHEN** a pod card renders
- **THEN** it shows a status dot whose colour reflects the pod's current status

### Requirement: The dashboard offers a themeable appearance

The dashboard SHALL support three themes — **podway** (the default navy-dark look), **dark** (a
neutral dark theme), and **light** — applied via `next-themes` (`attribute="data-theme"` on
`<html>`, `storageKey="podway-theme"`). The owner's choice SHALL persist per-browser across visits.
An **Appearance** switcher on the Settings → Appearance page SHALL let the owner pick between the three.

The design-token contract lives in `globals.css`: subtle dashboard surfaces SHALL be drawn from
`var()`-based alpha tokens (`--surface-1`/`--surface-2`/`--surface-3`, exposed as the
`bg-surface-1/2/3` utilities) rather than hardcoded `bg-white/[0.0x]` opacities, so a theme change
re-themes every surface at runtime with no per-component edits. Public/marketing pages (the landing
site) SHALL NOT be affected by the theme switch — they keep their own legacy CSS variables and
always render the podway look, regardless of the signed-in owner's dashboard preference.

#### Scenario: A theme is selectable and persists

- **WHEN** the owner picks a theme (podway, dark, or light) from the Settings Appearance switcher
- **THEN** the dashboard SHALL immediately re-render in that theme and SHALL still be in that theme
  on the owner's next visit (persisted per-browser)

#### Scenario: Design tokens drive dashboard surfaces

- **WHEN** the theme changes
- **THEN** every dashboard surface built from the `--surface-1/2/3` tokens (cards, rows, hover
  states) SHALL re-theme without any component-level code change, because those utilities resolve
  through `var()` rather than a fixed opacity value

#### Scenario: Public pages are unaffected by the dashboard theme

- **WHEN** an owner has selected `dark` or `light` for the dashboard
- **THEN** the public/marketing landing pages SHALL still render in the podway look, unaffected by
  that preference
