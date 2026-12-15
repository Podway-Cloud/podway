## 1. Money, free size, copy, public-link bug (PR 1)

- [x] 1.1 `nextPodFree` computed server-side for /start, /dashboard/create, /dashboard/pods/new; passed to catalog, wizard and shell
- [x] 1.2 Hide prices on size and app cards, the cost note, card prompts and the "Billing" nav item when `nextPodFree`; show "Free · no card needed"
- [x] 1.3 Default size for a free user = largest size within the allowance; signed-out wizard uses the real allowance (not 64 GB)
- [x] 1.4 Rename "GB free" memory wording so "free" only means no cost
- [x] 1.5 Copy: remove "new requests are reviewed for access"; one consistent Claude-login-lifetime sentence
- [x] 1.6 Signed-out "Any public GitHub project" shows the link step (pass `publicRepo` on /start)
- [x] 1.7 e2e: a new no-card user walks landing → ready and no screen contains "$", "/mo", "card", "Billing"
- [x] 1.9 One free pod: no card + no credit holds one pod (running or suspended); credit counts like a card; the free-for-life pod is a Small; non-payment never suspends the free pod
- [x] 1.8 `PODWAY_ACCOUNT_RAM_GB=2` on web + gateway (owner yes, 2026-10-18; live)

## 2. Pick + Name it (PR 2)

- [x] 2.1 Catalog: nextjs-starter shown as "Start from scratch — A new web app for Claude to build"; plain card copy
- [x] 2.2 Name it screen: name + "Create my pod"; size/agent/control under "More options"; env inputs under the name; Review step removed
- [x] 2.3 One progress indicator; one name per screen across signed-in and signed-out paths
- [x] 2.4 e2e: launch helpers + onboarding/launch/public-project specs updated; first-time path ≤ 7 clicks to the set-up page

## 3. Set up page + Connect component (PR 3)

- [x] 3.1 `ConnectAgent` component (Claude/Codex; first/reconnect): 3 numbered steps, link stays visible + "Opened", existing PasteCodeInput, "Connect Claude"
- [x] 3.2 Team/Enterprise help Dialog (admin-settings button, Copy link, Pro/Max alternative, Anthropic guide)
- [x] 3.3 Set-up page: numbered checklist (build, connect, open in Claude) with time estimates; ready actions in step 3; no overlay over "Open in Claude"
- [x] 3.4 Re-connect page (Claude) and the set-up page's Codex sign-in use `ConnectAgent` (the Codex reconnect wizard keeps its layout: it shows the code's expiry)
- [x] 3.5 e2e: sign-in steps (open → paste → connect), wrong-code paths still pass, Team help opens; phone screenshots reviewed by the owner
