## Context

Today the create flow is `launch-configure.tsx` (Basics → [GitHub] → Agents → [Secrets] → Review), rendered
signed-in at `/dashboard/pods/new` and signed-out at `/start`, followed by the cockpit's onboarding steps
(`pod-cockpit.tsx`: creating → login → agent → ready, plus the deeplink walkthrough). Money is decided in
the client from `ram`, `freeBudget`, `hasCard`, `billingEnabled`, `freeOffer`; the server enforces the
RAM budget (`account-limits.ts`, `PODWAY_ACCOUNT_RAM_GB`). The Claude sign-in UI lives inline in the
cockpit; re-connect has its own full-page wizard; Codex has a separate numbered layout.

## Goals / Non-Goals

**Goals:** one predictable flow (Pick → Name it → Set up → Ready) for every user; no money in sight for a
free first pod; one sign-in component; plain copy; fewer clicks (target ≤ 7 from landing to "Open in
Claude", excluding Anthropic's own sign-in page).

**Non-Goals:** see proposal (cockpit after setup, new envs, pricing).

## Decisions

1. **Keep the server rules; change what the client shows.** One derived flag, `nextPodFree` (no card,
   billing on, the chosen size fits the no-card allowance or a free offer), drives every money surface:
   size/app prices, cost note, card prompts, the "Billing" nav item. Computed once on the server for the
   page and passed down, so the catalog, the wizard and the shell agree. The budget check stays the
   trust boundary.
2. **Free first pod = Small:** set `PODWAY_ACCOUNT_RAM_GB=2` on web + gateway (a Fly secret, owner's
   call 2026-10-18), and make the wizard's default size for a free user = the largest size that fits
   the allowance (Small). The `email-*` campaign pass becomes redundant; keep the code path (harmless).
3. **Name it = the old Basics step, reduced.** The name field and "Create my pod" are the screen;
   size + agent + (T3 control) move into a `<details>`-style "More options" built from the existing
   SizePicker / agent picker. Env-specific inputs (GitHub repo picker, public link, required secrets)
   render under the name. The Review step is removed; its useful facts (free/price) sit next to the
   button. Signed out, the same component posts to sign-in with the draft kept (today's mechanism).
4. **Set up page = the cockpit onboarding, re-laid out** as a numbered checklist (reuse the provisioning
   stage data for step 1; the sign-in component for step 2; the ready actions for step 3). The
   deeplink walkthrough's step that covers "Open in Claude" on phones is dropped; its copy merges into
   step 3.
5. **One `ConnectAgent` component** with props for agent (claude | codex) and mode (first | reconnect),
   reused by the set-up page and the re-connect page. It keeps `PasteCodeInput` as is (paste button),
   the rejected-code logic (#472/#474/#475), and adds the Team/Enterprise help window (a `Dialog`).
6. **Copy:** a single string table for the flow (`lib/create-copy.ts`) so screens use the same words.

## Risks / Trade-offs

- **Cost:** a free Small per new account (~$7/mo each at list price; the box overcommits, so less in
  practice). Mitigated by the existing one-pod-per-no-card-account budget and the 60-day idle suspend
  for free offers (could extend to the free pod later).
- **Bigger diff in the cockpit**, which is busy code. Split into PRs: (1) money + free size + copy +
  public-link bug (small, ships alone); (2) Name it screen + catalog copy; (3) set-up page + sign-in
  component + reconnect + Codex. Each behind e2e.
- **Existing e2e** assert the old step names and Review screen; they are updated in the same PRs.
- **Self-host:** no billing, so `nextPodFree` is false and the flow shows no money anyway; the Name it /
  Set up layout applies to both editions (verify with `editionOss()`).
