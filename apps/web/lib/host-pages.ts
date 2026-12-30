import { POD_TIERS, type PodSize } from "@podway/shared/tiers";
import { CLAUDE_PLAN_FAQ } from "./claude-plan-faq";

/**
 * Per-app hosting pages (/host/<slug>), v2 — openspec/specs/app-pages, rulebook docs/runbooks/app-pages.md.
 * Copy from the GTM v2 spec (owner-approved 2026-11-15). Every fact is checked: app facts against the linked
 * source, Podway facts against the repo, and app behaviour on a real scratch pod (2026-11-15) — see the comment
 * by each claim. Podway claims allowed site-wide: nightly backups (7 daily + 4 weekly, restores done by Podway),
 * a health check every 5 minutes with restart + email, and a weekly SAFE app update with a snapshot and rollback
 * that skips pre-releases and never applies a new major (control-plane spec: Automatic app updates). Big
 * upgrades and fixing problems are the OPTIONAL AI admin, on the user's own Claude or Codex plan.
 */

export const HOST_BASE = "https://podway.io";

/** Every gallery image is a 1600×950 WebP from a scratch pod with demo data. */
export const SHOT_W = 1600;
export const SHOT_H = 950;

export interface HostFaq {
  q: string;
  a: string;
}

export interface HostPoint {
  title: string;
  body: string;
  source?: { label: string; href: string };
}

/** A free-form section, for a page whose owner-approved copy does not follow the v2 layout (OpenClaw).
 * Each block is a paragraph (string), a bullet list (string[]) or a table; `code` in backticks renders as code,
 * [label](https://…) as a link and **text** as bold. */
/** A two-column comparison table in a free-form section; cells take the same inline marks as a paragraph. */
export interface HostTable {
  head: [string, string];
  rows: [string, string][];
}

export interface HostSection {
  heading: string;
  blocks: (string | string[] | HostTable)[];
  /** A closing link to the create flow, with this label. */
  cta?: string;
}

export interface HostApp {
  slug: string; // the env name, also /start?app=
  name: string;
  /** Short name for the CTA ("Start my Paperless-ngx"). */
  ctaName: string;
  logo: string;
  /** The address shown in the browser frame's bar. */
  frameHost: string;
  minSize: PodSize;
  title: string;
  description: string;
  sub: string;
  /** schema.org applicationCategory. */
  category: string;
  license: string;
  sourceUrl: string;
  /** The image tag a new pod starts on — must equal the env's setup pin (a unit test checks it). */
  version: string;
  /** The app flags every release pre-release on GitHub (LibreChat): a plain vX.Y.Z tag is its stable release,
   * as for the weekly update (app.manifest APP_PLAIN_TAG_IS_STABLE). */
  plainTagIsStable?: boolean;
  /** An example of a major version that waits for the owner, if one is out or in beta. */
  majorExample?: string;
  galleryNote?: string;
  gallery: { src: string; caption: string; alt: string }[];
  why: HostPoint[];
  limits: HostPoint[];
  alternatives: { when: string; pick: string }[];
  before: string[];
  /** How-to posts, linked as the last "Before you start" items. */
  guides?: { label: string; href: string }[];
  faqs: HostFaq[];
  /** What the OPTIONAL AI admin (the owner's own Claude or Codex plan) does for this app, true to its podway.yaml
   * kickoff; shown after "Optional: connect your own Claude Pro/Max or Codex plan." in the How Podway runs it box. */
  aiLine?: string;
  /** The app pod's first-minute screen (cockpit): the one in-app action that makes the app useful, true to the
   * app and its podway.yaml kickoff. The AI admin's jobs for that screen live in lib/app-jobs.ts. */
  firstStep?: { title: string; how: string };
  related: { name: string; href: string; note: string }[];
  /** Owner-approved copy in its own sections: shown instead of why/limits/alternatives/before and the
   * "How Podway runs it" box (the copy says the hosting part itself). Paragraphs under the sub come first. */
  intro?: string[];
  sections?: HostSection[];
}

/** OpenClaw's env minSize (environments/openclaw/podway.yaml); its page quotes this size's price. */
const OPENCLAW_SIZE: PodSize = "s";

const shot = (slug: string, file: string, caption: string, alt: string) => ({ src: `/host/${slug}/${file}.webp`, caption, alt });

export const HOST_APPS: readonly HostApp[] = [
  {
    slug: "listmonk",
    name: "Listmonk",
    ctaName: "Listmonk",
    logo: "/selfhost-apps/listmonk.svg",
    frameHost: "news.yourdomain.com",
    minSize: "mini",
    title: "Listmonk Hosting with Backups and Updates | Podway",
    description:
      "Listmonk is an open-source newsletter tool with no per-subscriber fee. You connect your own email service. Host it on Podway; one Small pod free during early access.",
    sub: "A newsletter and mailing list tool you run yourself, instead of Mailchimp or Sendy.",
    category: "BusinessApplication",
    license: "AGPL-3.0",
    sourceUrl: "https://github.com/knadh/listmonk",
    version: "v6.2.0",
    // GitHub 2026-11-15: v7.0.0-beta.2 is out (a beta tag, not flagged pre-release — the updater skips it).
    majorExample: "v7",
    // Scratch pod 2026-11-15 (listmonk v6.2.0): a bakery's lists, 30 subscribers, 6 campaigns; views/clicks
    // seeded in the DB. No email was sent.
    gallery: [
      shot("listmonk", "1-campaigns", "Your campaigns, drafts and sent issues in one list.", "Listmonk's campaign list with scheduled, draft and finished newsletters for a bakery"),
      shot("listmonk", "2-editor", "Write in rich text, Markdown or HTML.", "Listmonk's campaign editor with a rich-text newsletter about sourdough"),
      shot("listmonk", "3-sql-segment", "Pick any group of subscribers with a database query (SQL).", "Listmonk's subscriber list filtered by a SQL query on city and order count"),
      shot("listmonk", "4-lists", "Public or private lists, with or without email confirmation.", "Listmonk's lists page with public, private, single and double opt-in lists"),
      shot("listmonk", "5-analytics", "Views, clicks and bounces per campaign.", "Listmonk's campaign analytics chart of views for three campaigns"),
      shot("listmonk", "6-smtp", "Connect Amazon SES, Postmark or another email service.", "Listmonk's SMTP settings filled in for Amazon SES"),
    ],
    why: [
      {
        title: "No per-subscriber software fee",
        // HN 39987500, re-read 2026-11-15: the saving is compared with Mailchimp.
        body: "Listmonk charges nothing per subscriber. You pay separately for hosting and email delivery. One Hacker News commenter said they save about $600 a month compared with Mailchimp, sending about 35,000 emails a week through Amazon SES (an email delivery service).",
        source: { label: "Hacker News", href: "https://news.ycombinator.com/item?id=39987500" },
      },
      { title: "Choose subscribers with SQL", body: "Write a database query (SQL) to pick exactly who gets a campaign." },
      { title: "Connect your own app", body: "Your app can create and send campaigns through Listmonk. It can also send one-off emails." },
    ],
    limits: [
      {
        title: "You need a separate email delivery service",
        body: "Connect Amazon SES, Postmark or another provider over SMTP (the standard way to send email). Delivery also depends on your domain setup and sender reputation (how mail providers rate you).",
      },
      {
        // GitHub 2026-11-15: #206 is open; drip requests #2524 (not planned) and #2635 ("isn't possible") closed.
        title: "No built-in drip sequences",
        body: "Listmonk sends campaigns to lists. An automatic welcome series is still an open feature request.",
        source: { label: "GitHub #206", href: "https://github.com/knadh/listmonk/issues/206" },
      },
      { title: "Functional screens, not fancy", body: "The admin screens are plain. See the gallery and judge for yourself." },
    ],
    alternatives: [
      { when: "You need automated sequences and lead scoring", pick: "Mautic" },
      { when: "You don't want to set up an email service", pick: "a fully hosted tool like Buttondown or Mailchimp" },
      { when: "You want a blog and newsletter in one", pick: "Ghost" },
    ],
    before: [
      "Have your email service's SMTP details ready.",
      // Scratch pod: a fresh install opens a "New user" form for the Super Admin account.
      "On your first visit, you create the admin username and password.",
      "A domain is optional. Your pod has its own address too.",
    ],
    guides: [
      { label: "Send your first newsletter", href: "/blog/listmonk-first-newsletter" },
      { label: "What a Listmonk newsletter really costs", href: "/blog/listmonk-real-cost" },
      { label: "Send a welcome email to new subscribers", href: "/blog/listmonk-welcome-email" },
    ],
    aiLine: "Then an AI admin gives you the first sign-in, changes the Root URL when you add your own domain so unsubscribe links follow it, and runs major listmonk upgrades only after a snapshot.",
    // blog listmonk-first-newsletter: listmonk can't deliver mail on its own; Settings > SMTP.
    firstStep: { title: "Add your mail settings", how: "In listmonk, open Settings › SMTP and paste your email service's details (Amazon SES, Postmark, Brevo…). listmonk can't send without them." },
    // kickoff: Root URL follows a custom domain.
    faqs: [
      {
        q: "Can I get all my data out?",
        a: "Yes. Export subscribers as a CSV (spreadsheet) file in Listmonk. Or take a full copy of the database and your uploaded media from the pod.",
      },
      {
        q: "Can I move an existing Listmonk in?",
        // Scratch pod: Subscribers › Import takes a CSV (or a ZIP with one CSV). The pod runs postgres:16 in docker
        // (environments/listmonk/compose.yaml), so a pg_dump restores from the terminal.
        a: "Yes. Import subscribers from a CSV on the Import page. To bring campaigns, templates and settings too, restore a copy of your old Listmonk database. Do it from your pod's terminal (command line), or ask the AI admin.",
      },
      {
        q: "Will a big upgrade break my setup?",
        a: "Major versions (like v7) are never installed automatically. You or the AI admin choose when.",
      },
      { q: "What does it cost to send?", a: "Podway hosts Listmonk. Your email service bills you for sending, at its own rates." },
    ],
    related: [
      { name: "Ghost", href: "/start?app=ghost&ref=host-listmonk", note: "blog + newsletter" },
      { name: "Umami", href: "/start?app=umami&ref=host-listmonk", note: "see which links bring readers to your site" },
    ],
  },
  {
    slug: "vaultwarden",
    name: "Vaultwarden",
    ctaName: "Vaultwarden",
    logo: "/selfhost-apps/vaultwarden.png",
    frameHost: "vault.yourdomain.com",
    minSize: "mini",
    title: "Vaultwarden Hosting with Backups and Updates | Podway",
    description:
      "Vaultwarden is an open-source password server that works with the Bitwarden apps. Host your own vault on your domain; one Small pod free during early access.",
    sub: "Your own password vault that works with the Bitwarden apps, instead of Bitwarden's cloud or 1Password.",
    category: "SecurityApplication",
    license: "AGPL-3.0",
    sourceUrl: "https://github.com/dani-garcia/vaultwarden",
    version: "1.37.5",
    galleryNote: "Works with the Bitwarden apps. Vaultwarden is not affiliated with Bitwarden.",
    // Scratch pod 2026-11-15 (vaultwarden 1.37.4, web vault 2026.7.0), owner-only, no domain: the browser
    // extension and phone-app shots need a public address, so shots 2 and 3 are the generator and import.
    gallery: [
      shot("vaultwarden", "1-vault", "Your logins, cards and notes in the browser.", "The Vaultwarden web vault listing a bakery owner's logins, a card and notes"),
      shot("vaultwarden", "2-generator", "A generator for strong, unique passwords.", "The web vault's password generator"),
      shot("vaultwarden", "3-import", "Import from 1Password, LastPass, Chrome and more.", "The web vault's import page with the 1Password formats listed"),
      shot("vaultwarden", "4-organization", "Share logins with family or a small team.", "A shared organization vault with Front of house, Suppliers and Accounting collections"),
      shot("vaultwarden", "5-totp", "2FA codes saved next to the password.", "A saved login showing its username, password and a live 2FA code"),
      shot("vaultwarden", "6-admin-users", "Invite people from the admin page.", "The Vaultwarden admin page listing three users and an Invite User box"),
    ],
    why: [
      {
        title: "The Bitwarden apps you already know",
        body: "One XDA writer kept the same browser extension: “I still install the same extension… except now I point it at my own URL.”",
        source: { label: "XDA", href: "https://www.xda-developers.com/self-hosted-vaultwarden-free-bitwarden-premium-features/" },
      },
      {
        // bitwarden.com/pricing, read 2026-11-15: Premium lists integrated authenticator + file attachments.
        // Scratch pod: every account's profile has "premium": true; the 2FA code shows in shot 5.
        title: "No Premium subscription for the extras",
        body: "Save files and sign-in codes (2FA) next to your passwords. Bitwarden puts these on its paid Premium plan.",
        source: { label: "Bitwarden pricing", href: "https://bitwarden.com/pricing/" },
      },
      {
        // Scratch pod: an organization with three collections; two invited members confirmed, no fee.
        title: "Share with family or a small team, with no per-person fee",
        body: "Share chosen logins through organizations and collections (shared folders). Keep the rest private.",
        source: { label: "Vaultwarden features", href: "https://github.com/dani-garcia/vaultwarden#features" },
      },
    ],
    limits: [
      {
        title: "It is an independent project, not made by Bitwarden",
        body: "Bitwarden support won't help with it. Problems go to the Vaultwarden maintainers.",
        source: { label: "Vaultwarden FAQ", href: "https://github.com/dani-garcia/vaultwarden/wiki/FAQs" },
      },
      {
        // GitHub #7607: opened 2026-08-20, closed 2026-08-22.
        title: "New Bitwarden app versions can need a Vaultwarden update",
        body: "In August 2026, Bitwarden apps from version 2026.8.0 stopped working with it. Vaultwarden shipped a fix two days later.",
        source: { label: "GitHub #7607", href: "https://github.com/dani-garcia/vaultwarden/issues/7607" },
      },
      {
        // heise, re-read 2026-11-15: two critical flaws; 1.32.0 carried the key fixes, not all of them.
        title: "It has had serious security bugs",
        body: "A 2024 security review for Germany's BSI (its federal security agency) found two serious flaws. The most important fixes came in version 1.32.0. Keep Vaultwarden updated.",
        source: { label: "heise", href: "https://www.heise.de/en/news/Password-manager-BSI-reports-critical-vulnerabilities-in-Vaultwarden-9982432.html" },
      },
      {
        // Scratch pod: the web vault refuses an http:// server URL; the default app preview is owner-only
        // (openspec/specs/dashboard), and a custom domain makes it public.
        title: "On Podway, phone apps and browser extensions need your own domain",
        body: "They need a public address. Your pod's private, owner-only address works only for the web vault in a browser.",
      },
    ],
    alternatives: [
      { when: "You're a business that doesn't want any upkeep", pick: "Bitwarden's cloud" },
      { when: "You need vendor support or compliance paperwork", pick: "Bitwarden's official self-hosted server" },
      { when: "You don't want a server at all", pick: "KeePassXC with a synced file" },
    ],
    before: [
      // environments/vaultwarden: SIGNUPS_ALLOWED "false" + a generated ADMIN_TOKEN secret (#677). Scratch pod:
      // /admin accepted the token, invited three emails, and each registered with Create account (no SMTP).
      "Public sign-ups are off. To make your account, copy the admin token (ADMIN_TOKEN) from your pod's Secrets tab. Open <your vault address>/admin and invite your own email. Then click Create account.",
      "The admin token is a password. Don't share it.",
      "Using the phone apps or browser extensions? Have your domain ready.",
    ],
    aiLine: "Then an AI admin can invite your email, and anyone else's you name, through /admin for you, and runs major Vaultwarden upgrades only after a snapshot.",
    faqs: [
      {
        q: "Can I move from Bitwarden or 1Password?",
        // Scratch pod: Tools › Import lists Bitwarden, 1Password (1pux/json), LastPass, Chrome and 60+ more.
        a: "Yes. Export from your current manager, then import the file in your web vault (Tools › Import).",
      },
      {
        q: "Can my family use it?",
        a: "Yes. Invite each person from the admin page. Each gets their own account, and you share logins through an organization.",
      },
      { q: "Can I get all my data out?", a: "Yes. Export your vault from the web vault, or ask us for a copy of the server's data." },
    ],
    related: [{ name: "Paperless-ngx", href: "/host/paperless-ngx", note: "archive bills, letters and contracts" }],
  },
  {
    slug: "paperless-ngx",
    name: "Paperless-ngx",
    ctaName: "Paperless-ngx",
    logo: "/selfhost-apps/paperless-ngx.svg",
    frameHost: "docs.yourdomain.com",
    minSize: "s",
    title: "Paperless-ngx Hosting with Backups and Updates | Podway",
    description:
      "Paperless-ngx turns scans and PDFs into a searchable archive with automatic tagging. Host it on Podway; one Small pod free during early access.",
    sub: "Make your scans and PDFs searchable in an archive you run yourself, instead of folders or Evernote.",
    category: "BusinessApplication",
    license: "GPL-3.0",
    sourceUrl: "https://github.com/paperless-ngx/paperless-ngx",
    version: "3.3.0",
    // Scratch pod 2026-11-15 (paperless-ngx 3.3.0): a household's 12 demo PDFs, tags, saved views, 3 workflows.
    gallery: [
      shot("paperless-ngx", "1-dashboard", "Saved views, recent documents and an upload box.", "The Paperless-ngx dashboard with Bills to check and Recent documents views"),
      shot("paperless-ngx", "2-documents", "All your documents as cards or a table.", "The document list as cards with tags such as Bills, Home and Tax 2026"),
      shot("paperless-ngx", "3-document", "The document next to its date, sender and tags.", "A rental contract open beside its date, correspondent, type and tags"),
      shot("paperless-ngx", "4-search", "Search the text of every page.", "A full-text search for kWh finding two electricity invoices"),
      shot("paperless-ngx", "5-workflows", "Rules that tag and file new documents for you.", "The workflows page with three enabled rules"),
      shot("paperless-ngx", "6-phone", "The web app on a phone.", "The Paperless-ngx document list on a phone screen"),
    ],
    why: [
      {
        title: "Find a paper by typing a few words",
        body: "One Hacker News commenter describes “typing a few keywords and immediately getting what you're looking for.”",
        source: { label: "Hacker News", href: "https://news.ycombinator.com/item?id=30866997" },
      },
      {
        title: "It learns your tags",
        // The "Auto" matching setting (docs/advanced_usage.md), re-checked 2026-11-15.
        body: "After you file a few documents, Paperless starts giving new ones similar tags, senders and document types.",
        source: { label: "Paperless-ngx docs", href: "https://github.com/paperless-ngx/paperless-ngx/blob/dev/docs/advanced_usage.md" },
      },
      {
        title: "One archive for the whole household",
        body: "Each person has their own login. Documents can be assigned to their owner automatically.",
        source: { label: "Paperless-ngx docs", href: "https://github.com/paperless-ngx/paperless-ngx/blob/dev/docs/usage.md" },
      },
    ],
    limits: [
      {
        // environments/paperless-ngx/compose.yaml: no tika/gotenberg services; scratch pod: no TIKA env. Office
        // conversion needs Tika + Gotenberg (docs/configuration.md), re-checked 2026-11-15.
        title: "Word and Excel files are not converted on Podway",
        body: "Save Office files as PDF before you upload. PDFs, images and text files work as they are. Paperless needs two extra services to convert Office files, and Podway pods don't include them.",
        source: { label: "Paperless-ngx docs", href: "https://github.com/paperless-ngx/paperless-ngx/blob/dev/docs/configuration.md" },
      },
      {
        title: "Handwriting and poor scans are hard to read",
        body: "One reviewer found the built-in text recognition (OCR) struggled with handwritten notes.",
        source: { label: "flobernd.de", href: "https://blog.flobernd.de/2026/02/paperless-ngx-document-management/" },
      },
      {
        // HN 37801285, re-read 2026-11-15: the comment names the 2 GB floor, not imports or text reading.
        title: "It needs enough memory",
        body: "One Hacker News commenter reported problems below 2 GB of memory.",
        source: { label: "Hacker News", href: "https://news.ycombinator.com/item?id=37801285" },
      },
      {
        title: "Auto-filing takes some teaching",
        body: "Expect to fix tags at first. Add rules for documents you get regularly.",
        source: { label: "Paperless-ngx docs", href: "https://github.com/paperless-ngx/paperless-ngx/blob/dev/docs/usage.md" },
      },
      {
        // The wiki's Related Projects page lists the unofficial apps, re-checked 2026-11-15.
        title: "No scanner folder and no official phone app",
        body: "Your scanner's folder doesn't connect to your pod. Upload documents in a browser or send them by email. Or use an unofficial phone app such as Paperless Mobile or Swift Paperless.",
        source: { label: "Paperless-ngx wiki", href: "https://github.com/paperless-ngx/paperless-ngx/wiki/Related-Projects" },
      },
    ],
    alternatives: [
      { when: "You're on a Mac and want a polished desktop app", pick: "DEVONthink" },
      { when: "You need formal approval workflows", pick: "Mayan EDMS" },
      { when: "You keep only a handful of PDFs", pick: "folders by year" },
      { when: "Your documents are mostly Word or Excel files you keep editing", pick: "Google Drive" },
    ],
    before: [
      // podway.yaml secrets: ADMIN_PASSWORD (generate: true); compose PAPERLESS_ADMIN_USER=admin.
      "Log in as “admin”. The password is in your pod's Secrets tab.",
      // Scratch pod: tesseract --list-langs = deu eng fra ita osd spa.
      "Text recognition reads English, German, French, Italian and Spanish.",
      "To send documents by email, give Paperless a mailbox it can check. Then add a mail rule.",
      "A domain is optional. Your pod has its own address too.",
    ],
    guides: [{ label: "How to turn on AI in Paperless-ngx (and what it costs)", href: "/blog/paperless-ngx-ai" }],
    aiLine: "Then an AI admin backs up your documents when you ask, runs major Paperless-ngx upgrades with a snapshot first, and puts that snapshot back if a feature breaks after one.",
    faqs: [
      {
        q: "Which pod size do I need?",
        // podway.yaml minSize: s; POD_TIERS; a no-card account's free first pod may be up to Small.
        a: `Paperless-ngx starts on Small: ${POD_TIERS.s.memoryGb} GB of memory and ${POD_TIERS.s.diskGb} GB of disk shared with the app. During early access, one Small pod is free. Medium has ${POD_TIERS.m.diskGb} GB of disk and Large has ${POD_TIERS.l.diskGb} GB, for bigger archives and imports.`,
      },
      {
        q: "Can I get all my data out?",
        // Scratch pod: document_exporter wrote 12 PDFs + thumbnails + a manifest to a writable folder.
        a: "Yes. Run the document exporter from your pod's terminal. It saves your original files with their tags and dates, and another Paperless-ngx can import them.",
      },
      {
        q: "Does Paperless have AI?",
        // Pods start on 3.3.0 (podway.yaml). Scratch pod: ui_settings ai_enabled=false; Configuration › AI
        // Settings has AI Enabled, LLM Backend, LLM Model, LLM API Key and LLM Endpoint.
        a: "Version 3.0 (July 2026) added optional AI suggestions and chat with your documents. It's off by default. Podway pods run version 3. To turn it on, open Configuration › AI Settings and enter your AI provider's API key (a private access code). This is separate from Podway's AI admin.",
      },
    ],
    related: [{ name: "Vaultwarden", href: "/host/vaultwarden", note: "passwords for the accounts your bills and letters come from" }],
  },
  {
    slug: "open-webui",
    name: "Open WebUI",
    ctaName: "Open WebUI",
    logo: "/selfhost-apps/open-webui.svg",
    frameHost: "chat.yourdomain.com",
    minSize: "s",
    title: "Open WebUI Hosting with Backups and Updates | Podway",
    description:
      "Open WebUI is a self-hosted AI chat interface. Connect it to OpenRouter or another OpenAI-compatible provider with your own key. One Small pod free during early access.",
    sub: "A ChatGPT-style chat for the models you choose, through your own API key, instead of one vendor's chat app.",
    category: "CommunicationApplication",
    // LICENSE (re-read 2026-11-16): BSD-3-Clause text plus clause 4, which forbids removing the "Open WebUI" branding.
    license: "BSD-3-Clause + branding clause",
    sourceUrl: "https://github.com/open-webui/open-webui",
    version: "v0.13.3",
    // Test pod 2026-11-16 (open-webui v0.13.3, 3.8 GB pod): demo chats for a bakery and a coffee shop, an OpenRouter
    // key masked in shot 3. Shots checked: no key or token visible.
    gallery: [
      shot("open-webui", "1-chat", "Ask questions and work through ideas in a familiar chat.", "Open WebUI chat with three ideas to reduce food waste at a bakery"),
      shot("open-webui", "2-models", "OpenRouter's models in one picker. Set your default there.", "Open WebUI's model picker listing OpenRouter models, with Set as default at the bottom"),
      shot("open-webui", "3-connection", "Your OpenRouter connection, filled in from the key you give at launch.", "Open WebUI's Edit Connection dialog for https://openrouter.ai/api/v1 with the API key hidden"),
      shot("open-webui", "4-document", "Ask about a document and get an answer with its source.", "An answer about leave notice and shift pay from an attached staff handbook, with a 1 Source citation"),
      shot("open-webui", "5-code", "Work through code in the same chat.", "A Python function that reads a sales CSV, shown in a code block with Run and Copy buttons"),
      shot("open-webui", "6-signups-off", "Your admin account is ready, and sign-ups are off.", "Open WebUI's authentication settings with New Sign Ups off and Default User Role set to pending"),
    ],
    why: [
      {
        // HN 42218050 (2024-11-22), re-read 2026-11-16: Open WebUI via OpenRouter.
        title: "Switch models without switching apps",
        body: "One Hacker News commenter: “I can super easily switch models even in an existing conversation.”",
        source: { label: "Hacker News", href: "https://news.ycombinator.com/item?id=42218050" },
      },
      {
        // HN 50017331 (2026-10-09), re-read 2026-11-16. Test pod: the picker listed 434 OpenRouter models.
        title: "New models without a new app",
        body: "Through OpenRouter, hundreds of models appear in the picker. Another commenter hosts “a private instance of OpenWebUI connected to OpenRouter, so I can talk to new models ~immediately after they become available.”",
        source: { label: "Hacker News", href: "https://news.ycombinator.com/item?id=50017331" },
      },
      {
        // HN 45368186 (2025-09-25), re-read 2026-11-16.
        // compose DEFAULT_USER_ROLE pending + env kickoff: the admin adds people in Admin Panel › Users; one shared
        // OpenRouter connection (OPENAI_API_KEY) means one provider bill.
        title: "One chat for a household or a small team",
        body: "You add each person in the Admin Panel, and they get their own login. Everyone uses your one connection, so model usage goes on one bill. One commenter: “I pay for credits on OpenRouter and host an OpenWebUI instance, all of my family's AI is private.”",
        source: { label: "Hacker News", href: "https://news.ycombinator.com/item?id=45368186" },
      },
    ],
    limits: [
      {
        // Same comment as the first reason (HN 42218050).
        title: "Fewer extras than the big chat apps",
        body: "The commenter who likes switching models adds: “I guess I do miss a few bells & whistles from the proprietary chat interfaces.”",
        source: { label: "Hacker News", href: "https://news.ycombinator.com/item?id=42218050" },
      },
      {
        title: "Hosting and model usage are separate bills",
        body: "You bring your own OpenRouter or OpenAI-compatible API key. Your provider bills you for model usage. Our test chats cost about $0.03 in total.",
      },
      {
        // environments/open-webui/compose.yaml: ENABLE_OLLAMA_API "false"; pods have no GPU.
        title: "No local models on this pod",
        body: "Podway runs the chat interface. The models run at your provider. The pod has no GPU.",
      },
      {
        // Default embedding: open-webui v0.13.3 Dockerfile USE_EMBEDDING_MODEL=sentence-transformers/all-MiniLM-L6-v2.
        // Test pod 2026-11-16: a 1.4 KB file embedded in 0.6 s, a 295 KB file made
        // 1,200 chunks in 48 s; container memory 1.14 GiB idle, 1.16 GiB peak (the pod had 3.8 GB; Small has 2 GB).
        title: "Large documents take time to read in",
        body: "Before you can ask about a file, the app reads it in. A short file is ready in about a second; a long document can take a minute. It all fits on a Small pod.",
      },
      {
        title: "The Open WebUI name and logo stay",
        body: "Its license does not allow removing the branding, so Podway keeps it.",
        source: { label: "License", href: "https://github.com/open-webui/open-webui/blob/main/LICENSE" },
      },
    ],
    alternatives: [
      { when: "Your main job is organizing documents into workspaces and chatting with them", pick: "AnythingLLM" },
      { when: "You want a visual builder for AI apps and workflows", pick: "Dify" },
      { when: "You want models running offline on your own computer", pick: "Jan" },
    ],
    before: [
      "Have your own OpenRouter or OpenAI-compatible API key ready.",
      // podway.yaml ADMIN_PASSWORD (generate: true); compose WEBUI_ADMIN_EMAIL admin@localhost, ENABLE_SIGNUP "false".
      "Sign in as “admin@localhost”. The password is in your pod's Secrets tab. Podway creates this account before anyone can sign up, and sign-ups are off.",
      // compose OPENAI_API_BASE_URL https://openrouter.ai/api/v1 + OPENAI_API_KEY from OPENROUTER_API_KEY. Test pod: 434 models.
      "Give Podway your OpenRouter key at launch. The connection is filled in, and the models appear in the picker.",
      // Test pod 2026-11-16 (v0.13.3): Admin Panel › Settings › Admin › AI › Connections (full path in the guide).
      "No key at launch, or a new key? Change it later in the Admin Panel, under Connections. The guide below shows every click.",
      "Pick a model in the picker and click Set as default.",
    ],
    guides: [
      { label: "Step by step: connect OpenRouter, with screenshots", href: "/blog/open-webui-openrouter" },
      { label: "Fix “Provider returned error” and other OpenRouter errors", href: "/blog/open-webui-openrouter-provider-returned-error" },
      { label: "Turn on web search", href: "/blog/open-webui-web-search" },
      { label: "Open WebUI or LibreChat? What I'd set up for a small team", href: "/blog/open-webui-vs-librechat" },
      { label: "Open WebUI or AnythingLLM? Chat first, or documents first?", href: "/blog/open-webui-vs-anythingllm" },
    ],
    aiLine: "Then an AI admin checks that chat works, puts an OpenRouter key you add later into Admin Panel → Settings → Connections, and creates accounts for the people you name.",
    faqs: [
      {
        q: "Is this a ChatGPT subscription?",
        a: "No. It is a separate chat interface that you host. It uses the model provider you connect.",
      },
      {
        q: "Do my prompts stay on the pod?",
        a: "Your chats, files and settings are stored on the pod. When you use a remote model, your prompts go to that provider. Check its data policy before you send sensitive material.",
      },
      {
        q: "Can I use Ollama with it?",
        // compose: ENABLE_OLLAMA_API "false".
        a: "Open WebUI supports Ollama, but this setup uses remote APIs and does not run local models. The Ollama connection is off.",
      },
    ],
    related: [
      { name: "SearXNG", href: "/start?app=searxng&ref=host-open-webui", note: "private web search in its own pod" },
      { name: "Paperless-ngx", href: "/host/paperless-ngx", note: "a searchable archive for your documents" },
    ],
  },
  {
    slug: "librechat",
    name: "LibreChat",
    ctaName: "LibreChat",
    logo: "/selfhost-apps/librechat.svg",
    frameHost: "ai.yourdomain.com",
    minSize: "s",
    title: "LibreChat Hosting with Backups and Updates | Podway",
    description:
      "LibreChat is an open-source, ChatGPT-style chat with agents and separate accounts. Use OpenRouter's models with your own key. One Small pod free during early access.",
    sub: "A ChatGPT-style chat with separate accounts, custom AI helpers (agents) and the models you choose, instead of one vendor's chat app.",
    category: "CommunicationApplication",
    // LICENSE (re-read 2026-11-16): MIT.
    license: "MIT",
    sourceUrl: "https://github.com/LibreChat-AI/LibreChat",
    version: "v0.8.8",
    // GitHub 2026-11-16: every LibreChat release is flagged pre-release, v0.8.8 included (app.manifest APP_PLAIN_TAG_IS_STABLE).
    plainTagIsStable: true,
    // Scratch pod 2026-11-16 (pod-base 0.8.119, LibreChat v0.8.8, 2 GB): a running club and a sales CSV as demo data,
    // the OpenRouter key in .env (never on screen). Shot 2 is with `interface.modelSelect: true` in librechat.yaml
    // (added in this change): without it the picker offers only Claude Haiku 5.5.
    gallery: [
      shot("librechat", "1-chat", "Chat in a familiar layout, with your past chats on the left.", "LibreChat chat with a welcome note for new members of a running club, written by Claude Haiku 5.5"),
      shot("librechat", "2-models", "Search OpenRouter's models and switch in the same chat.", "LibreChat's model picker searching OpenRouter models for claude"),
      shot("librechat", "3-add-key", "No key at launch? Each person adds their own. Pick “never” so it does not expire.", "LibreChat's Set API Key for OpenRouter dialog with the expiration set to never and an empty key field"),
      shot("librechat", "4-agents", "Build agents with their own instructions, model and tools.", "LibreChat's Agent Builder with a club newsletter helper being set up"),
      shot("librechat", "5-sign-in", "A sign-in page with no sign-up link. You create each account.", "LibreChat's sign-in page with email and password fields and no sign-up link"),
      shot("librechat", "6-code", "Ask for code and copy it from a code block.", "A Python function that totals sales per month from a CSV file, in a LibreChat code block"),
    ],
    why: [
      {
        // HN 44041915 (2025-05-20), re-read 2026-11-16.
        title: "Switch models when one gets stuck",
        body: "One Hacker News commenter: “Sometimes a model will struggle for one reason or another and swapping it out for another model mid-conversation in LibreChat will get me better results.”",
        source: { label: "Hacker News", href: "https://news.ycombinator.com/item?id=44041915" },
      },
      {
        // HN 45159527 (2025-09-07), re-read 2026-11-16.
        title: "Pay for what you use",
        body: "Another commenter uses LibreChat because “it allows me to pay by usage (instead of 20+ USD per month)”.",
        source: { label: "Hacker News", href: "https://news.ycombinator.com/item?id=45159527" },
      },
      {
        // metabase.com/blog/librechat-self-hosted, re-read 2026-11-16: LibreChat vs LobeChat vs Open WebUI; MCP "the deciding factor".
        title: "Agents that use your tools",
        body: "Metabase compared LibreChat, LobeChat and Open WebUI for its team and picked LibreChat. Its support for MCP (a standard way to connect AI to other tools) was “the deciding factor”.",
        source: { label: "Metabase", href: "https://www.metabase.com/blog/librechat-self-hosted" },
      },
    ],
    limits: [
      {
        // Same comment as the second reason (HN 45159527).
        title: "Fewer features than the big chat apps",
        body: "The same commenter adds: “the offerings of ChatGPT or Google's AI Studio surpass the feature set of LibreChat by a lot.”",
        source: { label: "Hacker News", href: "https://news.ycombinator.com/item?id=45159527" },
      },
      {
        // HN 48189991 (2026-05-19), re-read 2026-11-16.
        title: "Your team may need help to start",
        body: "One commenter's employer offers LibreChat with agents and many models: “Almost nobody has been capable of figuring out how to use it though.”",
        source: { label: "Hacker News", href: "https://news.ycombinator.com/item?id=48189991" },
      },
      {
        // environments/librechat/podway.yaml: rag_api + pgvector left out to fit a Small pod; kickoff: they need a Medium pod.
        title: "No chat with your files on this pod",
        body: "Chatting with your files (RAG) needs two more services, and they need a Medium pod. Podway leaves them out so LibreChat fits on Small.",
      },
      {
        // Kickoff: LibreChat's screens cannot add endpoints (its admin API is for an admin app that is not installed).
        title: "Server settings live in a file",
        body: "New providers and server-wide model lists go in a settings file (librechat.yaml), not a screen. You or the AI admin edit it.",
      },
      {
        // Scratch pod 2026-11-16 (2 GB): docker system df 3.7 GB of images; free -m 1.07 GB used at idle.
        title: "It takes room on a Small pod",
        body: "It fits on a Small pod. If your team uploads a lot of files, choose a bigger pod for more disk space.",
      },
      {
        // OpenRouter key usage before/after all of the 2026-11-16 tests: about $0.0034.
        title: "Hosting and model usage are separate bills",
        body: "Your model provider bills you for usage. Our test chats cost less than one cent.",
      },
    ],
    alternatives: [
      // environments/open-webui: Admin Panel › Connections edits providers on screen (open-webui gallery shot 3).
      { when: "You want to add model providers on a settings screen, not in a file", pick: "Open WebUI" },
      { when: "Your main job is chatting with documents organized into workspaces", pick: "AnythingLLM" },
      { when: "You want a visual builder for AI apps and workflows", pick: "Dify" },
    ],
    before: [
      // podway.yaml: setup creates admin@example.com from ADMIN_PASSWORD; ALLOW_REGISTRATION=false from the first start.
      "Sign in as “admin@example.com”. The password is in your pod's Secrets tab. Sign-ups are off from the first start.",
      // compose: OPENROUTER_KEY = the pod's OPENROUTER_API_KEY, so one key serves every account.
      "Give an OpenRouter API key (your access code from OpenRouter) at launch, and every account on the pod uses it.",
      // Scratch pod 2026-11-16: the key dialog defaults to “in 12 hours”; options run to “never”.
      "No key at launch? Each person adds one in the chat with “Add your key”. Set the expiry to “never”. The default is 12 hours.",
      // Kickoff: accounts are made with `npm run create-user` in the api container.
      "To add a person, ask the AI admin, or create the account from your pod's terminal (command line).",
    ],
    guides: [
      { label: "LibreChat or Open WebUI? What I'd set up for a small team", href: "/blog/open-webui-vs-librechat" },
      { label: "LibreChat or AnythingLLM? Which one to run", href: "/blog/librechat-vs-anythingllm" },
    ],
    aiLine: "Then an AI admin creates accounts for your colleagues, edits librechat.yaml when you want another model or provider, and reads the release notes before a major upgrade.",
    faqs: [
      {
        // Kickoff: "Suggest they change it in Settings → Account after signing in."
        q: "Can I change the admin password?",
        a: "Yes. Sign in, then open Settings › Account. The password in the Secrets tab stays as it was, so keep the new one safe.",
      },
      {
        // podway.yaml: CREDS_KEY/CREDS_IV are generated once per pod into ~/work/.env and encrypt saved API keys.
        q: "How are the keys people add stored?",
        a: "LibreChat encrypts each saved key with secrets made for your pod alone. Podway never changes those secrets, so saved keys keep working.",
      },
      {
        // librechat.yaml modelSpecs: softDefault claude-haiku-5.5.
        q: "Which model does a new chat use?",
        a: "Claude Haiku 5.5 through OpenRouter. Pick another model in the picker at any time.",
      },
      {
        q: "Do my prompts stay on the pod?",
        a: "Your chats and accounts are stored on the pod. Your prompts go to the model provider you use. Check its data policy before you send sensitive material.",
      },
    ],
    related: [
      { name: "AnythingLLM", href: "/host/anythingllm", note: "chat with your documents in workspaces" },
      { name: "Paperless-ngx", href: "/host/paperless-ngx", note: "a searchable archive for your documents" },
    ],
  },
  {
    slug: "anythingllm",
    name: "AnythingLLM",
    ctaName: "AnythingLLM",
    logo: "/selfhost-apps/anythingllm.png",
    frameHost: "ask.yourdomain.com",
    minSize: "s",
    title: "AnythingLLM Hosting with Backups and Updates | Podway",
    description:
      "AnythingLLM lets you chat with your documents, with source passages you can check. Use OpenRouter models with your own key. One Small pod free during early access.",
    sub: "Chat with your documents, one workspace per project, instead of searching through files by hand.",
    category: "BusinessApplication",
    // LICENSE (re-read 2026-11-16): MIT.
    license: "MIT",
    sourceUrl: "https://github.com/Mintplex-Labs/anything-llm",
    version: "1.19.0",
    // Scratch pod 2026-11-16 (pod-base 0.8.119, AnythingLLM 1.19.0, 2 GB): a demo coffee company's 1.5 KB handbook and
    // 300 KB operations log; the OpenRouter key in server.env, shown masked in shot 4.
    gallery: [
      shot("anythingllm", "1-chat", "Ask about your files and get a plain answer.", "AnythingLLM answers where a demo coffee company stores green coffee, with a Sources link under each answer"),
      shot("anythingllm", "2-upload", "Add files to a workspace. Your pod reads and indexes them.", "AnythingLLM's document manager with a handbook and an operations log in the Harbor Lane workspace"),
      shot("anythingllm", "3-sources", "Open a source to see the passage behind an answer.", "AnythingLLM's source view showing the roastery storage policy inside a 300 KB operations log"),
      shot("anythingllm", "4-model-settings", "OpenRouter is set up from the key you give at launch.", "AnythingLLM's LLM Preference with OpenRouter, a hidden API key and Claude Haiku 5.5 selected"),
      shot("anythingllm", "5-password", "A password protects it from the first start.", "AnythingLLM's sign-in page asking for a password"),
      shot("anythingllm", "6-workspace-settings", "Each workspace has its own chat mode, memory and instructions.", "AnythingLLM workspace chat settings with Agent, Chat and Query modes and a system prompt"),
    ],
    why: [
      {
        // docs.openwebui.com/alternatives/anythingllm (updated September 2026), re-read 2026-11-16.
        title: "One workspace per project",
        body: "Open WebUI's own team writes: “The workspace model keeps each project's documents and conversations together, and it's a really good way to organize your work.”",
        source: { label: "Open WebUI docs", href: "https://docs.openwebui.com/alternatives/anythingllm" },
      },
      {
        // HN 41459470 (2024-09-05), re-read 2026-11-16. The commenter used the offline desktop app.
        title: "Approachable without AI know-how",
        body: "A Hacker News commenter, about the desktop app: “As someone who doesn't know what an Embed or Vector is, this has been the only offline AI tool I've been able to install and start using on my standard office PC.”",
        source: { label: "Hacker News", href: "https://news.ycombinator.com/item?id=41459470" },
      },
      {
        // Scratch pod 2026-11-16: two direct questions (shift swaps, green coffee storage) answered right, each with Sources.
        title: "Answers show their sources",
        body: "In our test, we asked two direct questions about two demo files. Both answers were right, and each linked to the passage it used.",
      },
    ],
    limits: [
      {
        // Scratch pod 2026-11-16: "Write a three-line note to staff about how shift swaps work" in the default Agent mode
        // used no source and said 48 hours (the file says 24). The same request in Query mode cited the file and was right.
        title: "Check the sources",
        body: "In our test, a request phrased as a writing task did not search the files. It came back without a source and wrong: 48 hours instead of 24.",
      },
      {
        // Ask HN 41968366 (2024-10-28), re-read 2026-11-16.
        title: "Accuracy can drop as the library grows",
        body: "One user tested thousands of technical PDFs in several tools, AnythingLLM included, and reported: “As expected the more documents we feed the lower the accuracy.”",
        source: { label: "Hacker News", href: "https://news.ycombinator.com/item?id=41968366" },
      },
      {
        // Scratch pod 2026-11-16 (2 GB): 1.5 KB → 2 chunks, 2.1 s incl. the one-time 23 MB model download; 300 KB → 358
        // chunks, 48 s; docker stats peak 1.19 GiB (idle 246 MiB) while embedding.
        title: "Bigger files take time to read in",
        body: "Before you can ask about a file, the app reads it in. A short file is ready in a few seconds; a long document can take a minute. It all fits on a Small pod.",
      },
      {
        // GitHub #1787 "[FEAT]: Fine-Grained Access controls", open on 2026-11-16.
        title: "Simple permissions",
        body: "Fine-grained roles and access controls are still an open feature request.",
        source: { label: "GitHub #1787", href: "https://github.com/Mintplex-Labs/anything-llm/issues/1787" },
      },
      {
        // anythingllm-docs security-and-access.mdx, re-read 2026-11-16: "you cannot revert back to single-user mode".
        title: "Multi-user mode is one-way",
        body: "You can turn on multi-user mode for teammates later, but you cannot turn it off again.",
        source: { label: "AnythingLLM docs", href: "https://github.com/Mintplex-Labs/anythingllm-docs/blob/main/pages/features/security-and-access.mdx" },
      },
      {
        // OpenRouter key usage before/after all of the 2026-11-16 tests: about $0.0034.
        title: "Hosting and model usage are separate bills",
        body: "Your model provider bills you for usage. Our test chats cost less than one cent.",
      },
    ],
    alternatives: [
      // docs.openwebui.com/alternatives/anythingllm: role-based access control, SSO/OIDC/LDAP.
      { when: "You need roles and group permissions for a team", pick: "Open WebUI" },
      { when: "You mostly want model chat, agents and separate accounts", pick: "LibreChat" },
      { when: "You want it offline on your own computer, with no server", pick: "AnythingLLM Desktop" },
    ],
    before: [
      // podway.yaml: setup writes ADMIN_PASSWORD as AUTH_TOKEN before the first start; upstream has no password by default.
      "It opens with a password, in single-user mode. The password is in your pod's Secrets tab. Upstream AnythingLLM has no password by default.",
      // podway.yaml: LLM_PROVIDER openrouter, OPENROUTER_MODEL_PREF anthropic/claude-haiku-5.5 (gallery shot 4).
      "Add your OpenRouter API key (your access code from OpenRouter) at launch or later. Chat needs it before it can answer. With it, OpenRouter and Claude Haiku 5.5 are set up for you.",
      "Start with a few documents whose answers you already know, and check the sources.",
      // Scratch pod 2026-11-16: Query mode answered from the file, with Sources.
      "For answers only from your files, set the workspace's chat mode to Query.",
    ],
    guides: [
      { label: "AnythingLLM or Open WebUI? Chat first, or documents first?", href: "/blog/open-webui-vs-anythingllm" },
      { label: "AnythingLLM or LibreChat? Which one to run", href: "/blog/librechat-vs-anythingllm" },
    ],
    aiLine: "Then an AI admin puts an OpenRouter key you add later into AnythingLLM's settings file, tells you whether chat works, and explains multi-user mode, which can't be turned off, before you switch it on.",
    faqs: [
      {
        // Scratch pod 2026-11-16: Settings › Embedder = AnythingLLM Embedder, all-MiniLM-L6-v2; the log shows a one-time
        // ~23 MB download from huggingface.co on the first file.
        q: "Which embedding model does it use?",
        a: "The built-in AnythingLLM Embedder (all-MiniLM-L6-v2). It runs on your pod. It downloads once, about 23 MB, when you add your first file.",
      },
      {
        // podway.yaml ADMIN_PASSWORD description + kickoff: change it in Settings → Security.
        q: "Can I change the password later?",
        a: "Yes. Sign in, then open Settings › Security. The password in the Secrets tab stays as it was, so keep the new one safe.",
      },
      {
        // Scratch pod 2026-11-16 log: "[TELEMETRY DISABLED]" (compose DISABLE_TELEMETRY "true").
        q: "Is it completely private?",
        a: "Your files are read and indexed on your pod. When you ask, the model provider gets your question and the matching passages. AnythingLLM's anonymous usage data is off on Podway.",
      },
      {
        // GitHub #2877 (maintainer, 2024-12-20): storage wiped between restarts rotates JWT_SECRET. podway.yaml writes it
        // once into anythingllm/server.env, a bind mount under ~/work.
        q: "What does “Could not validate login” mean?",
        a: "The maintainer links it to settings lost between restarts, which changes the login secret. Podway writes that secret once into your pod's storage, so restarts and updates keep it.",
      },
    ],
    related: [
      { name: "Paperless-ngx", href: "/host/paperless-ngx", note: "a searchable archive for the originals" },
      { name: "LibreChat", href: "/host/librechat", note: "model chat with agents and accounts" },
    ],
  },
  /* BRIEF
  Reader: someone who read about OpenClaw, wants their own assistant in Telegram running 24/7, has no spare Mac mini or server, and is worried about safety and the model bill.
  Questions: "Can I run OpenClaw without my own server?" · "Is it safe?" · "What does it cost?"
  New: the safe settings are already on (only you can message it, no groups, its programs can't reach the internet); cost visible per reply in the chat; nightly backups to undo damage.
  Next: start your OpenClaw.
  Models: MacStories week-of-use review, Every beginner guide, Preuve "Free Until the Bill", Build to Launch 6-week review, Atlantic.Net (research/openclaw-best-articles-2026-11-17.md).
  Evidence for Podway claims: research/openclaw-tested-facts-2026-11-16.md (dev tests 16 Nov 2026); price from live catalog card.
  */
  // Owner-approved copy (oc-host-v4, 2026-11-17), word for word. It has its own sections, so the v2 why/limits/
  // alternatives/before lists are empty and "How Podway runs it" is not shown (its "Why run it on Podway" says it).
  {
    slug: "openclaw",
    name: "OpenClaw",
    ctaName: "OpenClaw",
    logo: "/selfhost-apps/openclaw.svg",
    frameHost: "openclaw.yourdomain.com",
    minSize: OPENCLAW_SIZE,
    title: "OpenClaw Hosting with Backups and Updates | Podway",
    description:
      "Your own OpenClaw AI assistant, running 24/7 and answering only you in Telegram. The safe settings are on and backups run nightly. One Small pod free during early access.",
    sub: "Your own OpenClaw, running 24/7 and answering only you in Telegram, without a Mac mini or a server to look after.",
    category: "UtilitiesApplication",
    // environments/openclaw/podway.yaml: "OpenClaw is MIT".
    license: "MIT",
    sourceUrl: "https://github.com/openclaw/openclaw",
    version: "2026.11.3",
    // Owner's own Telegram (name removed) and GTM's BotFather shots (token hidden by Telegram), 2026-11-16/17;
    // Control UI shots from a dev pod (OpenClaw 2026.11.3), no key or token on screen.
    gallery: [
      shot("openclaw", "1-chat", "Talk to it in Telegram. /usage full shows what each reply cost, and /model switches the model.", "A Telegram chat with an OpenClaw bot: its greeting after /start, the usage footer turned on, and the /model menu on OpenRouter"),
      shot("openclaw", "2-botfather", "Create your bot by messaging @BotFather in Telegram.", "Telegram's New bot form with the name My OpenClaw and a bot username that is available"),
      shot("openclaw", "3-token", "BotFather gives you the bot's token. It stays hidden until you copy it.", "The bot's page in BotFather with the token hidden and Copy and Revoke buttons"),
      shot("openclaw", "4-channels", "Telegram is connected. Other chat apps need their own setup.", "OpenClaw's Channels settings with Telegram running and other chat apps not set up"),
      shot("openclaw", "5-models", "Models come from OpenRouter, through your own key.", "OpenClaw's Models settings with OpenRouter ready and the Auto Router as the default model"),
      // podway.yaml: every tool runs in the Docker sandbox (mode all, network none).
      shot("openclaw", "6-sandbox", "The programs it runs stay in a sandbox (a closed-off space).", "OpenClaw's agent sandbox settings with the mode set to all and workspace access set to none"),
    ],
    why: [],
    limits: [],
    alternatives: [],
    before: [],
    intro: [
      "OpenClaw is a free, open-source AI assistant that lives on a computer you control, remembers you, and does real tasks when you message it. People use it for a morning briefing, for reminders that arrive in their chat, for watching a price or a page and pinging them when it changes, and for small jobs they used to pay an automation tool for.",
      "The catch is that it has to run all the time, and it has real access to the computer it runs on. That is why many guides suggest a spare machine and a list of settings to lock it down.",
    ],
    sections: [
      {
        heading: "What you need",
        blocks: [
          [
            "A Telegram bot. You create it by messaging @BotFather in Telegram.",
            "Your Telegram user ID (the number that identifies your account), so the assistant knows who you are.",
            "An OpenRouter key (a password-like code from OpenRouter), which lets you pick from hundreds of AI models and pay only for what you use.",
          ],
          "You paste these three things when you start. Podway does the rest.",
        ],
      },
      {
        heading: "Is it safe?",
        blocks: [
          "Most OpenClaw guides spend a lot of time here, and they should. On Podway, the main safety settings are already on:",
          [
            "It answers only your Telegram account. Messages from anyone else are ignored, and it does not join groups.",
            "It runs on its own small machine, not on your laptop with your files.",
            "The programs it runs can't reach the internet, and it can't open addresses inside our network.",
            "If it breaks something, a nightly backup can put it back. We restore it for you on request.",
          ],
          "Keep passwords out of the chat, and add access to your email or files only when you are ready.",
        ],
      },
      {
        heading: "What does it cost?",
        blocks: [
          // The price is the catalog card's: POD_TIERS[minSize] (Small, $7).
          `The software is free. Hosting starts at $${POD_TIERS[OPENCLAW_SIZE].monthlyUsd} a month, and during early access, one Small pod is free.`,
          "The real cost is the AI model, which you pay to OpenRouter directly. Everyday chat costs very little, but long conversations and big models add up. Type `/usage full` in the chat to see what each reply cost, and set a spending limit on your OpenRouter key, so the bill stops where you decide.",
        ],
      },
      {
        heading: "Why run it on Podway",
        blocks: [
          "It stays on when your laptop sleeps. Podway checks it every five minutes, restarts it if it stops, and emails you. Safe updates arrive weekly. Podway saves a copy first, so a bad update can be undone. If you like, connect your own Claude or Codex subscription too: an AI admin then runs OpenClaw's deep security audit, tells you which secret is missing, and installs a skill only when you name it and it has read the code.",
        ],
        cta: "Start your OpenClaw",
      },
    ],
    guides: [
      { label: "OpenClaw or Hermes Agent? Which one to use", href: "/blog/openclaw-vs-hermes" },
      { label: "Is OpenClaw safe?", href: "/blog/is-openclaw-safe" },
    ],
    faqs: [
      {
        q: "Can I use WhatsApp instead of Telegram?",
        a: "On Podway we set up Telegram, because we think it is the easiest to keep private. Other chat apps need their own setup.",
      },
      { q: "Which AI model does it use?", a: "You pick from the models on OpenRouter. Type `/model` in the chat to switch." },
      {
        q: "Does my data stay private?",
        a: "Your assistant and its memory live on your own machine. The messages you send still go to the AI model you choose.",
      },
    ],
    related: [],
  },
  // Brief. Reader: someone who wants a personal AI agent that runs all day and remembers them, but no server to look after.
  // Question: "Can I run Hermes Agent without setting up a server, and what does it need from me?" Modelled on: the Build to
  // Launch guide (2026-07-15), prshant01's week-long test (dev.to, 2026-06-01), George Larson's critical review (dev.to,
  // 2026-03-20) and Hermes' own docs, read 2026-12-30. Next step: start your Hermes Agent.
  // Tests: a copy of the env's container (v1.1.2) on a dev pod, 2026-12-30, free OpenRouter model, demo bakery.
  {
    slug: "hermes-agent",
    name: "Hermes Agent",
    ctaName: "Hermes Agent",
    logo: "/selfhost-apps/hermes-agent.svg",
    frameHost: "hermes.yourdomain.com",
    minSize: "s",
    title: "Hermes Agent Hosting with Backups and Updates | Podway",
    description:
      "Your own Hermes Agent, on all day in the browser or on Telegram. It remembers you, runs jobs on a schedule and saves new skills. One Small pod free during early access.",
    sub: "A personal AI agent that remembers you, works on a schedule and stays on when your laptop is closed.",
    category: "UtilitiesApplication",
    // environments/hermes-agent/podway.yaml + LICENSE: MIT.
    license: "MIT",
    sourceUrl: "https://github.com/NousResearch/hermes-agent",
    version: "v1.1.2",
    // Test copy 2026-12-30 (v1.1.2): a made-up bakery in Porto. No key, address, email or account name on screen.
    gallery: [
      shot("hermes-agent", "1-chat", "Tell it once how you like your answers. It uses that from then on.", "A Hermes Agent chat where a demo bakery asks for short answers in euros and gets three butter price sources with links"),
      shot("hermes-agent", "2-approve", "Ask for a daily job in plain words. Hermes shows the plan and waits for your OK.", "Hermes Agent asking to approve a weekday 8:00 weather check, with Deny and Allow buttons"),
      shot("hermes-agent", "3-inbox", "Results wait in the inbox, one short line if that is what you asked for.", "The Hermes Agent inbox with one line saying it is not a good day for the outdoor tables"),
      shot("hermes-agent", "4-routine", "Each routine shows when it last ran, if it worked, and when it runs next.", "A Hermes Agent routine set for Monday to Friday at 8:00 AM with one successful run"),
      shot("hermes-agent", "5-skill", "It can save how it did a job, so next week you just ask again.", "A Hermes Agent chat that wrote a butter price note and saved the steps as a skill"),
      shot("hermes-agent", "6-chat-apps", "Telegram is the one Podway sets up. The others need their own setup.", "Hermes Agent's Messaging page listing Telegram, Discord, Slack and other chat apps"),
    ],
    why: [
      {
        // Test copy: the preference landed in memories/USER.md and was applied in the next answers; it survived a new container.
        title: "You explain yourself once",
        body: "We told it we run a bakery, want short answers and think in euros. It wrote that down, and the next answers were short and in euros.",
      },
      {
        // Test copy: "Every weekday at 8:00…" → approval card → routine; one run by hand: 53 s, succeeded, result in the inbox.
        title: "It works while you do something else",
        body: "Write “every weekday at 8:00, check the weather and tell me if it is a day for the outdoor tables”. Hermes makes the routine, asks for your OK, and leaves the answer in your inbox.",
      },
      {
        // Test copy: skill weekly-butter-price-note, saved on request, with steps, fallbacks and pitfalls.
        // Docs (features/skills, read 2026-12-30): it also records a non-trivial workflow on its own, and when corrected.
        title: "It keeps what it learned",
        body: "After it wrote a weekly butter price note, we asked it to save the steps as a skill (a recipe it can follow again). It also does this on its own after longer jobs.",
        source: { label: "Hermes docs", href: "https://hermesagent.com/docs/user-guide/features/skills" },
      },
    ],
    limits: [
      {
        // Build to Launch (Jenny Ouyang), 2026-07-15, free part, read 2026-12-30.
        title: "Check its work",
        body: "It can be wrong and sound sure. One person who uses it for real work wrote: “It can mark the wrong result done.”",
        source: { label: "Build to Launch", href: "https://buildtolaunch.substack.com/p/hermes-agent-guide" },
      },
      {
        // webapp-auth docs: "Hermes is a personal agent with one owner… Everyone who signs in acts as you". podway.yaml: preview private;
        // dashboard spec "A custom domain keeps the preview public".
        title: "It is for one person",
        body: "Everyone who signs in shares the same chats, memory and tools. Its makers also say not to put a password-only sign-in on the public internet, so on Podway your Hermes opens only for you. If you press “Make public” or add your own domain, anyone can reach its sign-in page, and only the password protects it. We advise against both.",
        source: { label: "Hermes docs", href: "https://hermesagent.com/docs/user-guide/features/webapp-auth" },
      },
      {
        // docs (features/memory): MEMORY.md 2,200 + USER.md 1,375 characters.
        title: "Its memory is short",
        body: "The notes it always has in mind hold about 600 words in total. When they are full, it has to merge or drop some.",
        source: { label: "Hermes docs", href: "https://hermesagent.com/docs/user-guide/features/memory" },
      },
      {
        // `hermes connectors --help` (v1.1.2): "the app accounts Hermes uses through Nous Portal"; seen 2026-12-30.
        title: "Gmail and other app links go through its makers",
        body: "If you connect Gmail, Google Calendar or Notion on the Connections page, that link runs through Nous Research, the company behind Hermes. Chat, memory and routines work without it.",
      },
    ],
    alternatives: [
      { when: "You want to build up your assistant yourself, from a big store of add-ons", pick: "OpenClaw" },
      { when: "You want an AI chat for a team, with a login for each person", pick: "LibreChat or Open WebUI" },
      { when: "You mostly want answers from your own documents", pick: "AnythingLLM" },
    ],
    before: [
      // podway.yaml: ADMIN_PASSWORD generated, user admin.
      "Sign in as “admin”. The password is in your pod's Secrets tab.",
      // podway.yaml: OPENROUTER_API_KEY optional; without it the first screen asks for a provider.
      "Have a key for an AI model (a password-like code), for example from OpenRouter. Without one, Hermes opens and asks you to pick a provider.",
      "Set a spending limit on that key. The software is free, but the model provider bills you for what Hermes uses.",
      // podway.yaml: TELEGRAM_BOT_TOKEN + TELEGRAM_OWNER_ID; unauthorized_dm_behavior: ignore.
      "For Telegram, create a bot with @BotFather and have your numeric Telegram ID ready. The bot answers only that account.",
    ],
    guides: [{ label: "OpenClaw or Hermes Agent? Which one to use", href: "/blog/openclaw-vs-hermes" }],
    aiLine: "Then an AI admin tells you if the model or Telegram is missing, reads the code of a Hermes skill before it installs one you asked for, and takes a snapshot before every upgrade.",
    firstStep: { title: "Give Hermes its first job", how: "If Hermes asks for an AI provider, pick one first. Then type a job in plain words, for example: Every weekday at 8:00, tell me today's weather." },
    faqs: [
      {
        // docs (integrations/providers) read 2026-12-30: ChatGPT sign-in offered; Claude only on Max plus bought extra credits.
        q: "Can I use my ChatGPT or Claude plan as the model?",
        a: "Hermes offers a sign-in with a ChatGPT plan. A Claude Pro plan does not work, and Claude Max works only with extra usage credits that you buy. The simplest way is a key from OpenRouter or another provider. [See the providers list](https://hermesagent.com/docs/integrations/providers).",
      },
      {
        // compose.yaml: no Docker socket, only ./data mounted, NET_RAW/NET_ADMIN dropped. docs (security): approvals.
        q: "What can it touch on my pod?",
        a: "Its own files, not the rest of the pod. It runs in a closed-off space of its own there. It can still open web pages and run programs inside that space, and it asks you before risky commands.",
      },
      {
        // Test copy: web_search and the built-in browser ran with only a model key set.
        q: "Do I need a second key for web search?",
        a: "No. With only a model key, it searched the web and opened pages in its built-in browser.",
      },
      {
        // docs (guides/migrate-from-openclaw): preview first; cron jobs are not moved.
        q: "Can I move from OpenClaw?",
        a: "Hermes has an import tool that shows what it will copy before it starts. Scheduled jobs do not come along, so you make those again. [Read the steps](https://hermesagent.com/docs/guides/migrate-from-openclaw).",
      },
      {
        // Test copy: container removed and made again; chats, memory, skill and routine were all there. State is ./data.
        q: "Does an update wipe its memory?",
        a: "No. Chats, memory, skills and routines are stored apart from the program, so they stay when it is updated.",
      },
    ],
    related: [
      { name: "OpenClaw", href: "/host/openclaw", note: "the other popular personal assistant, on Telegram" },
      { name: "Open WebUI", href: "/host/open-webui", note: "a plain AI chat, if you don't need an agent" },
    ],
  },
  // Brief. Reader: someone who runs a website, a shop or a few services and wants to hear the moment one goes down.
  // Question: "Can I run Uptime Kuma without a server to look after?" Modelled on: the HN threads cited below and
  // the owner-approved /blog/checkmate-vs-uptime-kuma. Next step: start your Uptime Kuma.
  {
    slug: "uptime-kuma",
    name: "Uptime Kuma",
    ctaName: "Uptime Kuma",
    logo: "/selfhost-apps/uptime-kuma.svg",
    frameHost: "status.yourdomain.com",
    minSize: "mini",
    title: "Uptime Kuma Hosting with Backups and Updates | Podway",
    description:
      "Uptime Kuma checks your websites and services and alerts you on Telegram, Slack, email and 100+ more. Status pages included. One Small pod free during early access.",
    sub: "Know the moment your website or service goes down, instead of hearing it from a customer.",
    category: "UtilitiesApplication",
    // GitHub API 2026-11-20: license MIT.
    license: "MIT",
    sourceUrl: "https://github.com/louislam/uptime-kuma",
    version: "2.5.5",
    // GitHub releases 2026-11-20: 3.0.0-beta.1 is out (pre-release; the updater skips it).
    majorExample: "v3",
    // Scratch pod 2026-11-20 (Uptime Kuma 2.5.5, 2 GB): a demo bakery's 7 checks against public test sites, one
    // pointed at a .example name so it fails. Push link redacted to status.yourdomain.com; no token, IP or email on screen.
    gallery: [
      shot("uptime-kuma", "1-dashboard", "Every check at a glance, with what went down and why.", "Uptime Kuma dashboard with seven checks for a demo bakery, six up and one down"),
      shot("uptime-kuma", "2-monitor", "Response times, uptime and when the certificate expires.", "Uptime Kuma's page for one website check with a response-time chart and certificate expiry in 35 days"),
      shot("uptime-kuma", "3-status-page", "A status page you can share with customers.", "A public Uptime Kuma status page for a demo bakery saying all systems operational"),
      shot("uptime-kuma", "4-notifications", "Pick where alerts go: Telegram, Slack, email and many more.", "Uptime Kuma's Set Up Notification dialog with Telegram selected and empty token fields"),
      shot("uptime-kuma", "5-push", "A push check: your job calls this link, or you get an alert.", "Uptime Kuma's Add New Monitor form with the Push type and a hidden push link"),
      shot("uptime-kuma", "6-sign-in", "Only you can sign in. Podway creates the account first.", "Uptime Kuma's sign-in page with username and password fields"),
    ],
    why: [
      {
        // HN 47143631 (2026-02-24), re-read 2026-11-20. Scratch pod: the check page shows "Cert Exp." in days.
        title: "Certificate warnings before it is too late",
        body: "One Hacker News commenter: “Uptime Kuma supports certificate expiry notifications and will send you messages in whatever channel (e.g. e-mail, Slack, ...) you configure ahead of time.”",
        source: { label: "Hacker News", href: "https://news.ycombinator.com/item?id=47143631" },
      },
      {
        // HN 46730339 (2026-01-23), re-read 2026-11-20. Scratch pod: monitor type "Push" gives a link to call every N seconds.
        title: "Catch the job that never ran",
        body: "A push check waits for your backup or script to call it (your pod's address must be public for that). Another commenter: “if cron jobs are not running at all for some reason, the timeout will notify you.”",
        source: { label: "Hacker News", href: "https://news.ycombinator.com/item?id=46730339" },
      },
      {
        // Scratch pod 2026-11-20: the Notification Type list had 114 entries; the Monitor Type list 31 kinds (HTTP,
        // keyword, TCP port, ping, DNS, Docker, push, SMTP, databases, game servers and more).
        title: "Alerts where you already look",
        body: "When we tried it, the alert list had more than 100 services, from Telegram and Slack to email. It can check websites, ports, ping, DNS, databases and about 25 other kinds of things.",
      },
    ],
    limits: [
      {
        // GitHub #128 "Allow basic User management without permissions", open since 2021-07-30 (re-read 2026-11-20).
        title: "One login for everyone",
        body: "Uptime Kuma has a single account. A request for separate user accounts has been open since 2021.",
        source: { label: "GitHub #128", href: "https://github.com/louislam/uptime-kuma/issues/128" },
      },
      {
        // environments/uptime-kuma/podway.yaml: preview private; the owner can flip it public to expose a status page.
        title: "Status pages and push checks need a public address",
        body: "Your Uptime Kuma is private to you at first. To show a status page, or to let a job or device on another machine call a push check, make the pod's address public. The sign-in page is then reachable too, still behind the password.",
      },
      {
        // Scratch pod: the "Email (SMTP)" alert type asks for the SMTP host and login. Pods run no mail server.
        title: "Email alerts need your own email account",
        body: "Email alerts are sent over SMTP (the standard way to send email) through an account you already have. Telegram, Slack and Discord need only their own token or link.",
      },
    ],
    alternatives: [
      { when: "You also want CPU, memory and disk of your servers, or logins for a team", pick: "Checkmate" },
      { when: "You prefer checks written in a config file", pick: "Gatus" },
      { when: "You don't want to run anything yourself", pick: "a hosted service like UptimeRobot or updown.io" },
    ],
    before: [
      // podway.yaml: setup creates user admin with ADMIN_PASSWORD over Uptime Kuma's socket API before /setup can serve.
      "Sign in as “admin”. The password is in your pod's Secrets tab. Podway creates this account before anyone can open the setup page.",
      // podway.yaml kickoff: change it in Settings › Security.
      "Change the password in Settings › Security after your first sign-in.",
      "For alerts, have your Telegram bot, Slack or Discord link, or email account details ready.",
      "Run it somewhere other than the server it watches. On Podway it already has its own machine.",
    ],
    guides: [{ label: "Checkmate or Uptime Kuma? Which uptime monitor to run", href: "/blog/checkmate-vs-uptime-kuma" }],
    aiLine: "Then an AI admin gives you the first sign-in, adds a first monitor with you, and asks before any major Uptime Kuma upgrade, with a snapshot taken first.",
    firstStep: { title: "Add your first monitor", how: "In Uptime Kuma, click Add New Monitor and paste the address of a site or server you want watched." },
    // kickoff first turn: "add a first monitor?"
    faqs: [
      {
        // Push checks are called BY the device (outbound), so nothing on the home network has to be opened.
        q: "Can it check a device on my home network?",
        a: "Only what your pod can reach over the internet. For a device behind your home router, use a push check: the device calls Uptime Kuma, so you don't have to open anything on your router. Your pod's address must be public for that.",
      },
      {
        // compose.yaml: UPTIME_KUMA_DB_TYPE=sqlite, data in the kuma volume (docker data-root on /home/dev).
        q: "Does it need a separate database?",
        a: "No. It keeps everything in one SQLite file (a small built-in database) on your pod, and the nightly backups include it.",
      },
      {
        // compose.yaml: SQLite + config live in /app/data.
        q: "Can I bring my checks from another Uptime Kuma?",
        a: "Yes. Uptime Kuma keeps everything in its data folder. Copy that folder into your pod from the terminal (command line).",
      },
    ],
    related: [
      { name: "Checkmate", href: "/host/checkmate", note: "also watches your servers' CPU, memory and disk" },
      { name: "ntfy", href: "/start?app=ntfy&ref=host-uptime-kuma", note: "push notifications to your phone" },
    ],
  },
  // Brief. Reader: a small team that wants uptime checks plus server health in one place, with more than one login.
  // Question: "Can I run Checkmate without setting it up?" Modelled on: the Checkmate README and the owner-approved
  // /blog/checkmate-vs-uptime-kuma. Next step: start your Checkmate.
  {
    slug: "checkmate",
    name: "Checkmate",
    ctaName: "Checkmate",
    logo: "/selfhost-apps/checkmate.svg",
    frameHost: "monitor.yourdomain.com",
    minSize: "s",
    title: "Checkmate Hosting with Backups and Updates | Podway",
    description:
      "Checkmate watches your websites, servers and page speed, with status pages and team invites. Only people you invite can sign in. One Small pod free during early access.",
    sub: "Uptime checks, server health and status pages for a team, instead of a paid monitoring service.",
    category: "UtilitiesApplication",
    // environments/checkmate/podway.yaml + GitHub API 2026-11-20: AGPL-3.0.
    license: "AGPL-3.0",
    sourceUrl: "https://github.com/bluewave-labs/Checkmate",
    version: "v4.0.0",
    // Scratch pod 2026-11-20 (Checkmate v4.0.0, 2 GB): a demo bakery's 5 checks, the Capture agent running on the pod
    // itself as "Shop server". Emails and placeholders blanked; no IP, token or address on screen.
    gallery: [
      shot("checkmate", "1-uptime", "Your websites and services, up or down, with response times.", "Checkmate's uptime list with five checks for a demo bakery, four up and one down"),
      shot("checkmate", "2-server", "A server's CPU, memory and disk, sent by the Capture agent.", "Checkmate's server page with CPU, memory and disk gauges and usage charts"),
      shot("checkmate", "3-status-page", "A public status page for your customers.", "A public Checkmate status page for a demo bakery with three services operational"),
      shot("checkmate", "4-notifications", "Send alerts to email, Slack, Discord, Telegram and more.", "Checkmate's new notification channel form with the channel type list open"),
      shot("checkmate", "5-invite", "Invite your team. Nobody can sign up on their own.", "Checkmate's Invite team member dialog with Generate token and Send invite buttons"),
      shot("checkmate", "6-email", "Email alerts and invites go through your own email account.", "Checkmate's email settings with empty SMTP host, port and login fields"),
    ],
    why: [
      {
        // Capture README (re-read 2026-11-20): CPU, RAM, disk and temperature. Scratch pod: Capture on the pod showed
        // CPU, memory and both disks after the first 60 s check.
        title: "See inside your servers, not just up or down",
        body: "With its small Capture agent on a server, Checkmate shows CPU, memory and disk use over time. You see trouble coming, not just the moment it breaks.",
        source: { label: "Capture", href: "https://github.com/bluewave-labs/capture" },
      },
      {
        // Scratch pod: Account › Team has Invite member and Add member, with a role per person.
        title: "Made for a team",
        body: "Each person gets their own login and a role, so a colleague can look without being able to change everything.",
      },
      {
        // Checkmate README "Proven at scale", re-read 2026-11-20.
        title: "Room to grow",
        body: "Its makers write that Checkmate is “used in production to monitor 1,600+ servers on a single deployment.”",
        source: { label: "Checkmate README", href: "https://github.com/bluewave-labs/Checkmate" },
      },
    ],
    limits: [
      {
        // Capture README: Checkmate connects to the agent on port 59232 with API_SECRET; the server must accept it.
        title: "Server stats need an agent on each server",
        body: "You install Capture on every server you want to see inside, and Checkmate connects to it. That server must accept the connection from your pod.",
        source: { label: "Capture", href: "https://github.com/bluewave-labs/capture" },
      },
      {
        // Scratch pod: the Pagespeed page warns "You haven't added a Google PageSpeed API key yet ... Without it, the
        // PageSpeed monitor won't function."
        title: "Page speed scores need a Google key",
        body: "Page speed checks need your own Google PageSpeed API key (a code from Google). Without it, they don't run.",
      },
      {
        // Scratch pod: "Send invite" failed with "Failed to send invite e-mail... Please verify your settings." until
        // Settings › Email is filled in. Pods run no mail server.
        title: "Email needs your own email account",
        body: "Email alerts and invite emails go through an SMTP account (the standard way to send email) that you add in Settings. Slack, Discord and Telegram alerts work without it.",
      },
      {
        // podway.yaml: preview private; register needs an invite once the superadmin exists.
        title: "Your team and status page need a public address",
        body: "Checkmate is private to you at first. To let colleagues sign in, or to show a status page, make the pod's address public. Signing in still needs a password, and nobody can join without your invite.",
      },
      {
        // compose.yaml: the app + MongoDB 8.0. podway.yaml: minSize s.
        title: "Heavier than Uptime Kuma",
        body: "It runs with its own database, so it needs a Small pod. Uptime Kuma fits on the smallest.",
      },
    ],
    alternatives: [
      { when: "You want the most alert types and checks on the smallest plan", pick: "Uptime Kuma" },
      { when: "You prefer checks written in a config file", pick: "Gatus" },
      { when: "You want dashboards for every metric you collect", pick: "Grafana with Prometheus" },
    ],
    before: [
      // podway.yaml: setup registers admin@example.com as superadmin with ADMIN_PASSWORD before anyone can reach it.
      "Sign in with the email “admin@example.com”. The password is in your pod's Secrets tab. Podway creates this super admin before anyone can sign up.",
      // podway.yaml kickoff: Checkmate wants upper and lower case, a digit and a symbol.
      "Change the email and password in your profile. Checkmate wants upper and lower case, a digit and a symbol.",
      "Add people from Account › Team. After the first account, nobody can join without your invite.",
      "To see inside a server, install the Capture agent on it and let your pod connect to it.",
    ],
    guides: [{ label: "Checkmate or Uptime Kuma? Which uptime monitor to run", href: "/blog/checkmate-vs-uptime-kuma" }],
    aiLine: "Then an AI admin sets up the first monitor for the site or server you name, asks where alerts should go, and points alert links at your own domain when you add one.",
    faqs: [
      {
        // Scratch pod 2026-11-20: Invite member › Generate token showed "Invite link"; Send invite needs email settings.
        q: "Can I invite someone before email is set up?",
        a: "Yes. In Account › Team, enter their email and click Generate token. Send them the invite link yourself.",
      },
      {
        // Scratch pod: creating a Docker check answered "Docker host must be a socket path, a TLS daemon URL, or a
        // Capture /metrics/docker endpoint".
        q: "Can it watch Docker containers?",
        a: "Yes, through the Capture agent or a secure (TLS) connection to Docker on the server that runs them.",
      },
      {
        // compose.yaml: MongoDB with its data in the mongo-data volume (docker data-root on /home/dev).
        q: "Where are my checks stored?",
        a: "In a MongoDB database on your pod. The nightly backups include it.",
      },
    ],
    related: [
      { name: "Uptime Kuma", href: "/host/uptime-kuma", note: "lighter, one login, on the smallest plan" },
      { name: "ntfy", href: "/start?app=ntfy&ref=host-checkmate", note: "push notifications to your phone" },
    ],
  },
  // Brief. Reader: someone who writes docs or diagrams as text (PlantUML, C4, D2) and doesn't want them sent to a
  // public renderer. Question: "Can I have my own Kroki?" Modelled on: the HN threads cited below. Next step: start your Kroki.
  {
    slug: "kroki",
    name: "Kroki",
    ctaName: "Kroki",
    logo: "/selfhost-apps/kroki.png",
    frameHost: "diagrams.yourdomain.com",
    minSize: "s",
    title: "Kroki Hosting with Backups and Updates | Podway",
    description:
      "Kroki turns diagram text into images: PlantUML, C4, D2, BPMN, Excalidraw and more, at your own private address. No Mermaid. One Small pod free during early access.",
    sub: "Turn diagram text into images from your own address, instead of sending your diagrams to a public service.",
    category: "DeveloperApplication",
    // environments/kroki/podway.yaml + GitHub API 2026-11-20: MIT.
    license: "MIT",
    sourceUrl: "https://github.com/yuzutech/kroki",
    version: "0.36.0",
    galleryNote: "Shots 2 to 6: the text we sent on the left, the image our Kroki returned on the right.",
    // Scratch pod 2026-11-20 (Kroki 0.36.0, 2 GB): demo bakery diagrams POSTed to /<type>/svg on the pod; each image
    // is the SVG the pod returned, shown next to its source text (the side-by-side page is ours, Kroki has no editor).
    gallery: [
      shot("kroki", "1-home", "Kroki's start page. Mermaid and diagrams.net are listed but not installed here.", "Kroki's start page listing the diagram formats it supports and their versions"),
      shot("kroki", "2-sequence", "PlantUML text in, a sequence diagram out.", "PlantUML text for a bakery order on the left and the rendered sequence diagram on the right"),
      shot("kroki", "3-c4", "A C4 architecture diagram from a few lines.", "C4 PlantUML text on the left and a container diagram of a bakery's systems on the right"),
      shot("kroki", "4-d2", "D2: a short text file becomes a system sketch.", "D2 text on the left and a diagram of a customer, a shop website, an orders API and a database on the right"),
      shot("kroki", "5-bpmn", "BPMN process diagrams from standard XML.", "BPMN XML on the left and a process diagram with a stock check and two outcomes on the right"),
      shot("kroki", "6-excalidraw", "Excalidraw drawings, rendered from their saved file.", "Excalidraw JSON on the left and a hand-drawn style diagram of four boxes on the right"),
    ],
    why: [
      {
        // HN 46814820 (2026-01-29), re-read 2026-11-20.
        title: "Keep your diagrams off a public server",
        body: "One Hacker News commenter: “Kroki is a web-service. To use it in a web page means adding a dependency to an external provider (a free service exists, but asks for fundings). An alternative is self-hosting by running a Kroki container.”",
        source: { label: "Hacker News", href: "https://news.ycombinator.com/item?id=46814820" },
      },
      {
        // Scratch pod 2026-11-20, timed on the pod: plantuml 0.03 s, c4plantuml 0.19-0.39 s, graphviz 0.02 s, d2 0.05 s,
        // bpmn 0.28 s, excalidraw 0.09 s.
        title: "Many diagram languages, one address",
        body: "When we tried it, PlantUML, C4, Graphviz, D2, BPMN and Excalidraw all came back fast from the same address.",
      },
      {
        // HN 49174345 (2026-08-04), re-read 2026-11-20.
        title: "Your tools can draw for you",
        body: "The AI admin on your pod can send it text and get a picture back. One commenter: “I used Claude code that I pointed at local Kroki instance for rendering.”",
        source: { label: "Hacker News", href: "https://news.ycombinator.com/item?id=49174345" },
      },
    ],
    limits: [
      {
        // podway.yaml: Mermaid's companion is one more headless Chromium and does not fit a Small pod; kickoff: it needs
        // Medium first. Scratch pod: POST /mermaid/svg answered "Error 503: Connection refused".
        title: "No Mermaid",
        body: "Mermaid needs its own browser, which does not fit a Small pod. It needs a Medium pod first.",
      },
      {
        // podway.yaml: no login or token, preview private; tools on other machines cannot call a private address.
        title: "No login, so it stays private",
        body: "Kroki has no password. Only you, signed in to Podway, can reach it, so a docs build on another machine cannot use it. If you make the address public, anyone who finds it can.",
      },
      {
        // Scratch pod: the start page lists formats and versions only; there is no editor.
        title: "No editor",
        body: "Kroki is an address your tools call, not an app you draw in. You write the text in your own editor.",
      },
      {
        // HN 41988190 (2024-10-29), re-read 2026-11-20.
        title: "Long links",
        body: "A link can carry the diagram text inside it. A commenter warns: “URLs can be quite long since the source is embedded in the URL.”",
        source: { label: "Hacker News", href: "https://news.ycombinator.com/item?id=41988190" },
      },
    ],
    alternatives: [
      // HN 46814820: Mermaid converts in the page, "fast and local".
      { when: "You only use Mermaid", pick: "Mermaid itself, which draws in the browser" },
      { when: "You'd rather draw by hand", pick: "Excalidraw" },
      { when: "You want a drag-and-drop editor", pick: "diagrams.net" },
    ],
    before: [
      "There is no account to set up. Only you, signed in to Podway, can open your Kroki.",
      // podway.yaml kickoff: POST text to <address>/<type>/svg, or GET with the encoded text in the link.
      "Send diagram text to your address plus the type and format, like /plantuml/svg, and you get the image back.",
      // compose.yaml: KROKI_SAFE_MODE secure (no file reads, no URL fetches).
      "A diagram cannot read files on the pod or fetch other links, even if you make the address public.",
    ],
    aiLine: "Then an AI admin renders a diagram you already have to prove it works, explains what a public address would mean before changing it, and keeps the bpmn and excalidraw companions on the same version after an upgrade.",
    faqs: [
      {
        // podway.yaml descriptionLong + kickoff.
        q: "Which formats work?",
        a: "PlantUML, C4, Graphviz, D2, Ditaa, Structurizr, Vega, WaveDrom, BPMN, Excalidraw and more. Mermaid and diagrams.net are not installed.",
      },
      {
        // podway.yaml kickoff: Kroki is stateless, no database, no volume.
        q: "Does it keep my diagrams?",
        a: "No. Kroki stores nothing. It draws the image and keeps no copy of the text.",
      },
      {
        // Scratch pod: all six test formats returned SVG; descriptionLong: SVG or PNG.
        q: "SVG or PNG?",
        a: "Ask for /svg or /png after the diagram type, like /plantuml/png. SVG works for every format. PNG works for some, but not D2, BPMN or Excalidraw.",
      },
    ],
    related: [
      { name: "Wiki.js", href: "/start?app=wikijs&ref=host-kroki", note: "a wiki for your team's docs" },
      { name: "Excalidraw", href: "/start?app=excalidraw&ref=host-kroki", note: "draw diagrams by hand in the browser" },
    ],
  },
  // Brief. Reader: someone who has to send a password or a file to a client or colleague and doesn't want it sitting in
  // email or chat. Question: "Can I run my own Password Pusher?" Modelled on: the HN threads cited below. Next step:
  // start your Password Pusher.
  {
    slug: "password-pusher",
    name: "Password Pusher",
    ctaName: "Password Pusher",
    logo: "/selfhost-apps/password-pusher.png",
    frameHost: "pw.yourdomain.com",
    minSize: "s",
    title: "Password Pusher Hosting with Backups and Updates | Podway",
    description:
      "Password Pusher shares passwords and files through links that expire after a set number of views or days. Only you create links. One Small pod free during early access.",
    sub: "Send a password or a file through a link that deletes itself, instead of leaving it in email or chat.",
    category: "SecurityApplication",
    // environments/password-pusher/podway.yaml + GitHub API 2026-11-20: Apache-2.0.
    license: "Apache-2.0",
    sourceUrl: "https://github.com/pglombardo/PasswordPusher",
    version: "2.17.3",
    // Scratch pod 2026-11-20 (Password Pusher 2.17.3, 2 GB): a demo Wi-Fi password. Links redacted to
    // pw.yourdomain.com, the push token masked and the QR code blurred; no email or IP on screen.
    gallery: [
      shot("password-pusher", "1-new-push", "Paste the secret and choose when the link expires.", "Password Pusher's new push form with a demo Wi-Fi password, 2 days and 2 views"),
      shot("password-pusher", "2-share-link", "Copy the link, or a ready message to send with it.", "Password Pusher's Push Created page with a hidden link, a blurred QR code and a message to share"),
      shot("password-pusher", "3-files", "Send up to 10 files the same way.", "Password Pusher's Files tab with a file picker and the same expiry settings"),
      shot("password-pusher", "4-revealed", "What your recipient sees: blurred until they choose to reveal it.", "The recipient's page with a blurred password, a copy button and a delete button"),
      shot("password-pusher", "5-audit", "See if the link was opened, and expire it early.", "Password Pusher's audit log showing one successful view and an Expire Now button"),
      shot("password-pusher", "6-sign-in", "No sign-up page. Only accounts you make can create links.", "Password Pusher's log-in page with email and password fields and no sign-up link"),
    ],
    why: [
      {
        // HN 41420865 (2024-09-01), re-read 2026-11-20.
        title: "Links that expire on their own",
        body: "One Hacker News commenter: “It's open source, can be self-hosted, and has options like expire link after n loads or days.”",
        source: { label: "Hacker News", href: "https://news.ycombinator.com/item?id=41420865" },
      },
      {
        // HN 35259560 (2023-03-22), re-read 2026-11-20. Scratch pod: the audit log counts successful and failed views.
        title: "Know if it was opened",
        body: "The audit log shows each view. Another commenter likes that self-hosting “offers a way for the user to detect, whether their password has been seen before.”",
        source: { label: "Hacker News", href: "https://news.ycombinator.com/item?id=35259560" },
      },
      {
        // HN 44826173 (2025-08-07), re-read 2026-11-20.
        title: "Simple to use",
        body: "A third commenter calls it the best tool they've found for handing out passwords: it “just works, nice set of sane features and defaults.”",
        source: { label: "Hacker News", href: "https://news.ycombinator.com/item?id=44826173" },
      },
    ],
    limits: [
      {
        // HN 23638516 (2020-06-25), re-read 2026-11-20. Scratch pod: the "1-click Retrieval Step" option "Helps to avoid
        // chat systems and URL scanners from eating up views."
        title: "Link previews can use up a view",
        body: "One user sent a 1-view link over Signal, and Signal's preview opened it first. Leave the 1-click step on (it is on by default) for links you send through chat apps.",
        source: { label: "Hacker News", href: "https://news.ycombinator.com/item?id=23638516" },
      },
      {
        // compose.yaml: PWP__DISABLE_SIGNUPS true; podway.yaml kickoff: the admin creates extra accounts from the terminal.
        title: "Only you create links",
        body: "Sign-ups are off. To let a colleague create links too, the AI admin adds their account from the terminal (command line).",
      },
      {
        // compose.yaml: PWPUSH_MASTER_KEY, generated per pod, encrypts every push on the server.
        title: "Encrypted on your pod, not in the browser",
        body: "Each password or note is stored encrypted with a key made for your pod alone. Files are stored on your pod as they are. The browser sends everything in plain form over HTTPS, and your pod does the encrypting.",
      },
    ],
    alternatives: [
      { when: "You want to keep passwords, not just hand them over", pick: "Vaultwarden" },
      { when: "You want secrets encrypted in the browser, so the server never sees them", pick: "PrivateBin" },
      // HN 43644522: "online version here https://pwpush.com/".
      { when: "You'd rather not host anything", pick: "pwpush.com, the hosted version" },
    ],
    before: [
      // podway.yaml: setup creates admin@example.com (admin) with ADMIN_PASSWORD before the first-run page can serve.
      "Sign in with the email “admin@example.com”. The password is in your pod's Secrets tab. Podway creates this account before anyone else can.",
      "Change the email and password in your account settings after your first sign-in.",
      // podway.yaml: preview private; compose: opening a push needs no account.
      "The people you send links to need no account, but they must reach your pod. Make its address public in the dashboard. Creating links still needs your sign-in.",
    ],
    guides: [{ label: "Password Pusher or Bitwarden Send? Which to use to share a password", href: "/blog/password-pusher-vs-bitwarden-send" }],
    aiLine: "Then an AI admin creates an account for anyone who should create pushes, sends a first test secret with you, and upgrades with a snapshot first.",
    faqs: [
      {
        // Scratch pod: the Files tab says "You can upload up to 10 files per push". compose: PWP__FILES__STORAGE local.
        q: "Can I send files?",
        a: "Yes. The Files tab takes up to 10 files per push, with the same expiry rules. The files are kept on your pod until the push expires.",
      },
      {
        // Scratch pod Files tab: "Once expired, all files and content of the push will be deleted immediately and
        // entirely. An audit log of activity will be available."
        q: "What happens when a push expires?",
        a: "The secret and its files are deleted. The audit log stays, so you can still see when it was opened.",
      },
      {
        // Scratch pod: the new push form has a Passphrase field.
        q: "Can I add a second lock?",
        a: "Yes. Set a passphrase on the push and tell it to the person another way, like by phone.",
      },
    ],
    related: [{ name: "Vaultwarden", href: "/host/vaultwarden", note: "a password manager for the passwords you keep" }],
  },  // Brief (GTM v2 draft 2026-11-29, prose: "lots of facts good, just lists of facts bad"). Reader: someone who
  // wants their own devices and home server on one private network with the Tailscale apps. Facts: dev fact-check
  // 2026-11-29 (version pins, public surface, relays, Terms section 4); updates sentence = UPGRADE_MINOR_STEP
  // (control-plane spec: Smart updates), live in image 0.8.139. Shots: test pod 2026-11-30, three throwaway
  // Tailscale clients (no routes, no exit node), Headplane light theme, pod address and keys redacted.
  {
    slug: "headscale",
    name: "Headscale",
    ctaName: "Headscale",
    logo: "/selfhost-apps/headscale.svg",
    frameHost: "net.yourdomain.com",
    minSize: "s",
    title: "Headscale Hosting with Backups and Updates | Podway",
    description:
      "Your own Headscale, the open-source server for the Tailscale apps: one private network for your laptop, phone and servers. One Small pod free during early access.",
    sub: "Your own private network for your laptop, phone and servers. It uses the free Tailscale apps. Headscale runs on your own pod, Podway keeps it backed up and updated, and you decide which devices join.",
    category: "UtilitiesApplication",
    license: "BSD-3-Clause",
    sourceUrl: "https://github.com/juanfont/headscale",
    version: "0.29.8",
    // compose.yaml pins ghcr.io/tale/headplane:0.8.2.
    galleryNote: "Web dashboard by Headplane (MIT), new pods start on Headplane 0.8.2",
    gallery: [
      shot("headscale", "1-devices", "Your laptop, phone and home server on one private network.", "Headplane's machine list with three connected devices: home-server, laptop and phone, each with a private 100.64 address"),
      shot("headscale", "2-add-device", "Add a device with one command, or paste the key its Tailscale app shows.", "Headplane's Register Machine Key dialog with the tailscale up command pointing at your pod's address"),
      shot("headscale", "3-login-key", "Make a login key for a device, used once and then expired.", "Headplane's Generate auth key dialog with the user, expiry and reusable options"),
      shot("headscale", "4-device-detail", "Each device's private addresses. No exit node, no routes to the internet.", "Headplane's device page for home-server with no approved routes and no exit node"),
      shot("headscale", "5-users", "One user for you, with your devices under it.", "Headplane's users page with the admin sign-in and one Headscale user with connected devices"),
      shot("headscale", "6-phone", "The dashboard works on your phone too.", "Headplane's machine list on a phone screen with three connected devices"),
    ],
    why: [],
    limits: [],
    alternatives: [],
    before: [],
    sections: [
      {
        heading: "Private access to your own apps",
        blocks: [
          "Some things should never sit on the open internet: the admin page of an app, a home server, a database, a NAS. Headscale puts your devices on one private network. Your laptop, your phone and your servers get private addresses and reach each other as if they were in the same room. Only the devices you approve can reach what you keep off the public internet.",
          "Say you run a server at home. You install the free Tailscale app on it, on your laptop and on your phone, point each one at your pod, and approve them in the dashboard. From then on, your phone on café Wi-Fi opens your home server at its private address, and that server never has a port open to the internet. Your other Podway pods can join the same network too: ask their AI agent to install the Tailscale app.",
        ],
      },
      {
        heading: "Why people pick it",
        blocks: [
          "You keep the Tailscale apps you know and run the server that connects your devices yourself. One Hacker News commenter put it simply: it \"[uses the Tailscale client without their SaaS being involved](https://news.ycombinator.com/item?id=50015667).\" Others like not depending on a company's free plan that could change. Tailscale itself is relaxed about it: one of Headscale's active maintainers [works at Tailscale](https://github.com/juanfont/headscale).",
          "A restart or an update of the server doesn't cut your network. [Existing connections keep working](https://tailscale.com/docs/reference/coordination-server-down); only new sign-ins, key renewals and changes to access rules wait until it is back.",
        ],
      },
      {
        heading: "What to know first",
        blocks: [
          "Headscale is not all of Tailscale. Funnel (putting a device on the public internet), App Connectors and network flow logs are [missing](https://raw.githubusercontent.com/juanfont/headscale/v0.29.8/docs/about/features.md), and access rules can't use groups from a sign-in provider. File sending (Taildrop) works. The project is open about its scope: one private network, \"[suitable for a personal use, or a small open-source organisation](https://headscale.net/stable/about/faq/).\" On Podway that means up to 20 devices.",
          "Each device needs one extra step at setup. In the Tailscale app you choose a custom server and paste your pod's address. On [Android](https://headscale.net/stable/usage/connect/android/) and [iPhone or Mac](https://headscale.net/stable/usage/connect/apple/) it is in the app's settings; on [Windows](https://headscale.net/stable/usage/connect/windows/) it is one command.",
          "Your devices connect directly to each other when they can. When they can't, traffic between them goes through Tailscale's free public [relay servers](https://headscale.net/stable/ref/derp/). It stays encrypted end to end, so the relays can't read it, but a relayed link can be slower than a direct one.",
          "Finally, this is for your own access. Podway's terms say a private-network app \"is for your own access to your own devices and pods.\" So exit nodes are off: you can't send all your browsing through the pod, and you can't share the network with other people. If you want a VPN for hiding your traffic, this isn't it.",
        ],
      },
      {
        heading: "Headscale or something else?",
        blocks: [
          {
            head: ["If you…", "Pick"],
            rows: [
              ["don't want to run a server, and 6 users is enough", "[Tailscale free plan](https://tailscale.com/pricing)"],
              ["need Funnel or App Connectors", "Tailscale"],
              ["want the Tailscale apps on your own server, for up to 20 devices", "**Headscale on Podway**"],
              ["connect only 2 or 3 devices", "plain WireGuard: \"[a single short text file with keys](https://news.ycombinator.com/item?id=50024215)\""],
              ["want open source for both the server and the apps", "NetBird"],
            ],
          },
        ],
      },
      {
        heading: "Getting started",
        blocks: [
          [
            "Open the dashboard at **your address/admin**. The password is in your pod's Secrets tab.",
            "Install the Tailscale app on a device, choose a custom server, and paste your pod's address.",
            "Approve the device in the dashboard, or ask the AI admin to do it.",
          ],
          "The access rules are fixed in the dashboard for safety, so nobody can turn on exit nodes by accident. To change which devices can reach each other, ask the AI admin.",
          "Your pod's address is public, so your devices can reach the server from anywhere. It serves only Headscale (the service your Tailscale apps sign in to, plus its key-protected API) and the password-protected dashboard. Your devices themselves stay private.",
        ],
      },
      {
        heading: "How Podway runs it",
        blocks: [
          // Updates: app.manifest UPGRADE_MINOR_STEP=1 (control-plane spec: Smart updates); majors are RISKY = owner.
          "Headscale runs on its own small machine with HTTPS, and you can add your own domain. Podway backs it up every night (7 daily and 4 weekly copies), including your device list and keys, and does restores for you on request. A health check runs every 5 minutes; if Headscale stops answering, Podway restarts it and emails you. Once a week Podway checks for a safe update: it first finishes the fixes for the version you run, then moves up one version at a time, because Headscale must not skip versions, and it takes a snapshot (a restore point) before every step. Big new versions wait for you.",
          "If you connect your own Claude Pro/Max or Codex plan, an AI admin works next to it: it approves new devices, creates login keys, writes access rules with you, and upgrades with a snapshot first.",
        ],
        cta: "Start my Headscale",
      },
    ],
    faqs: [
      { q: "Is this a VPN?", a: "It is a private network between your own devices and apps. It is not a VPN for hiding your browsing: exit nodes are off." },
      {
        q: "Does Tailscale see my traffic?",
        a: "Its relays can forward your traffic, but it is encrypted between your devices, so they can't read it. The server that knows your device list is your pod, not Tailscale.",
      },
      {
        q: "Can friends or family use it?",
        a: "No. It is for your own access to your own devices and pods. Don't share access, run exit nodes or proxies for others, or resell it.",
      },
      {
        q: "What happens if the pod is down?",
        a: "Existing connections usually keep working. New sign-ins, key renewals and access-rule changes wait until it is back.",
      },
    ],
    related: [],
  },
];

/** Text without the inline marks (`code`, [label](url), **bold**), for structured data and word counts. */
export const plainText = (s: string) => s.replaceAll("`", "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replaceAll("**", "");

/** The FAQ as shown: the app's own answers, then the site-wide "Do I need a Claude plan?" (same text everywhere). */
export function hostFaqs(app: Pick<HostApp, "faqs">): HostFaq[] {
  return [...app.faqs, CLAUDE_PLAN_FAQ];
}

export function hostApp(slug: string): HostApp | undefined {
  return HOST_APPS.find((a) => a.slug === slug);
}

export function hostPriceUsd(app: Pick<HostApp, "minSize">): number {
  return POD_TIERS[app.minSize].monthlyUsd;
}

export function hostUrl(app: Pick<HostApp, "slug">): string {
  return `${HOST_BASE}/host/${app.slug}`;
}

export function hostStartHref(app: Pick<HostApp, "slug">): string {
  return `/start?app=${app.slug}&ref=host-${app.slug}`;
}

/** "How Podway runs it": the same four checks on every page, said once. */
export function hostRuns(app: Pick<HostApp, "name" | "majorExample">): string[] {
  return [
    "Runs on its own small machine, with HTTPS (a secure connection). Add your domain if you want one.",
    "Nightly backups (7 daily + 4 weekly). Podway does restores for you on request.",
    `A health check every 5 minutes. If ${app.name} stops answering, Podway restarts it and emails you.`,
    `Safe weekly updates to the stable version. Podway takes a snapshot (a restore point) first and can roll back. Betas are skipped, and major versions${app.majorExample ? ` (like ${app.majorExample})` : ""} are never automatic.`,
  ];
}

/** SoftwareApplication + BreadcrumbList + FAQPage. No ratings: there are no real reviews. The offers are
 * Podway's hosting (one Small pod free during early access, then from the app's smallest size), not the app itself. */
export function hostJsonLd(app: HostApp) {
  const url = hostUrl(app);
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "SoftwareApplication",
        "@id": `${url}#app`,
        name: app.name,
        applicationCategory: app.category,
        operatingSystem: "Web",
        url,
        description: app.description,
        image: app.gallery.map((g) => `${HOST_BASE}${g.src}`),
        license: app.license,
        offers: [
          { "@type": "Offer", name: "One Small pod during early access", price: 0, priceCurrency: "USD", seller: { "@type": "Organization", name: "Podway", url: HOST_BASE } },
          {
            "@type": "Offer",
            name: "More pods",
            priceSpecification: { "@type": "UnitPriceSpecification", minPrice: hostPriceUsd(app), priceCurrency: "USD", unitText: "MONTH" },
            seller: { "@type": "Organization", name: "Podway", url: HOST_BASE },
          },
        ],
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Podway", item: `${HOST_BASE}/` },
          { "@type": "ListItem", position: 2, name: "Apps", item: `${HOST_BASE}/#apps` },
          { "@type": "ListItem", position: 3, name: app.name, item: url },
        ],
      },
      {
        "@type": "FAQPage",
        mainEntity: hostFaqs(app).map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: plainText(f.a) } })),
      },
    ],
  };
}
