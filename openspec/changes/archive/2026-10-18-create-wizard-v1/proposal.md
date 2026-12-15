## Why

A UX audit of the create flow (42 screens, a brand-new free user, 2026-10-18) found that the first
experience contradicts our own promise and asks a lot of someone who doesn't know what Podway is:

- **A free first-time user is asked for a card.** Next.js Starter defaults to Medium (4 GB); a no-card
  account may use 1 GB, so after sign-in the Review step shows "Charged now $12", "Add a card", and
  Create is blocked. Signed out, the same step says "4 GB of your 64 GB free". The landing page says
  "Your first pod is free. No card needed."
- **Prices everywhere** ($4–$42/mo on every size and app card, "Billing" in the sidebar from day one).
- **Too many screens and words** (~13–15 clicks over ~9 screens; two progress indicators; three names
  for the same step), and **jargon** (vCPU, Reserved compute, agent CLIs, Control: Podway/T3).
- **The Claude sign-in** is a loose block of text and controls, not clear steps; Codex uses a
  different layout.
- **"Any public GitHub project" signed out is a dead end** (the signed-out wizard skips its link step).

## What Changes

1. **One create flow for everyone (V1):** Pick → Name it → Set up → Ready.
   - **Pick:** the catalog in plain words. "Next.js Starter" is shown as "Start from scratch — a new
     web app for Claude to build". No prices on cards for a user whose next pod is free.
   - **Name it:** one field and one button ("Create my pod"); "Free · no card needed" when it is.
     Size and AI agent move under a closed "More options". Signed out, the button leads to Google /
     GitHub sign-in and comes back to the same screen.
   - **Set up (one page, in the cockpit):** three numbered steps, all visible, each with a time
     estimate: (1) Build your pod, (2) Connect your Claude account, (3) Open it in the Claude app.
   - **Ready:** step 3 expands with "Open in Claude" and "See your app"; the welcome tour never covers
     "Open in Claude".
   - Env-specific steps (a GitHub repo, a public link, secrets) appear on the "Name it" screen, under
     the name, only for the envs that need them.
2. **Connect your Claude account — one component** for the set-up page, the re-connect page, and
   Codex: (1) "Open the Claude sign-in page" (stays visible after it is opened, marked "Opened"),
   (2) "Copy the code and paste it here" (today's code field with the paste button, unchanged),
   (3) "Connect Claude". A "Team or Enterprise account? See what to do" link opens a short window
   with the Owner steps (Claude Code admin settings → Remote Control) and a copyable link.
3. **The free first pod is Small (2 GB)** and the no-card memory allowance becomes 2 GB (was 1 GB).
   Free users see no prices, no card prompts, and no "Billing" item until they add a card or ask
   for more than the free pod. "GB free" (memory) is renamed so "free" only ever means no cost.
4. **Copy fixes:** remove "new requests are reviewed for access" (sign-up is open); one consistent
   statement about how long a Claude login lasts; plain words for sizes and agents.
5. **Bug:** the signed-out "Any public GitHub project" path asks for the link.

## Capabilities

### New Capabilities
- None.

### Modified Capabilities
- `launch-config`: one create flow (Pick, Name it, Set up, Ready) for everyone.
- `dashboard`: the the onboarding set-up steps, the Claude/Codex sign-in step, the
  re-connect page, and the Team/Enterprise help.
- `billing`: the no-card free allowance (2 GB) and the rule that a free-pod user sees no prices or
  card prompts.
- `control-plane`: the account RAM cap for no-card accounts (2 GB).
- `environment-spec`: catalog wording for nextjs-starter ("Start from scratch").

## Non-goals

- The cockpit after setup (tabs, Agentic behavior names, Admin/Insights) — a separate pass.
- New environments (e.g. an empty, no-framework pod).
- Changing paid pricing or tier sizes.
- The landing page copy (its "first pod free, no card" promise becomes true; only checked).

## ToS-sensitive surface

- **Claude sign-in (subscription OAuth):** unchanged mechanism — the owner opens Anthropic's own
  sign-in page and pastes the code into their own pod's official Claude Code CLI. Only the layout and
  copy change. The Team/Enterprise window links to Anthropic's admin page and docs; we never sign in
  on the user's behalf.

## Impact

- `apps/web`: launch-configure (wizard), start page (signed-out wizard), pod-cockpit onboarding
  (set-up page, sign-in component, Codex sign-in), reconnect page, size-picker / app-card (price
  visibility), dashboard shell (Billing nav), signin-form copy, catalog env titles.
- `packages/shared/tiers` + env `PODWAY_ACCOUNT_RAM_GB` (1 → 2) on web + gateway; billing/dunning
  free rule.
- e2e: onboarding, launch, public-project, billing paths updated; a "free user sees no money" e2e.
- Ships in 2–3 PRs (copy + money + free size; wizard screens; set-up page + sign-in component).
