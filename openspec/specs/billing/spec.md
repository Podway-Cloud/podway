# billing Specification

## Purpose

The cloud edition bills each pod at a flat monthly price (by size), grants free signup + referral
credit, and charges a saved card only once that credit runs out. This capability covers what the
owner SEES and CONTROLS about their billing: the billing page (a tabbed Overview / Invoices / Payment
method / Referral layout), card management, invoice history, credit visibility, referral status, and
the cost shown at pod-create time. Stripe is the system of record for cards, invoices, and the
customer balance; our `billing_accounts` / `credit_grants` tables mirror the has-card flag and the
credit ledger for fast reads. Billing is cloud-only and every surface degrades gracefully when Stripe
is not configured.

## Requirements

### Requirement: The billing page is a tabbed layout

The billing page SHALL present its content as four tabs — Overview, Invoices, Payment method, and
Referral — using the app's canonical tab component (the same `Tabs`/`TabsList`/`TabsTrigger`/
`TabsContent` primitive and line-variant styling the pod cockpit uses), so the tab strip looks and
behaves identically to the cockpit's. The page SHALL be a server component that fetches billing state
and passes it to a client tab view. The page SHALL be cloud-only and SHALL `notFound()` in the
self-host edition.

#### Scenario: Owner opens the billing page on cloud

- **WHEN** an approved owner opens `/dashboard/billing` on the cloud edition
- **THEN** a tabbed page renders with Overview, Invoices, Payment method, and Referral tabs, Overview
  selected first

#### Scenario: Self-host has no billing page

- **WHEN** the self-host edition serves `/dashboard/billing`
- **THEN** the route SHALL return not-found (no per-pod billing exists there)

### Requirement: Every billing surface degrades when Stripe is not configured

When Stripe is not configured (no active-mode secret key, i.e. `getBillingSummary()` returns null),
no billing surface SHALL throw or call Stripe. Each tab and the create-time cost card SHALL show a
"coming soon"/placeholder state, while surfaces backed by real non-Stripe data (the per-size monthly
pod costs) SHALL still render truthfully.

#### Scenario: Billing is off

- **WHEN** the billing page or the create Review step renders with Stripe unconfigured
- **THEN** the pod cost list still shows real per-size prices, and the Payment method, Invoices,
  Referral, and credit-history sections show placeholder copy with no card/invoice/Stripe read

### Requirement: Mock-charges mode takes no money and penalizes no one

One switch, `PODWAY_BILLING_MOCK_CHARGES=1` (default OFF in code; set on prod as a Fly secret on BOTH
podway-web and podway-gateway since 2026-12-14, while the Stripe account awaits verification), SHALL
stop every path that takes money and every non-payment penalty, at two chokepoints:
`BillingService.syncSubscription` (the only path that creates/changes the Stripe subscription, i.e.
every invoice, renewal and proration) makes NO Stripe call and logs `billing_mock_charge` with the owner
id and the would-be monthly cents; `DunningService.evaluateOwner` (behind the sweep, `advance`, and the
`invoice.payment_failed` webhook) reports every account as not delinquent, so no grace clock opens, no
reminder email is sent, nothing is suspended, and an open delinquency resolves (resuming the pods it
suspended). Credit grants are unchanged; credit is not consumed because no invoice is created. Nobody can
save a card while Stripe limits the account (its card form does not load), so the same switch SHALL replace every
"Add card" / "Update card" action (create flow, `/start`, Billing) with "Card payments are paused for now." (plus
"Your free pod keeps working." where the account has one), and `startAddCard` SHALL refuse with that text.
Beside the text a signed-in account SHALL get a "Tell me when cards work" button: the press stores when and what
for (`billing_accounts.card_wait_at` / `card_wait_for`, first ask kept), then the page says "Done. We'll email you
when cards work." `/admin/billing` SHALL show how many wait, what for, and who. The email is sent by hand. A subscription that already exists in Stripe is left untouched (not cancelled).
Self-host is unaffected: OSS has no billing (no Stripe key, no dunning sweep).

#### Scenario: Mock on

- **WHEN** a carded owner launches a pod, or an account with no working payment is swept past the grace period
- **THEN** no Stripe subscription call is made, the would-be charge is logged, no reminder email is
  sent, and no pod is suspended

#### Scenario: A visitor or owner needs a card while mock is on

- **WHEN** an account without a card picks a paid size, already uses its free pod, or opens Payment method
- **THEN** it sees "Card payments are paused for now." and no Add card button, and a free pod still launches

#### Scenario: Mock off

- **WHEN** the switch is unset
- **THEN** subscriptions and the non-payment safety net behave exactly as before

### Requirement: A stale Stripe customer never crashes billing

A stored Stripe customer id can become invalid — most commonly a customer created in TEST mode being
used after the LIVE flip, which Stripe answers with `No such customer` (`resource_missing`). No
billing surface SHALL crash on this: every customer-scoped read (invoices, payment method, next
charge) SHALL treat a `resource_missing` as "no customer" and render the empty/add-a-card state, and
the platform SHALL forget the stale id so the next add-card creates a fresh customer in the current
mode. `ensureCustomer` SHALL recreate when the stored customer is genuinely missing, but SHALL keep
the stored id on any other (transient) error rather than orphan a live customer. When it RE-CREATES a
customer, the owner's already-granted ledger credit SHALL be re-applied onto the fresh customer's
balance (the grant was pushed to the old customer) so a test→live cutover does not strand it.

#### Scenario: Test-mode customer after the live flip

- **WHEN** the billing page loads for an account whose stored Stripe customer was created in test mode
  and the app is now in live mode
- **THEN** the page SHALL render the add-a-card state (no crash), the stale id SHALL be forgotten, and
  a subsequent add-card SHALL create a fresh live customer

### Requirement: Overview shows spend, credit, and next charge

The Overview tab SHALL show three compact tiles — the real monthly total for the owner's current
pods, the remaining credit (credit ledger balance / 100), and the next charge (its date from the
Stripe subscription's current period end, with an estimated amount after credit) — followed by the
per-pod monthly line items with a total, and a credit-history list of the owner's grants (signup +
referral) read from the `credit_grants` ledger. When the next-charge date cannot be read from Stripe,
the tile SHALL fall back to a friendly "when credit runs out" rather than showing a wrong date.
The account's free pod (the one billing never charges for, chosen by the same rule as the subscription:
control-plane `accountFreePodId`) SHALL read "Free" at $0 and SHALL NOT count toward the monthly total.

#### Scenario: The free pod reads Free

- **WHEN** an owner whose account has a free pod (an offer or early access) opens Overview
- **THEN** that pod's line reads "Free" instead of its list price, and the total excludes it

#### Scenario: Owner with credit and pods

- **WHEN** an owner with free credit and running pods opens Overview
- **THEN** the tiles show this-month total, credit left, and an estimated next charge; the pod list
  and total are shown; and the credit-history list shows each grant with its date and amount

### Requirement: Invoices link the receipt and show the amount paid

The Invoices tab SHALL list the owner's recent Stripe invoices, each linking to its hosted Stripe
receipt (`hosted_invoice_url`) when present, and SHALL display the amount actually PAID
(`amount_paid`, i.e. after credit) with the invoice status — not the pre-credit amount due.

#### Scenario: An invoice with credit applied

- **WHEN** an invoice was covered partly by credit
- **THEN** the row shows the amount paid (not the amount due) and links to the Stripe receipt

### Requirement: Owner can view, replace, and remove their card

The Payment method tab SHALL show the default card's brand, last four digits, and expiry (read from
Stripe), with actions to replace the card (the existing add-card SetupIntent flow, which primes
Stripe Link with the owner's email so a returning Link member can pay in one tap) and to remove it.
Removing the card SHALL require a confirm (the app's `useConfirm` dialog) and SHALL detach the saved
card(s) from Stripe and clear the has-card mirror. An account with any pod that is not deleted
(gone/destroyed/destroying) SHALL keep a card (owner, 2026-12-14: accounts added a card for the signup credit,
removed it, and kept creating pods on the credit): removing its only card SHALL be refused server-side with
"This is your only card. Add another card first, or delete your pods.", shown under the card; with several
cards only the shown (default) card is removed and the next becomes the default. When no card is on file, the tab SHALL instead
prompt to add one, stating the signup credit the owner gets when they do.

#### Scenario: Card on file

- **WHEN** the owner has a card on file and opens Payment method
- **THEN** the card brand, last4, and expiry are shown with Replace and Remove actions

#### Scenario: Removing the card

- **WHEN** the owner with no pods clicks Remove and confirms
- **THEN** the saved card is detached from Stripe, the has-card flag is cleared, and the tab returns
  to the add-a-card prompt

#### Scenario: The only card can't be removed while pods exist

- **WHEN** an owner with one card and a running or suspended pod clicks Remove and confirms
- **THEN** the card stays, and the tab shows "This is your only card. Add another card first, or delete your pods."

#### Scenario: No card on file

- **WHEN** the owner has no card and opens Payment method
- **THEN** the tab shows an "add a card — get free credit" prompt with the add-card action

#### Scenario: Stripe Link one-click for a returning member

- **WHEN** the owner opens the add-card form and their email belongs to a Stripe Link member
- **THEN** the form SHALL prime Link with that email so the saved card can be used in one tap; a
  non-member SHALL still see the normal card fields (no regression)

### Requirement: Referral tab shows link and status

The Referral tab SHALL show the owner's referral link and a status line derived from real data:
`joined` (accounts whose first-touch `ref` names this owner), `earned` (matured referrer payouts
recorded in `credit_grants` with reason `referral_referrer:<id>`, with the summed amount), and
`pending` (joined minus earned).

#### Scenario: Owner with referrals

- **WHEN** an owner who has referred accounts opens Referral
- **THEN** the referral link is shown along with joined / pending / earned counts (and earned amount)

### Requirement: The create Review step shows cost against credit

On the cloud pod-create flow, when the chosen pod is NOT free, a cost note SHALL show the chosen size's
monthly price, the owner's credit, and the amount charged now (`$0.00` when credit covers the first
month), with a callout that the credit covers roughly N months and the card is billed only when credit
runs out. When the owner has no card on file and the pod is not free, it SHALL instead prompt to add one
to receive the free signup credit. When the pod IS free (within the no-card allowance, or a free-pod
offer), the flow SHALL show only "Free" (or "Free during early access" for a carded
owner's grandfathered free pod) and the button SHALL read "Create my pod". Self-host (no per-pod price)
SHALL NOT show any cost note.

#### Scenario: Creating a pod with covering credit and a card
- **WHEN** an owner with a card and enough credit creates a pod that is not free
- **THEN** the cost note shows the size price, the credit, "Charged now: $0.00", and a callout that the
  credit covers ~N months

#### Scenario: Creating a pod with no card
- **WHEN** an owner with no card chooses a pod above the free allowance
- **THEN** the cost note shows the size price and prompts to add a card to get the free credit

#### Scenario: Creating the free Mini (early access)
- **WHEN** an owner with no card creates a pod within the no-card allowance (one Small in prod since
  2026-10-18 — the scenario keeps its old name)
- **THEN** the flow shows "Free" and no price, credit, or card prompt
- **AND** the self-host landing labels an app card with the create page's exact words, "Free",
  when the app's minimum size fits the early-access free pod (Mini or Small; none once early access ends), and
  "From $<price>/mo" otherwise (QA F02, 2026-11-23); the catalog's app cards on the free path use the same words; it
  shows the banner "During early access, one Small pod is free." (the one shared offer sentence, `FREE_OFFER` in
  apps/web/lib/free-offer.ts; since 2026-12-13 public marketing pages say nothing about a card, neither "no card"
  nor "card required"; the docs and Terms §8 may describe cards for PAID pods only, and SHALL NOT ask for one for
  the free pod while `PODWAY_FREE_POD_NEEDS_CARD_FROM` is unset) and a
  "Start free" main button, and sign-in shows "You're setting up
  <App> — free during early access." when the `next` app fits the visitor's no-card budget

#### Scenario: A carded early-access owner creates their free pod
- **WHEN** an owner with a card on file, whose grandfathered free pod (`freePodGb`) is not yet used, creates a pod
  that fits it
- **THEN** the flow says "Free during early access" (the plain "Free" label is for the no-card path) instead of a price, matching
  billing, which never charges that pod

### Requirement: The free pod needs a card after the cutoff

On cloud, when `PODWAY_FREE_POD_NEEDS_CARD_FROM` (ISO date) is set, an account created at or after it
(`freePodNeedsCard`, packages/shared/src/tiers.ts) SHALL have a no-card RAM budget of 0 (`noCardRamGb`): the
create gate (`accountRamCapGb`) and dunning both use it, so it can create no pod — the free one included —
until a card is on file, and lead passes and free-pod offers do not lift it. Its free pod (`freePodGb`) SHALL
stay free once the card is there. A signed-out visitor counts as a new account (`new Date()`). The create
flow SHALL show such an account its free pod with "Add a card to start your free pod" and under it "It
verifies your account. We won't charge it for your free pod." plus an Add card button (signed out: the same
lines, then sign in), with Create disabled until the card is added. Once the card is saved, the pod being
created SHALL be created by itself (no second tap on Create) and the user lands on its page: saving the card
records a create intent in sessionStorage (`podway:create-after-card:<env>`, honoured once, within 30 minutes),
the wizard's draft holds the name/size/options, and the intent fires once the page shows the card on file. Unset = the
previous no-card budget for everyone. Self-host is unaffected (no billing, unbounded budget).
An account whose claimed offer (`user.free_offer`) is `support-restored` (set by hand after a support request)
is exempt from the cutoff: it may run its free Small (2 GB) with no card, and dunning never bills it. Creator offers
(`creator-*`, claimed by the first account on a creator link) are exempt the same way (owner, 2026-12-13): the
creator's free pod runs with no card. The gate
fails closed: if the account can't be read, cloud refuses the create/wake with a retryable error ("We couldn't
check your account; try again in a minute.") rather than a free budget, and `launchPod` called with no cap
uses a new account's no-card budget (0 past the cutoff), never the old free budget.

Note: `PODWAY_EARLY_ACCESS_ENDED_AT` is a separate knob — once set, accounts created after it get NO free pod
(`earlyAccessFreeGb` = 0), card or not.

#### Scenario: A new account without a card
- **WHEN** the cutoff is set and an account created after it, with no card, opens the create flow
- **THEN** it sees "Add a card to start your free pod", Create is disabled, and the server gate refuses any pod

#### Scenario: The same account adds a card
- **WHEN** it adds a card on the create screen
- **THEN** the Small it was creating is created with no second tap and it lands on the pod's page

#### Scenario: Its free pod is not charged
- **WHEN** it creates a Small with the card on file
- **THEN** the flow says "Free during early access" and billing never charges that pod

### Requirement: A user whose next pod is free sees no money

A cloud user whose next pod is free (no card, within the no-card allowance) SHALL see no credit balance, no
card prompt, and no "Billing" item in the navigation anywhere in the create flow, the catalog, or the set-up
page. They SHALL see "Free" instead of a price line. The one exception is the size picker
under "More options": every size card SHALL show its monthly price, with a "Free" note on the sizes the
allowance covers (QA F15, owner-approved 2026-11-23: a "Free" note with no price read as a trick). Card prompts
and "Billing" SHALL appear only once the user has a card, or when they choose a size or a second pod that the
free allowance does not cover. The "needs more memory than you have left" line SHALL be shown only to a
signed-in account whose running pods use memory, never to a signed-out visitor or an account with nothing
running: they see the size's price line instead (QA F15: a visitor with no account saw both). The word "free" SHALL only ever
mean "no cost" (never "memory left"). The create flow SHALL show a memory amount only when the chosen size does not fit
the account's budget (to say why Create is off), never as routine information. Credit raises the budget but is
not free: a credited account sees prices.

#### Scenario: A first-time user walks the whole flow
- **WHEN** a new no-card user goes from the landing page to a ready pod with the defaults
- **THEN** no screen shows a price line, a card prompt, or "Billing" (the size cards under "More options" show
  their monthly price)

#### Scenario: Choosing a bigger size
- **WHEN** that user opens "More options" and picks a size above the free one
- **THEN** the price and the "Add a card" option appear for that choice

### Requirement: An account with no card and no credit holds one pod

On cloud with billing on, an account with no card and no credit (owner, 2026-10-18) SHALL hold at most ONE
pod, running or suspended — its free pod. Creating another SHALL be refused, server-side in the launch
action, with "Your free pod is in use. Add a card to create more."; the create flow SHALL show the same line
with an "Add a card" action and no "Free" label, and catalog cards SHALL show prices. A pod in `error` or a
deleted pod SHALL NOT count. A card or any credit (signup, referral, admin grant) SHALL lift the rule and
raise the account's RAM budget to the carded budget. Admins, self-host, and billing-off deployments are
exempt.

#### Scenario: A second pod with no card
- **WHEN** a no-card, no-credit owner who already has a pod (even a suspended one) tries to create another
- **THEN** the create is refused with "Your free pod is in use. Add a card to create more."

#### Scenario: Credit instead of a card
- **WHEN** an admin grants credit to a no-card owner who has one pod
- **THEN** that owner may create more pods, paid from the credit

#### Scenario: A failed first pod
- **WHEN** a no-card owner's only pod is in `error` or deleted
- **THEN** they may create a new free pod

### Requirement: One free pod per network

On cloud with billing on (owner, 2026-12-20; one Mac made 4 accounts in 30 minutes), a no-card, no-credit
account's free pod SHALL be refused, server-side in the launch action, when ANOTHER no-card account created a
free pod from the same network in the last 30 days, with "One free pod per person during early access. This
device or network already has one. Contact support if this is a mistake." The network is the visitor
IP Fly reports (`Fly-Client-IP`, falling back to `X-Forwarded-For`), an IPv6 address cut to its /64
(`::ffff:` v4-mapped is the v4 address). An account's networks are the launch request's AND those of its
sign-in sessions (`session.ip_address`; 2026-12-21: a visitor often signs in from one address and launches
from another, so the launch IP alone missed 14 of the first 38): any of them taken refuses, all are recorded. Only a
sha256 of the network peppered with the server secret SHALL be stored (`free_pod_networks`), never the IP,
and it SHALL outlive the account. A card or credit, a `support-restored` or `creator-*` offer, admins, an
unknown IP, self-host and billing-off deployments are exempt; the same account retrying is never refused.
A network (an exact `session.ip_address`, the /64 for IPv6) that MORE THAN 2 accounts signed in from SHALL
be skipped, neither checked nor recorded (owner, 2026-12-21: one shared VPN exit blocked a real user on every
network after another account made a free pod through it); so a farm on one network can get 2 free pods.
Shared networks (offices, carrier NAT) can refuse a second real person; support restores them.

The device SHALL count like a network (owner, 2026-12-24; one phone made 5 accounts, each from a new address):
making a free pod sets a random id in the httpOnly 30-day cookie `podway_device`, and only its peppered sha256 is
stored. The shared-network exemption does not apply to a device. Another browser or cleared cookies pass.

#### Scenario: A second account on the same phone
- **WHEN** a no-card account creates a free pod in a browser that made another account's free pod in the last 30 days
- **THEN** the create is refused, even from a different network

#### Scenario: A second account on the same network
- **WHEN** a no-card account creates its free pod, and within 30 days another no-card account on the same IP tries to create one
- **THEN** the second create is refused with the one-free-pod-per-network message, and nothing is launched

#### Scenario: Signed in from the same network, launched from another
- **WHEN** a no-card account's sign-in session shares a network with another no-card account's free pod, but its launch request comes from a different IP
- **THEN** the create is still refused

#### Scenario: A shared VPN exit does not block
- **WHEN** 3 or more accounts signed in from one network and one of them made a free pod there
- **THEN** that network refuses nobody, and another of those accounts gets its free pod from its own network

#### Scenario: A card lifts it
- **WHEN** an account on that network has a card or credit, or a creator or support-restored offer
- **THEN** its pod is created normally and nothing is recorded for it

#### Scenario: A refused free pod is not offered again in the same tab
- **WHEN** the launch answers with the network, account or held message
- **THEN** the create page shows that message with "Contact support" and "Try again" in place of the Create button, also for
  the next app opened in that tab; "at capacity" keeps the Create button (it can work a minute later)

### Requirement: No free pod for relay emails or new or inactive GitHub logins

On cloud with billing on (owner, 2026-12-20; a bot farm made 24 GitHub accounts on @duck.com relays from
rotating IPs), a no-card, no-credit account's pod SHALL be refused, server-side in the launch action, with
"Free pods aren't available for this account yet. Contact support and we'll help." when its email is on a
privacy-relay or disposable domain (one list, `RELAY_EMAIL_DOMAINS` in `lib/free-pod-network.ts`, matched
case-insensitively including subdomains; it includes freenet.de / freenet-mail.de, a real ISP the farm used, and park.edu (owner, 2026-12-25: one person made 3 accounts there),
accepting that rare real users go through support), or its GitHub login is younger than 7 days, or its GitHub
login has no public activity (0 public repos AND 0 followers; the farm also uses aged logins). The GitHub
login's `created_at`, `public_repos` and `followers` SHALL be read from GitHub's `/user` when a GitHub account
is attached (sign-up or link) and stored on the user (`github_created_at`, `github_public_repos`,
`github_followers`); unknown (older accounts, Google-only, an API failure, logged) is allowed. The exemptions are the same as one-free-pod-per-network, except an unknown IP does not exempt.

A refusal on the free path (this rule, the network rule, a denied account) SHALL be counted in analytics as
`free_pod_refused` with the reason only: no user id, email, IP or person profile, and a retry by the same account
SHALL NOT count again within one server process.

The launch form SHALL report `pod_launch_answered` for every launch answer: environment, whether a pod was made, the
wait in milliseconds, and whether the owner had already left the page.

#### Scenario: A relay email
- **WHEN** a no-card account whose email is `…@duck.com` creates a pod
- **THEN** it is refused with the account message, and nothing is launched

#### Scenario: A new GitHub login
- **WHEN** a no-card account whose GitHub login was created 2 days ago creates a pod
- **THEN** it is refused; at 8 days, or when the age is unknown, it is created

#### Scenario: An aged GitHub login with no public activity
- **WHEN** a no-card account whose 2-month-old GitHub login has 0 public repos and 0 followers creates a pod
- **THEN** it is refused; one repo or one follower, or unknown counts, and it is created

### Requirement: A risky free pod is held for an admin

On cloud with billing on (owner, 2026-12-20), a free-path launch (the same exemptions as one-free-pod-per-network)
that passed the hard refusals above SHALL be scored, server-side in the launch action, as a sum of weighted
signals (one place: `RISK_WEIGHTS` / `RISK_THRESHOLD` in `lib/free-pod-risk.ts`): a generated name (account name
or email local part is letters then 2–4 digits) +2, relay/private mail incl. proton.me +2, GitHub login younger
than 90 days +2, GitHub 0 followers +1, ≥ 2 sign-ups from the same hashed network in 24 h (session IPs, compared
as peppered hashes) +2, ≥ 5 no-card sign-ups in the last hour +1, the farm's favourite apps (uptime-kuma,
open-webui) +1, a wave on one app (≥ 3 other accounts under a day old, not from an offer link, made or were held for
a pod of the same app in the last 2 hours; not the plain workspaces byo-project, public-project, nextjs-starter) +5. The admin page and the alert name the
signals in plain words. At the threshold (5) the pod SHALL NOT be created: the request (env, name, size, agents,
lifecycle, ref — never secrets, an API key or a repo token) is stored as a hold (`free_pod_holds`), the launch
returns "We're checking new accounts by hand right now. Your pod will start once we've had a look — usually
within a few hours." (no card wording), and one ops Telegram alert carries the account, app, score breakdown and
the admin link `/admin/users/<id>`. A repeat launch while held returns the same message without a new alert. On
that admin page an admin approves (the pod is created for the user with the stored request and its network is
recorded) or denies (later free launches are refused with the account message); the decision is claimed
atomically so a double click creates one pod, a failed launch reopens the hold, and an account approved once
is not scored again. The action is `requireAdmin`-gated. Calibrated on prod 13–20 Dec 2026: all 37 farm
accounts held, 20 of 426 other no-card sign-ups (4.7%) would have been.

An account an admin denied SHALL also not start a suspended pod again: Resume answers that we stopped the
account's pods and that the files are kept (2026-12-29: a suspended crypto miner pressed Resume and mined for a
day). Self-host has no such mark.

#### Scenario: A denied account presses Resume
- **WHEN** an owner whose account has a `denied` hold resumes a suspended pod
- **THEN** the pod stays suspended and the owner sees the support address

#### Scenario: A farm-like account
- **WHEN** a no-card account named `emmawhite998` on proton.me, with a 6-week-old GitHub login and 0 followers, creates an Open WebUI pod
- **THEN** no pod is created, it sees the held message, and ops gets one alert with an admin link

#### Scenario: A real-like account
- **WHEN** "Jane Doe" on gmail.com with a 5-year-old GitHub login and followers creates the same pod
- **THEN** it is created

#### Scenario: One app gets a wave of new accounts
- **WHEN** three new accounts made a Stirling PDF pod in the last 2 hours and a fourth new account asks for one
- **THEN** the fourth pod is held for an admin, whatever its network, browser or name

#### Scenario: Admin approves
- **WHEN** an admin approves the hold
- **THEN** the pod is created for the user with the requested name and size, once

### Requirement: The signup-credit figure has a single source of truth

The advertised signup-credit dollar figure and the amount actually granted SHALL derive from one
constant (`SIGNUP_CREDIT_CENTS` in `@podway/shared`), so the marketing figure (`SIGNUP_CREDIT_USD`)
and the control-plane grant cannot drift apart.

#### Scenario: Changing the signup credit

- **WHEN** the shared `SIGNUP_CREDIT_CENTS` value changes
- **THEN** both the granted amount and every advertised "$N free" figure change together

### Requirement: Non-payment suspends only uncovered accounts

The cloud edition SHALL suspend an account's pods for non-payment ONLY when BOTH conditions hold:
the account has no working payment (no card on file, or its latest subscription invoice failed /
is past-due) AND its credit balance cannot cover the amount due (credit is zero, or less than the
monthly cost of its running pods). The credit balance counts credit from every source — signup,
referrals, and admin grants. An account with a working card, or with enough credit to cover its
bill, SHALL NOT be treated as delinquent and SHALL NOT have any pod suspended. Suspension SHALL be
at the level of the delinquent account: a paid or credit-covered account's pods are never affected
by another account's delinquency.

Free Mini during early access (owner, 2026-10-08): a no-card account whose running pods fit within the no-card free
RAM budget (`noCardRamGb`: `PODWAY_ACCOUNT_RAM_GB`, or one Small for an `email-*` campaign lead — those
leads were promised "free while in alpha") owes nothing and SHALL NOT be treated as delinquent — no
reminder, no suspension. Above that budget (a bigger size, or a second pod) the rule above applies.

The free pod is never suspended for non-payment (create-wizard-v1): when an account is suspended for
non-payment, only its owed pods SHALL be suspended; its free pod (a free-pod offer or the early-access
pod) keeps running, because it is not on the bill.

#### Scenario: A delinquent account keeps its free pod
- **WHEN** an account with a free Small and a paid Medium reaches the end of its grace period unpaid
- **THEN** the Medium is suspended and the free Small keeps running

Free-pod offers (owner, 2026-10-08): `FREE_POD_OFFERS` in `@podway/shared` lists offer links — today
`selfhst-insider` (one Small, free for life), `noted-jeremy` and `selfhst-ethan` (partner trials, one pod up
to Medium) — each capped at 100 accounts. A signed-in visit to `/start?ref=<key>` while that offer is
under its cap SHALL mark the account (`user.free_offer`, set once, one offer per account). For such an
account ONE pod up to the offer's size (the biggest that fits) SHALL never be billed — not as a Stripe
subscription item and not in the non-payment rule — with or without a card; other pods follow the normal
rules, and a no-card account may launch up to the offer's size. That free pod MAY be suspended (never
deleted) after 60 days with no client traffic AND no agent turn (an unknown agent signal never counts as
idle); the owner resumes it like any suspended pod. The dashboard SHALL show the offer's label and the
admin page SHALL show claims per offer out of its cap. `selfhst-tile-*` first-touch refs get the same free
Small in alpha as `email-*` leads. Cloud-only. The create screen SHALL open on that free size (the biggest that fits the free budget) for any account
whose free pod slot is unused, carded or not — not on Medium, which showed a free user two warnings
(podway ops, 2026-11-23).

Non-payment suspension SHALL suspend (reversibly), never delete, a pod. This behavior is cloud-only;
under the self-host edition it SHALL NOT run.

#### Scenario: A paid account is never suspended

- **WHEN** an account has a valid card and its subscription invoices are paid
- **THEN** the account SHALL NOT be marked delinquent and none of its pods SHALL be suspended

#### Scenario: Credit covers the bill

- **WHEN** an account has no working card but its credit balance is at least the amount due
- **THEN** the account SHALL NOT be marked delinquent, and if credit later drops below the amount
  due the account SHALL become eligible

#### Scenario: No working payment and credit cannot cover

- **WHEN** an account has no card (or a failed card) AND its credit is less than the amount due
- **THEN** the account SHALL be marked delinquent and enter the grace period

#### Scenario: Admin grant during grace clears delinquency

- **WHEN** a delinquent account receives enough credit (including an admin grant) to cover the bill
- **THEN** the account SHALL no longer be delinquent, and any pod auto-suspended for non-payment
  SHALL be eligible to resume

#### Scenario: Self-host does not run non-payment suspension

- **WHEN** the self-host edition evaluates non-payment
- **THEN** no delinquency SHALL be recorded and no pod SHALL be suspended

### Requirement: A grace period with daily notice precedes suspension

Before suspending, the cloud edition SHALL give a delinquent account a grace period (7 days). On each
of those days it SHALL show a warning on the user's dashboard AND send the user an email asking them
to pay and warning that their pods will be suspended. Only after the account has been continuously
delinquent for the full grace period SHALL its pods be suspended. The daily email SHALL be sent at
most once per day (idempotent across a webhook-triggered start and the sweep). If the account
resolves its delinquency at any point during grace, the clock and warnings SHALL stop.

The sweep SHALL run shortly after the gateway starts and then hourly, so its cadence never depends on
gateway uptime (it ran only after 24 h of uptime and had never fired until 2026-09-29). Each reminder
SHALL state the days left until suspension, counting 7 on day 1 down to 1 on day 7. When the account has
no card on file, the email SHALL say so — never "we could not charge". A SUSPENDED account SHALL stay
delinquent, judged on the amount due when it was suspended, until it adds a card or enough credit; only
then are its pods resumed (its suspended pods no longer count as billable, which made it look paid and
resumed them within the hour). The admin billing overview SHALL show each unpaid account's grace day or
that it is suspended.

#### Scenario: Daily warning during grace

- **WHEN** an account is delinquent on a given day within the grace period
- **THEN** a dashboard warning SHALL be shown and one reminder email SHALL be sent that day

#### Scenario: Suspension only after the full grace period

- **WHEN** an account has been delinquent for fewer than the full grace-period days
- **THEN** its pods SHALL NOT yet be suspended

#### Scenario: The full grace period under the hourly sweep

- **GIVEN** a delinquent account with no card and the sweep running hourly
- **THEN** exactly seven reminders SHALL be sent (7 → 1 days left), then one suspension notice
- **AND** the pods SHALL be suspended exactly seven days after day 1 and SHALL stay suspended

#### Scenario: Resolving during grace stops the clock

- **WHEN** a delinquent account pays or gains enough credit during the grace period
- **THEN** the grace clock SHALL stop and no suspension SHALL occur

### Requirement: Per-app monthly revenue for the app-maker revenue share

When billing adds a pod to a Stripe subscription it SHALL record a `billing_item` pod event with the
subscription item id (Stripe invoice lines carry no pod id, and a removed item can no longer be fetched).
`/admin/revenue?month=YYYY-MM` SHALL show, per app: active pods in the month, paying pods, paid revenue
(each paid invoice line's share of the cash the invoice actually collected — credit-paid and free pods are
$0), and the 30% app-maker share (owner, 2026-10-09). Lines that cannot be matched to a pod SHALL show as
"(unmatched)", never be dropped. Cloud-only.

#### Scenario: A Medium pod paid half by credit
- **WHEN** a $12 invoice line is on an invoice that collected $6 in cash
- **THEN** that pod's app gets $6.00 of paid revenue and a $1.80 share


### Requirement: The free offer is worded one way

Every page that states the free offer (the landings and their banners, Terms §8, the docs billing page, /business,
/agent-computer, /start, app pages, blog posts, FAQs) SHALL say exactly "During early access, one Small pod is
free." (`apps/web/lib/free-offer.ts` `FREE_OFFER`, sized from `EARLY_ACCESS_FREE_SIZE`; owner, 2026-11-23), or the
fragment "One Small pod free during early access" in a headline, CTA or meta description. A page SHALL NOT say
"for life", name another size, or promise "your first app/pod/computer" free. Where resizing is described, it SHALL
match billing: a free pod resized above Small is billed at its new size's full price, and another Small-or-smaller
pod the owner runs then becomes the free one (`freePodId`: the biggest pod that fits is free).

#### Scenario: The same sentence everywhere
- **WHEN** a visitor reads the home pricing text, Terms §8, the docs billing page, /business or /agent-computer
- **THEN** each says "During early access, one Small pod is free." (enforced by `test/free-offer-wording.test.ts`
  and `e2e/landing-offer.spec.ts`)

### Requirement: Early-access accounts keep one free pod for life

An account created during early access SHALL keep ONE free pod for life — a Small (create-wizard-v1,
owner 2026-10-18; it was a Mini, or a Small for an `email-`/`selfhst-tile-` lead) — even after it adds a card: that pod is never a subscription item and never
counted as owed (a bigger claimed offer wins). Early access ends when `PODWAY_EARLY_ACCESS_ENDED_AT` is set;
accounts created before that instant stay grandfathered, accounts created after it do not get the pod.

#### Scenario: A grandfathered account adds a card

- **WHEN** an early-access account with a card runs a Small and a Mini
- **THEN** only the Mini is billed, before and after early access ends

#### Scenario: The free pod grows
- **WHEN** a carded owner resizes their free Small to a Medium
- **THEN** the Medium is billed at its full price (a pod is either free or paid; no partial discount)
