# app-pages Specification

## Purpose
Public marketing URLs outside the landing. The first per-app hosting pages (`/apps`, `/apps/<slug>`) and the
Upgrade Radar (`/radar` + its private ingest) were built 2026-10-07 and REMOVED 2026-10-08 by the owner
(not original enough; the app pages were ~90% identical; the radar idea was overloaded). Per-app pages came
back 2026-11-15 as `/host/<slug>`, each with its own content and a real screenshot, and were rebuilt the same day
as v2 (a 6-shot gallery of our own pod screenshots, honest limits, hosting said once). Cloud only. Layout
rules: `docs/runbooks/app-pages.md`; copy rules (research, length, structure, voice, claims): `docs/runbooks/content-rulebook.md`.
## Requirements
### Requirement: Per-app hosting pages

`/host/<slug>` SHALL exist, statically rendered, for exactly the apps in `HOST_APPS` (`apps/web/lib/host-pages.ts`):
`listmonk`, `vaultwarden`, `paperless-ngx`, `open-webui`, `librechat`, `anythingllm`, `openclaw`, `hermes-agent`, `uptime-kuma`,
`checkmate`, `kroki`, `password-pusher`, `headscale`. Any other slug SHALL 404, and in the self-host edition every
`/host/*` SHALL 404 (no public marketing surface). Each page (v2) SHALL show, in order: the header (logo, Apps,
Pricing, theme toggle, Sign in); a centered hero with the app icon, the H1 "Host <App> on Podway" (a domain is optional, so it is not the headline promise), a
one-line sub (what it is, what it replaces), a "Start my <App>" button linking to `/start?app=<slug>` and
"First pod free · more pods from $<price of the env's minSize>/month"; a GALLERY of exactly 6 captioned
screenshots in a browser frame, all taken by us on a scratch pod with demo data (thumbnail strip on desktop,
swipe carousel with dots on a phone; every image and caption in the HTML); a facts line (license, source on
GitHub, the version new pods start on — equal to the env's image pin — and, when GitHub answers, the latest
STABLE release (not a draft or pre-release, a plain version tag) with its date and "as of <render date>",
cached 6 h); "Why people pick it" (concrete reasons, sourced quotes/numbers linked); "Know before you choose"
(an amber box of honest limits, incl. Podway-specific ones); "Pick something else if" (alternatives);
"Before you start"; ONE "How Podway runs it" box (own machine + HTTPS + optional domain; nightly backups, 7
daily + 4 weekly, restores done by Podway; a health check every 5 minutes with restart + email; safe weekly
updates on the stable version with a snapshot and rollback, betas skipped, major versions never automatic)
plus the optional AI admin line (own Claude Pro/Max or Codex plan), worded per app (`aiLine`): what the admin does
for THAT app, true to its podway.yaml kickoff, and different on every page;
an FAQ that repeats none of the above, with at least three app-specific answers, ending with the site-wide
"Do I need a Claude plan?" answer (`lib/claude-plan-faq.ts`, the same text on home, /business and
/agent-computer: apps run without one; Claude Code pods need one); and "Goes well with" links.
Hosting is said only in that box. On a phone the order is the same and a sticky bottom bar repeats "Start my
<App> — free" (it sits above the cookie banner while that is shown, never under it). The page follows the
landing theme (light by default, dark via the toggle). Each page SHALL have its own title, meta description
("<App> Hosting with Backups and Updates | Podway", ≤ 60 chars) and canonical URL, OG/Twitter image = the first gallery shot, and JSON-LD with a SoftwareApplication (offers:
Podway hosting, first pod 0 USD, then from the minSize price per month; license; the gallery images), a
BreadcrumbList (Podway › Apps › <App>) and an FAQPage matching the published answers — never an
aggregateRating. Each page SHALL carry 150+ words unique to that app. The pages SHALL be listed in the
sitemap. Every fact SHALL be verified (source link, repo, or a real scratch pod) and noted by the claim in
code. App-specific Podway facts: the Vaultwarden page SHALL say that sign-ups are off on a new pod and give the
owner's invite steps (ADMIN_TOKEN from the Secrets tab → /admin → invite your own email → Create account) and
that the Bitwarden phone apps and extensions need a public address (own domain); the Paperless-ngx page SHALL
say Word/Excel files are not converted (pods have no Tika/Gotenberg) and that its v3 AI is off by default and
needs the owner's own model API key; the Open WebUI page SHALL say the admin is `admin@localhost` with the
password in the Secrets tab and sign-ups off, that model usage is billed by the owner's own provider (OpenRouter
or another OpenAI-compatible API), that the pod runs no local models (no GPU, Ollama off), and that the
"Open WebUI" branding stays (its license); the LibreChat page SHALL say the admin is `admin@example.com` with the
password in the Secrets tab and sign-ups off, that file chat (RAG) is not installed (it needs a Medium pod), and
that a key added in the chat expires after 12 hours unless set to "never"; the AnythingLLM page SHALL say it opens
with a password in single-user mode (password in the Secrets tab), that multi-user mode cannot be turned off, and
give our measured embedding times. The Uptime Kuma page SHALL say the admin is `admin` with the password in the
Secrets tab (created before the setup page can serve), that it has one login (GitHub #128), and that a public status page or a push
check called from another machine needs the pod's address made public; the Checkmate page SHALL say the super admin is `admin@example.com` with the password in the
Secrets tab and that others join only by invite, that colleagues and a status page need the pod's address made public, that server stats need the Capture agent on each server, that page speed needs
the owner's own Google PageSpeed key, and that email alerts and invite emails need the owner's own SMTP account (an invite link
works without it); the Kroki page SHALL say it has no login so it stays private to the owner until made public, that Mermaid
(and diagrams.net) is not installed (Mermaid needs a Medium pod), and that diagrams cannot read files or fetch links (secure
mode); the Password Pusher page SHALL say only the signed-in owner creates pushes (sign-ups off), that opening a push link needs
no account but the pod's address must be public for recipients to reach it, and that chat link previews can use up a view
(the 1-click retrieval step avoids it); the Hermes Agent page SHALL say it is for one person and
opens only for its owner, that "Make public" or an own domain leaves only the password in front of it (advised against), that the sign-in is `admin` with the password in the Secrets tab, that a model key is needed and billed by its
provider, that Telegram answers only the owner's account, that a Claude Pro plan does not work as its model, and that app links such as
Gmail run through Nous Research. For an app that flags every GitHub release pre-release (LibreChat,
`plainTagIsStable`), the facts line counts a plain `vX.Y.Z` tag as its latest stable release. A page MAY end "Before you start" with links to how-to posts
(`guides`). Copy SHALL read easily on a phone: plain words, short one-idea
sentences, and a 2–4 word explanation of a technical term (CSV, SQL, SMTP, OCR, API key, HTTPS, snapshot) on
its first use in the page text. Requirements go in "Before you start" and consequences in "Know before you
choose", without repeating each other. The OpenClaw page is the exception to the v2 middle: it ships the
owner-approved copy word for word (2026-11-17) as its own sections (`intro` + `sections`: "What you need", "Is it
safe?", "What does it cost?" with the price from the env's minSize, "Why run it on Podway" ending in a "Start your
OpenClaw" link), shown instead of the why/limits/alternatives/before lists and the "How Podway runs it" box; the
hero, gallery, facts line, FAQ and JSON-LD stay as above, and "Goes well with" is left out when it has no links; its `guides` follow the sections under a "Guides" heading.
The Headscale page uses the same section layout for GTM's prose copy (owner rule: paragraphs, not lists of facts):
six sections ending in "How Podway runs it" with a "Start my Headscale" link, one two-column comparison table
("Headscale or something else?"), and its sources as inline links. Its updates sentence states the one-minor-
at-a-time rule (`UPGRADE_MINOR_STEP`, control-plane "Smart updates"): patches of the running version first, then
one version at a time with a snapshot before every step, big new versions waiting for the owner. Section text
supports `code`, `[label](https://…)` links (opening in a new tab) and `**bold**`; structured data and word
counts use the text without those marks.

#### Scenario: A visitor opens an app page
- **WHEN** a visitor opens /host/listmonk
- **THEN** they see "Host Listmonk on Podway", a "Start my Listmonk" button to /start?app=listmonk,
  a 6-shot captioned gallery of Listmonk on a Podway pod, its honest limits, and Listmonk-specific FAQ answers

#### Scenario: An unknown app
- **WHEN** a visitor opens /host/umami (no page yet)
- **THEN** they get a 404

### Requirement: Blog posts

`/blog/<slug>` SHALL render each post in `apps/web/lib/blog.ts` (cloud marketing; listed in the sitemap with
lastmod = `updated` or the post date). Every post SHALL show the meta line "Itzhak, founder of Podway · <date> ·
<n> min read" (n = body words / 230, rounded up) and carry the byline as the BlogPosting JSON-LD author (Person).
A post MAY set `updated` (shown as "Updated <date>" and
used as dateModified), `testedOn` (a one-line mono note above the body, only for a real test naming the app, version and
date), `stats` (up to 4 key numbers in a grid under the meta line, each stated in the body), inline screenshots (`![alt](src "caption")` → a figure with alt text and caption), and `faqs` (a
visible FAQ after the body, rendering the same inline markdown as the body, plus matching FAQPage JSON-LD as
plain text). The body renders `*italic*`, and a code fence nested under a list item renders dedented. A post whose `## <n>. ` headings are steps SHALL
also emit HowTo JSON-LD built from those steps, with table rows kept as "Field: Value." text.

Design B (owner pick 2026-11-29): /blog and every post render inside the landing theme root (white by default,
the landing theme toggle and `LANDING_THEME_SCRIPT`, landing header and footer). A post is a 700 px article
column plus a sticky 240 px right rail, gap 64, max 1100; under 900 px one column and no rail. Every `## `
heading gets an anchor id; the rail lists them ("On this page", plus FAQ) with the section being read marked
`aria-current`, then the post's next-step button. Body and muted text pass WCAG AA in both themes.

Every post SHALL lead to ONE next step (owner + GTM, 2026-12-06: 206 Google landings, 0 clicks to /start or
/agent-computer): a compact block (bold title line, a short fix, one button) at the end of the post, and, on a post
where an always-on computer is the fix, the same block right after the answer paragraph (the body's first block,
or before the `## ` heading `nextStep.before` names); `nextStep.noTop` posts (low fit: trusted devices, the Team
plan toggle, app posts) show the end block only. The rail button uses the same step. A post's own `nextStep` wins;
otherwise `nextStepFor` falls back, end only: a post about a /host app (its `cta` href or a tag names it) → its `cta`
button(s) as before, else that app's `/host/<app>` page, with the app's AI-admin line; any other post (Claude Code)
→ `/agent-computer`. A block with `offer` shows "<FREE_OFFER> You bring your Claude plan." under its
"Create my free pod" (/agent-computer) button. Every next-step link carries `ref=blog-<slug>` (first-touch
attribution) unless it has a ref already, is a real page load (a plain `<a>`, so proxy.ts stores that ref; a
client-side link dropped it), and every click sends the PostHog event `blog_cta_click`
`{slug, position: top|bottom|rail, target: start|agent-computer|host}` (test/blog-cta.test.ts, e2e/blog.spec.ts).

Every blog post and docs page SHALL route by topic (owner, 2026-12-07): a page about self-hosting an app (tag
`self-host`; docs: hosting-an-app) links only into the self-host funnel (`/` — the self-host landing —, `/selfhost`,
`/host/<app>`, `/start?app=<app>`); a page about the agent computer (tag `claude`/`claude-code`; docs: working with
your AI, Codex, scheduled jobs, pod-to-pod) links only to `/agent-computer`, `/business` or
`/start?app=byo-project`. A bare `/start` (the mixed catalog) is wrong for both. Its next step, second button and
inline product links are all checked; neutral docs (billing, reference, core concepts…) are exempt, and a new docs
page must be classified (test/cta-routing.test.ts).

#### Scenario: A post's next step after the answer and at the end
- **WHEN** a visitor opens /blog/claude-code-login-headless-server and taps "Create my free pod" in the box under
  the bolded answer
- **THEN** the box sits right after the answer paragraph, the same block ends the post, both link
  /agent-computer?ref=blog-claude-code-login-headless-server, and the tap sends `blog_cta_click`
  `{position: "top", target: "agent-computer"}` and stores `blog-claude-code-login-headless-server` as first-touch ref

#### Scenario: A low-fit post
- **WHEN** a visitor opens /blog/open-webui-web-search
- **THEN** there is no box after the answer, and the post ends on "Start Open WebUI" linking
  /host/open-webui?ref=blog-open-webui-web-search

#### Scenario: Post images and the link-preview card
- **WHEN** a visitor opens /blog/remote-control-environments-not-available, or a crawler reads its metadata
- **THEN** the page shows its screenshots as figures with captions, every referenced image exists and has alt
  text (test/blog-body.test.ts), and og:image points at /blog/remote-control-environments-not-available/opengraph-image,
  a 1200x630 PNG with the post title

#### Scenario: The Open WebUI how-to
- **WHEN** a visitor opens /blog/open-webui-openrouter
- **THEN** they see "Updated November 16, 2026", the byline, a "Tested on Open WebUI 0.13.3" box, five
  numbered steps with screenshots, a link to /host/open-webui, and an FAQ; the page carries BlogPosting,
  BreadcrumbList, HowTo and FAQPage JSON-LD

#### Scenario: The Open WebUI error guide
- **WHEN** a visitor opens /blog/open-webui-openrouter-provider-returned-error
- **THEN** they see the "Tested on Open WebUI 0.13.3" box, the exact error strings as headings, and a link to
  /host/open-webui; the setup guide and the /host/open-webui "Before you start" list (an app's `guides`)
  both link to it

#### Scenario: A comparison post
- **WHEN** a visitor opens /blog/open-webui-vs-librechat
- **THEN** they see the owner-approved text word for word (updated 2026-11-18): a bolded verdict first, then a
  small-team situation walked through, with our screenshots beside the paragraphs they illustrate; no FAQ and no
  "Tested on" box (a decision guide, not a test report); the next step links /host/open-webui and
  /host/librechat (`cta.alt` adds the second page); both host pages list the post in their `guides`

#### Scenario: The Open WebUI vs AnythingLLM comparison
- **WHEN** a visitor opens /blog/open-webui-vs-anythingllm
- **THEN** they see the owner-approved text word for word (updated 2026-11-18): a bolded verdict first, then
  "my pick and when I'd change my mind", no FAQ and no "Tested on" box; the next step links
  /host/open-webui and /host/anythingllm, and both host pages list the post in their `guides`

#### Scenario: How to add a trusted device in Claude
- **WHEN** a visitor opens /blog/claude-trusted-devices
- **THEN** they see the owner-approved text word for word: a bolded answer first, three sections headed by the
  questions that confuse people, the "not enrolled" message image (labelled an example) in the first and the
  `claude auth login` image in the one about the computer running Claude Code; no FAQ, and its own next step at
  the end only

#### Scenario: The 2026-11-18 decision posts
- **WHEN** a visitor opens /blog/openclaw-vs-hermes or /blog/librechat-vs-anythingllm
- **THEN** they see the owner-approved text, a bolded verdict first, our own screenshots with a
  caption (no Hermes images), no FAQ and no "Tested on" box; the call to action links /start?app=openclaw and
  /start?app=hermes-agent (the first post also links /host/hermes-agent, since Hermes is on Podway from 2026-12-30), or /start?app=librechat and /start?app=anythingllm; /host/openclaw lists the first post under
  "Guides", and /host/librechat and /host/anythingllm list the second in their `guides`

#### Scenario: A removed or merged post
- **WHEN** a visitor opens /blog/claude-code-on-a-server, /blog/claude-scheduled-task-skipped-laptop-sleep,
  /blog/run-claude-code-in-the-cloud or /blog/reach-your-coding-agent-from-your-phone (removed 2026-11-17)
- **THEN** they are redirected (301) to, in order, /blog/claude-code-vps-tmux-vs-podway,
  /blog/claude-code-scheduled-tasks-overnight, /blog/claude-code-cloud-sessions-vs-always-on-computer and
  /blog/approve-claude-code-permissions-from-phone; the sitemap no longer lists the removed slugs

### Requirement: Old app-page links

`/apps/<slug>` SHALL permanently redirect (301) to `/host/<slug>` for the slugs that have a hosting page.
Every other `/apps/<slug>`, and `/apps`, SHALL temporarily redirect (307) to the landing's app list
(`/#apps`). `/radar` SHALL temporarily redirect to `/`. `POST /api/radar/ingest` SHALL NOT exist.

#### Scenario: An old link to an app with a page
- **WHEN** a visitor opens /apps/vaultwarden
- **THEN** they are redirected (301) to /host/vaultwarden

#### Scenario: An old link to an app without a page
- **WHEN** a visitor opens /apps/umami
- **THEN** they land on /#apps

### Requirement: No standalone /pricing page

The old dev-pod `/pricing` page SHALL NOT exist; `/pricing` SHALL permanently redirect to the landing's
pricing section (`/#pricing`) so old links still land on current prices.

#### Scenario: An old /pricing link
- **WHEN** a visitor opens /pricing
- **THEN** they are redirected (308) to /#pricing

### Requirement: Competitor comparison pages

`/compare/pikapods` SHALL render a cloud-only (404 on self-host) comparison in the blog's look and body
renderer: the bolded answer first, a two-column table whose Podway app count and Small-size count come from
the live catalog (non-hidden `kind: app` envs), a sources line, and a "Start free with the same app" CTA into
`/start`. It is in the sitemap. It SHALL NOT name Podway's infrastructure provider.

#### Scenario: The table follows the catalog
- **WHEN** an app is hidden or added
- **THEN** the page's "N apps" and "$7 for M of the N apps" change with it, without a copy edit

`/compare/beam` SHALL render the same way (shared `CompareArticle` renderer, cloud-only, in the sitemap): the
owner-approved Beam text (GTM's final rewrite, 2026-12-06): a plain answer paragraph, sections with numbered
setup steps (6 on Beam, 3 on Podway), a 5-row table with no GPU or compliance row whose Podway price comes from
`POD_TIERS` (Medium, Mini), the shared free-offer sentence, a "Which one I'd pick" paragraph instead of a Pick Beam /
Pick Podway pair, sources linked inline (no end sources line; `sources` is optional in `CompareArticle`, and
PikaPods keeps its line), and a "Start free" CTA into `/start?ref=compare-beam`. The Claude Code cloud-sessions post and the /agent-computer
FAQ "Read:" line link to it.

#### Scenario: The Beam price follows the tiers
- **WHEN** the Medium or Mini monthly price changes in `POD_TIERS`
- **THEN** the Beam table's Podway price changes with it, without a copy edit
