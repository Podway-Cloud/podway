/**
 * Minimal file-free blog: posts are data here, rendered by app/blog. No MDX/CMS dependency —
 * cornerstone SEO content lives in one typed place and drops into the sitemap automatically.
 * Bodies are markdown-lite (## headings, - lists, blank-line paragraphs) — see BlogBody.
 *
 * NOTE (velsa): the two seed posts are FIRST DRAFTS in Podway's honest voice (no overclaiming,
 * per the landing spec). Edit the copy / add posts freely — the plumbing (routes, metadata,
 * JSON-LD, sitemap) needs no changes.
 */
import { FREE_OFFER } from "./free-offer";
import { hostApp } from "./host-pages";

export interface BlogPost {
  slug: string;
  title: string;
  description: string;
  /** ISO date; drives ordering + <time> + sitemap lastmod. */
  date: string;
  tags: string[];
  /** ISO date of the last fact check; shown as "Updated <date>" and used as dateModified/lastmod. */
  updated?: string;
  /** A short "what we tested on" line above the body. */
  testedOn?: string;
  /** Up to 4 key numbers shown under the title, e.g. { value: "$0.026", label: "100 documents" }. Each must be
   * stated in the body. */
  stats?: { value: string; label: string }[];
  /** An app post's end button (and `alt` second app), used by the fallback next step (`nextStepFor`); its href
   * (/host/<app> or /start?app=<app>) also names the app. */
  cta?: { lead: string; label: string; href: string; /** A second page, for a post about two apps. */ alt?: { label: string; href: string } };
  /** The ONE next step, shown as a compact block after the part that answers the question (after the first
   * paragraph, or before the `## ` heading named in `before`) and again at the end. Every Podway mention says what the AI
   * agent does (content rulebook). Without it the post gets `nextStepFor`'s category fallback. */
  nextStep?: NextStep;
  /** Visible FAQ after the body, mirrored exactly into FAQPage JSON-LD. A post whose `## 1. …` headings are
   * steps also gets HowTo JSON-LD built from them. */
  faqs?: { q: string; a: string }[];
  body: string;
}

/** Every post's byline, "By Itzhak, founder of Podway" (founder confirmed 2026-11-16), and its JSON-LD author. */
export interface NextStep {
  title: string;
  /** One sentence. */
  text: string;
  label: string;
  /** Where the button goes; `nextStepFor` adds ref=blog-<slug>. */
  href: string;
  /** The `## ` heading (its text) the top block sits before. Default: right after the answer (the first paragraph). */
  before?: string;
  /** No top block, end only (a low-fit post: GTM, 2026-12-06). */
  noTop?: boolean;
  /** Show the free-offer line under the button. */
  offer?: boolean;
  /** A second app's button, end block only (a post about two apps). */
  alt?: { label: string; href: string };
}

/** `href` with ref=blog-<slug> (first-touch attribution, proxy.ts), unless it already has a ref. */
export function withBlogRef(href: string, slug: string): string {
  return /[?&]ref=/.test(href) ? href : `${href}${href.includes("?") ? "&" : "?"}ref=blog-${slug}`;
}

/** The post's next step with its ref: its own `nextStep`, else by category. An app post (its `cta` names the app,
 * or a tag is a /host app) → its `cta` button as it was, else that app's /host page; anything else is a Claude Code post → the pod page. Both are
 * end-only (no top block): GTM put the top box only on posts where an always-on computer IS the fix.
 * ponytail: the fallback text repeats across posts about the same app; give a post its own nextStep to fix. */
export function nextStepFor(post: BlogPost): NextStep {
  const ref = (s: NextStep): NextStep => ({ ...s, href: withBlogRef(s.href, post.slug), alt: s.alt && { ...s.alt, href: withBlogRef(s.alt.href, post.slug) } });
  if (post.nextStep) return ref(post.nextStep);
  const fromCta = post.cta?.href.match(/^\/host\/([\w-]+)|[?&]app=([\w-]+)/);
  const app = hostApp(fromCta?.[1] ?? fromCta?.[2] ?? "") ?? post.tags.map(hostApp).find(Boolean);
  if (app) {
    return ref({
      title: post.cta?.lead || `Run your own ${app.name}`,
      text: app.aiLine?.replace(/^Then an AI admin/, "On Podway, with your Claude or Codex plan connected, the pod's AI admin") ?? app.sub,
      label: post.cta?.label ?? `Start ${app.ctaName}`,
      href: post.cta?.href ?? `/host/${app.slug}`,
      alt: post.cta?.alt,
      noTop: true,
    });
  }
  return ref({
    title: "Keep Claude Code running when your laptop sleeps",
    text: "On a Podway pod, Claude Code runs on its own cloud computer that never sleeps; you tell it from the Claude app what to build, and it installs what the project needs there.",
    label: "See how a pod works",
    href: "/agent-computer",
    noTop: true,
  });
}

export const BLOG_BYLINE = { name: "Itzhak", role: "founder of Podway" };

const POSTS: BlogPost[] = [
  {
    // Rewrite (GTM, .scratch/rewrite/free-stirling-pdf.md) shipped verbatim 2026-12-13, owner-approved; replaces the timed step-by-step guide.
    // Evidence: timed cold run 13 Dec 2026, Stirling-PDF 3.1.0 on a Small pod; merge, compress and OCR exercised. No card wording (owner rule).
    // Description trimmed from 169 to 152 chars ("own" and ", and without setting up a server" -> ", Acrobat or a server to set up").
    // Images: the draft's B1 first screen -> 4-stirling-tools.webp, B4 OCR -> 7-ocr.webp; 1-3, 5, 6 stay on disk, unused.
    // "on Podway we switch that off": SYSTEM_ENABLEANALYTICS=false in environments/stirling-pdf/compose.yaml.
    // No /host/stirling-pdf page, so the category fallback would send this post to /agent-computer: the end block is set here (end only, like the fallback).
    nextStep: {
      title: "Run your own Stirling-PDF",
      text: "On Podway, with your Claude or Codex plan connected, the pod's AI admin checks the app's health, takes a backup before a change, and applies safe updates.",
      label: "Start your Stirling-PDF",
      href: "/start?app=stirling-pdf&size=s",
      noTop: true,
    },
    slug: "free-stirling-pdf",
    title: "Stirling-PDF: edit private PDFs without uploading them anywhere",
    description:
      "Merge, compress and OCR PDFs on your private Stirling-PDF, without iLovePDF, Acrobat or a server to set up. What it does well, and where it falls short.",
    date: "2026-12-13",
    updated: "2026-12-13",
    tags: ["stirling-pdf", "self-host"],
    testedOn: "Tested on: 13 December 2026, Stirling-PDF 3.1.0 on a Small pod (2 vCPU, 2 GB RAM, 12 GB disk). We timed a cold start, with no cached image.",
    body: `You have a signed contract, a scan of your passport and three invoices, and you need them as one small PDF by tonight. The quick way is a free website like iLovePDF. But that means uploading your passport to someone else's server. The other way is Acrobat, at about $20 a month for something you do twice a month.

There is a third way: Stirling-PDF, a free, open-source PDF toolbox that runs on a server you own. Your files go to that server, get processed there, and go nowhere else. It merges, splits, compresses, rotates, redacts, converts and runs OCR on scans. The usual catch is the setup: Docker, a server, a login, a domain with HTTPS.

## What it looks like on Podway

You pick Stirling-PDF on Podway, name it and wait. In our test it was ready in about three and a half minutes. There is nothing to install and no password to set: your private link opens straight onto the tools, and only you can open it while you are signed in to Podway.

We merged two documents into one in about a second. We compressed a 2.5 MB scan down to 413 KB in about four seconds. We gave it a scanned letter with no text in it, and OCR gave back a searchable PDF with the exact words in a few seconds.

![Stirling-PDF's tool list, the first thing you see](/blog/free-stirling-pdf/4-stirling-tools.webp "No login and no setup: the link opens straight onto the tools.")

![A scanned letter after OCR, now searchable](/blog/free-stirling-pdf/7-ocr.webp "OCR turned a scan into text you can search and copy.")

## Is it safe for private files?

Your files are uploaded to your own pod, not to a shared website. Nobody else has the link. That is the main reason people self-host it. Stirling-PDF also sends anonymous usage statistics by default; on Podway we switch that off for you.

## Where it falls short

It is not Acrobat. Editing the text inside a PDF and filling in forms are still the most-requested features on its GitHub, so don't count on them. On a bad, crooked scan, Acrobat's OCR is better. And it needs memory: our Small pod handled merge, compress and OCR fine, but converting Word or Excel files is heavier, and we didn't test that.

## Who looks after it

On Podway, the pod checks Stirling every five minutes and restarts it if it stops. Once a week it updates Stirling, after a snapshot, and rolls back if the new version fails. Big new versions wait for you.

During early access, one Small pod is free.`,
  },
  {
    // Rewrite (GTM, .scratch/rewrite/free-uptime-kuma.md) shipped verbatim 2026-12-13, owner-approved; replaces the timed step-by-step guide.
    // Evidence: timed cold run 13 Dec 2026, Uptime Kuma 2.5.5 on a Small pod (answering 82 s); 2 monitors added. No card wording (owner rule).
    // Description trimmed from 156 to 152 chars ("the false alarms" -> "false alarms").
    // Images: the draft's B4 dashboard -> 7-two-monitors.webp; the other shots stay on disk, unused.
    // No cta/nextStep: the end block is nextStepFor's /host/uptime-kuma fallback.
    slug: "free-uptime-kuma",
    title: "Uptime Kuma: know when your site is down, without running a server",
    description:
      "Uptime Kuma pings your sites and alerts your phone when one goes down. Run it off your own network, without a server to babysit, and avoid false alarms.",
    date: "2026-12-13",
    updated: "2026-12-13",
    tags: ["uptime-kuma", "self-host"],
    testedOn: "Tested on: 13 December 2026, Uptime Kuma 2.5.5 on a Small pod (2 vCPU, 2 GB RAM, 12 GB disk). We timed a cold start, with no cached image.",
    body: `Your shop's website went down on Saturday night. You found out on Monday, from a customer. A monitor would have told you within minutes.

Uptime Kuma is that monitor: free, open source and very popular with people who run a website, a small business app or a homelab. It checks your sites every minute and sends an alert to Telegram, Discord, email or about 90 other services when one stops answering. It can also show a public status page.

## The catch: where do you run it?

Uptime Kuma must run somewhere other than the thing it watches. If it sits on the same server or home network as your site, it goes down with it and tells no one. So people end up renting a small server just for the monitor, and then that server needs updates and care.

## What it looks like on Podway

You pick Uptime Kuma, name it and wait. In our test it was answering in 82 seconds. During early access, one Small pod is free. It runs on its own computer in the cloud, outside your network, so it keeps watching when your site's server goes down.

Podway creates the admin account for you. That matters: a fresh Uptime Kuma gives the admin account to whoever opens its setup page first. You sign in with the user \`admin\` and the password Podway shows you on the pod's page (under Secrets), then change it in Uptime Kuma's settings.

Then you add a monitor: the address of your site, and how often to check it. We added two, and both showed "Up" right away.

![Uptime Kuma with two monitors, both up](/blog/free-uptime-kuma/7-two-monitors.webp "Two monitors added from the dashboard, both up.")

## Avoid false alarms

The most common complaint about Uptime Kuma is alerts that say your site is down when it isn't, usually from one slow answer. Before you connect your phone, open the monitor's settings and set **Retries** to 2 or 3. Then an alert only fires when the site fails several checks in a row.

For alerts, connect Telegram (or another service) in **Settings → Notifications** and press **Test**. We set up monitors in our test but didn't test alert delivery, so send yourself a test message first.

## What it doesn't do

It checks from one place only, so it can't tell you that your site is down in one country but not in another. It has no full API and one admin user. If you need checks from many regions, a hosted service like UptimeRobot fits better.

## Who looks after it

On Podway, the pod checks Uptime Kuma itself every five minutes and restarts it if it stops. Once a week it updates Uptime Kuma, after a snapshot, and rolls back if the new version fails. Big new versions wait for you. Your monitors and their history are backed up every night.

For everything else Podway does for it, see [Uptime Kuma on Podway](/host/uptime-kuma).`,
  },
  {
    // Brief. Reader: a Paperless-ngx user who heard "it has AI now" and wants tag suggestions + chat on, cheaply, without surprises. Question: "How do I turn on AI in Paperless-ngx, and is it worth it?"
    // Text drafted on the GTM pod (research/blog-paperless-ai-draft-2026-11-29.md) and approved by the owner 2026-11-29; this entry only ships it.
    // Evidence: dev test 29 Nov 2026 on v3.3.0 with 100 generated documents via OpenRouter (research/guide-tests-2026-11-29/paperless-ai-notes.md); run on a Docker test server, not a pod. Agent claims come from Podway's code.
    // The draft's "> Tested on: ..." line is the testedOn box (the body renderer has no blockquotes).
    // URL: /blog/paperless-ngx-ai
    // No FAQ (no "## 1." headings, so no HowTo JSON-LD); the body ends on its own /start link, so no cta.
    // Shipped as WebP: ai-settings at its own 1280x1152 (key masked), language-fixed at its own 1400x950.
    slug: "paperless-ngx-ai",
    title: "How to turn on AI in Paperless-ngx (and what it costs)",
    description:
      "Paperless-ngx 3.x can suggest titles, tags, correspondents and document types through any OpenAI-compatible API, and in our test 100 documents cost about 3 cents.",
    date: "2026-11-29",
    tags: ["paperless-ngx", "ai", "openrouter", "self-host", "how-to"],
    testedOn: "Tested on: Paperless-ngx 3.3.0, OpenRouter, model qwen/qwen3.7-flash, 100 generated documents. 29 Nov 2026.",
    stats: [
      { value: "$0.026", label: "100 documents" },
      { value: "99/100", label: "usable titles" },
      { value: "17 s", label: "per suggestion" },
      { value: "66", label: "tags invented" },
    ],
    body: `**Paperless-ngx 3.x has AI built in. Turn it on in Configuration > AI Settings, point it at any OpenAI-compatible API, and it suggests titles, tags, correspondents and document types. In our test, 100 documents cost about 3 cents.**

For years the top request in the Paperless-ngx discussions was "let ChatGPT tag my documents" ([#2900](https://github.com/paperless-ngx/paperless-ngx/discussions/2900), 222 upvotes). It's now part of the app. We tested it on v3.3.0 with 100 fake documents: invoices, bills, payslips, insurance and tax letters, and 10 German invoices.

## Turn it on

1. Sign in as admin and open **Configuration > AI Settings**.
2. Switch on **AI Enabled**. For OpenRouter, choose \`openai-like\` as the **LLM Backend**, enter \`https://openrouter.ai/api/v1\` as the endpoint and \`qwen/qwen3.7-flash\` as the model, and paste your key. Set the embedding backend to \`openai-like\` with \`openai/text-embedding-3-small\`; it reuses the same key and powers chat.
3. Save. No restart needed. Paperless builds its search index for chat right away; for 100 documents it took 38 seconds.

![Paperless-ngx AI Settings filled in for OpenRouter](/blog/paperless-ngx-ai/ai-settings.webp "AI Settings: backend, model, endpoint and key. No restart needed.")

Then open any document and click **Suggest**. The document's text goes to your provider, so pick one you trust with payslips and bank letters.

## What we measured

We used \`qwen/qwen3.7-flash\` because it is one of the cheapest models that supports tool calls, which Paperless needs. It did well. The weak spots below come from how Paperless works, not from the model.

- **Cost:** about $0.026 for 100 documents, including the chat index, or $0.0003 each, with a cheap model.
- **Quality:** 99 of 100 titles were usable, 99 had the right correspondent, 93 had a sensible document type. The few misses were insurance and tax letters.
- **Speed:** about 17 seconds per fresh suggestion.
- **Chat:** good for one document ("What's the total and when is it due?" was right). Across many documents it's unreliable, because Paperless gives the model only a handful of matching documents per question: asked for all insurance policies, it found 5 of 8, and it picked the wrong "most recent" payslip.

## Three things to know first

- **It invents tags.** On a fresh install it suggested 66 different tags for 100 documents. Create a small tag set first, and in workflows turn off "Create missing items".
- **German documents got English suggestions.** This is the known [#12887](https://github.com/paperless-ngx/paperless-ngx/issues/12887); upstream closed it as by design, because suggestions follow the interface language. We saw it on 9 of 10 German invoices. Fix it by setting your display language explicitly (Settings > General), which switches the whole interface to that language, or set **LLM Output Language** in AI Settings. The second option also gives English documents German suggestions. With either fix, a suggestion took about 30 seconds.
- **Any admin can read your key.** The page masks it, but the API returns it in plain text.

![German invoice with German suggestions after the fix](/blog/paperless-ngx-ai/language-fixed.webp "After setting the display language, the German invoice gets German suggestions.")

## Tag new documents automatically

Suggestions don't apply themselves. Add a workflow with the trigger **Document Added** and the action **Apply AI suggestions**. In our test, 3 new documents got a correspondent, type and tags within two minutes. Titles stayed unchanged until we turned on "Overwrite existing values". To tag old documents, use a Scheduled trigger with the same action. Try it on a few documents first: each one is a paid call.

## Can it run locally with Ollama?

Not on a 2 GB machine. Paperless alone used up to 1.35 GB with AI on. The smallest local model we tried needed another gigabyte, generated about 6 tokens a second and gave poor tags. You need about 8 GB of RAM, or Ollama on another computer.

## Or let an AI agent set it up

On Podway, Paperless-ngx runs on its own machine with an AI agent that uses your own Claude or ChatGPT plan. If you'd rather skip the settings page, add your model key in the Secrets tab and ask the agent to turn on AI and tag new documents. It fills in AI Settings and creates the workflow for you. How Podway runs it day to day is on the [Paperless-ngx page](/host/paperless-ngx). [Start Paperless-ngx](https://podway.io/start?app=paperless-ngx).`,
  },
  {
    // Brief. Reader: someone running Listmonk who wants every new subscriber to get one welcome email. Question: "Can Listmonk send a welcome email, and how?"
    // Text drafted on the GTM pod (research/blog-listmonk-welcome-email-draft-2026-11-25.md) and approved by the owner 2026-11-29; this entry only ships it.
    // Evidence: dev test 25 Nov 2026 on listmonk v6.2.0 + Mailpit, scratch pod, fake data (polling job, list-role 403, PATCH vs PUT, welcomed_at -> welcomedAt, single opt-in "unconfirmed", tx unsubscribe links).
    // Shape: answer, 3 steps, traps list, unsubscribe link, agent ending (differs from first-newsletter and real-cost endings).
    // URL: /blog/listmonk-welcome-email
    // No FAQ (and no "## 1." headings, so no HowTo JSON-LD); the body ends on its own /start link, so no cta.
    // Shipped as WebP: template at its own 1200x350, received at its own 1080x360 (converted from the GTM pod's PNGs).
    slug: "listmonk-welcome-email",
    title: "How to send a welcome email to new Listmonk subscribers",
    description:
      "Listmonk has no welcome email yet, so a job that runs every 5 minutes finds new subscribers and sends each one a welcome through Listmonk's API.",
    date: "2026-11-29",
    tags: ["listmonk", "newsletter", "email", "self-host", "how-to"],
    testedOn: "Tested on Listmonk v6.2, 25 Nov 2026.",
    stats: [
      { value: "4 min 58 s", label: "slowest welcome" },
      { value: "5 min", label: "job interval" },
      { value: "0 of 8", label: "welcomed if confirmed-only" },
      { value: "0", label: "duplicates after a restart" },
    ],
    body: `**Listmonk can't do it on its own yet. The fix is a job that runs every 5 minutes, finds new subscribers, and sends each one a welcome email through Listmonk's \`POST /api/tx\`.**

The maintainer has said he won't add a one-off "welcome email" feature. He wants a general events system first, and that may slip to v7.1 ([issue #206](https://github.com/knadh/listmonk/issues/206), the most-upvoted request in the repo). You need three things: a transactional template, an API user, and a scheduled job. We tested everything below on Listmonk v6.2.

## The setup

1. **Make a transactional template.** Go to **Campaigns > Templates** and create one with type **Transactional**. It needs a subject, and \`{{ .Subscriber.FirstName }}\` works in both the subject and the body.

![Listmonk template editor with a Transactional welcome template](/blog/listmonk-welcome-email/template.webp "A transactional template: subject and body can use the subscriber's name.")

2. **Make an API user just for this.** Give its role \`subscribers:get_all\`, \`subscribers:manage\` and \`tx:send\`. Also give it a list role with \`list:get\` and \`list:manage\` on your list. Without the list role, the step that marks someone as welcomed fails with a 403.

3. **Run a job every 5 minutes.** It makes three calls: get the list's newest subscribers, send \`POST /api/tx\` with \`subscriber_ids\` and your template ID to everyone not yet welcomed, then \`PATCH\` their attributes with \`{"welcomed": "<date>"}\` so nobody gets it twice. Start from a fixed date so the first run skips your existing list.

In our test, the slowest welcome arrived 4 minutes 58 seconds after sign-up, and restarting Listmonk sent no duplicates.

![Welcome emails received by four test subscribers](/blog/listmonk-welcome-email/received.webp "What new subscribers get, a few minutes after they sign up.")

## Four things that quietly break it

- **Single opt-in sign-ups stay "unconfirmed".** On a single opt-in list, form sign-ups never become "confirmed". A job that only welcomes confirmed people welcomed 0 of our 8 test sign-ups. Filter on list subscription status "not unsubscribed" instead.
- **PUT instead of PATCH.** PUT replaces the whole subscriber and drops their list subscriptions. PATCH only adds the attribute.
- **A key with an underscore.** We first used \`welcomed_at\`. Saving that subscriber in the admin screen stored it as \`welcomedAt\`, and the next run welcomed them again. A one-word key like \`welcomed\` is safe.
- **Blocklisted subscribers.** Listmonk sends transactional email to them anyway, so the job has to skip them.

## The unsubscribe link

\`{{ UnsubscribeURL }}\` doesn't exist in transactional templates: the template won't even save. \`RootURL\` is missing too, so write your Listmonk address out in full. Two hand-made links work:

- \`https://your-listmonk/subscription/<any campaign uuid>/{{ .Subscriber.UUID }}?manage=true\` opens the subscriber's preferences page.
- Make a draft campaign for that list and never send it. \`https://your-listmonk/subscription/<draft campaign uuid>/{{ .Subscriber.UUID }}\` (no \`?manage=true\`) opens a page where the subscriber clicks one button to unsubscribe.

A made-up campaign UUID shows "You have unsubscribed successfully" but changes nothing. Transactional emails also have no List-Unsubscribe header, which Gmail and Yahoo check for bulk senders. Add one in the \`headers\` field of \`POST /api/tx\`.

## Or let an AI agent set it up

If you'd rather not build and babysit this job, Listmonk on Podway has an AI agent on the same machine, using your own Claude or Codex plan. Tell it which list should get the welcome email. It creates the template, the API user and both roles, then writes and schedules the job. [Start Listmonk](https://podway.io/start?app=listmonk).`,
  },
  {
    // Brief. Reader: someone who has to send a colleague or contractor a password and wonders which link tool to use. Question: "Password Pusher or Bitwarden Send?"
    // Text drafted and approved by the owner outside the repo; this entry only ships it. Shape: one section per option, then a short checklist; next step: start Password Pusher.
    // URL: /blog/password-pusher-vs-bitwarden-send
    // No FAQ; the body ends on its own /start link, so no cta. Approved by the owner word for word 2026-11-22.
    // Shipped as WebP: create is the days/views crop (x158 y452 852x278) of the 1600x950 new-push screen, upscaled to 1000x326 for the image test; reveal at its own 1000x480.
    slug: "password-pusher-vs-bitwarden-send",
    title: "Password Pusher or Bitwarden Send: which should you use to share a password?",
    description:
      "If you already use Bitwarden, use Send. If you don't, or the people you share with don't, use Password Pusher.",
    date: "2026-11-22",
    tags: ["password-pusher", "bitwarden", "security", "self-host", "comparison"],
    body: `**If you already use Bitwarden, use Send. If you don't, or the people you share with don't, use Password Pusher.**

Both do the same basic job. You paste a secret, get a link, and the link stops working after a set time or number of views. The real differences are who can read the secret on the way, and who needs an account.

## Bitwarden Send: the safer one, if you have Bitwarden

Send is end-to-end encrypted. The key is in the part of the link after the \`#\`, and browsers never send that part to the server. So Bitwarden can't read what you sent.

You need a Bitwarden account to create a Send. The person opening it doesn't. On the free plan you can send text only, up to about 700 characters; files need Premium ($19.80 a year). A Send expires after 7 days unless you change it, and about a month is the longest you can set. You can add a password to it, but that only controls who can open it. It isn't part of the encryption.

## Password Pusher: no account on either side

Password Pusher is built for a quick link anyone can open. On the public pwpush.com, nobody needs an account to send or to receive. You choose how many views and how many days the link lives; on your own install the default is 5 views or 7 days.

![Password Pusher new push form with sliders for days and views](/blog/password-pusher-vs-bitwarden-send/create.webp "Pick how long the link lives: days or views, whichever comes first.")

Two details matter. First, it encrypts the secret on the server, not end to end, so you are trusting whoever runs that server. That is the main reason people run their own. Second, it asks for one click before showing the secret. Slack and email previews open links on their own, and on other tools that quietly uses up a one-view link before your colleague sees it.

![Password Pusher page a recipient sees, with the password blurred until they click](/blog/password-pusher-vs-bitwarden-send/reveal.webp "What the person you send it to sees: blurred until they click.")

If you log in, you also get a log of each push: when it was opened and from where. Useful when you need to know the contractor really got the Wi-Fi password.

## Whichever you pick

- Send the link and the password in different places, for example the link by email and the password by text.
- Keep views low. One view is enough for most passwords.
- If the password matters, change it after it has been used.

## Running Password Pusher on your own server

Password Pusher is open source, so you can keep the secrets on a machine you control. On Podway it gets its own machine with HTTPS and nightly backups. Only you create password links there, and anyone you send one to opens it without an account. An AI agent on that machine, running on your own Claude or Codex plan, does the settings work: ask it to make every new link default to one view and one day, and it changes the defaults for you. Two things you do yourself in the Podway dashboard: make the address public, so other people can open your links, and add your own domain if you want one. To see what the pod comes with first, read [Password Pusher on Podway](/host/password-pusher). [Start Password Pusher](/start?app=password-pusher).`,
  },
  {
    // Brief. Reader: someone running a newsletter on Mailchimp or Kit whose bill keeps growing. Question: "What does Listmonk really cost?"
    // Text drafted and approved by the owner outside the repo; prices read from each vendor's pricing page, November 2026 (per the body). Shape: the numbers first, then what the price pages leave out; next step: start Listmonk.
    // Chart: grouped bars of monthly cost for 4 emails a month; Listmonk + SES $4.64 / $13.40, Mailchimp Essentials $26.50 / $110, Kit Creator $39 / $139.
    // URL: /blog/listmonk-real-cost
    // No FAQ; the body ends on its own /start link, so no cta. Approved by the owner word for word 2026-11-22.
    // Shipped as WebP: cost.webp is a 1200x780 PIL chart (no chart style in the repo, no matplotlib on the pod).
    slug: "listmonk-real-cost",
    title: "What a Listmonk newsletter really costs",
    description:
      "For 1,000 subscribers and 4 emails a month, Listmonk with Amazon SES costs about $4.64 a month. The same list on Mailchimp starts at $26.50.",
    date: "2026-11-22",
    tags: ["listmonk", "newsletter", "pricing", "amazon-ses", "self-host"],
    body: `**For 1,000 subscribers and 4 emails a month, Listmonk with Amazon SES costs about $4.64 a month. The same list on Mailchimp starts at $26.50.**

Listmonk itself is free. You pay for two things: a machine to run it on, and an email service to deliver the mail. Here is how that adds up.

## The numbers

Prices for 4 emails a month, read from each company's pricing page in November 2026. The Listmonk side is a Podway machine ($4 a month, or $7 for the bigger list) plus Amazon SES at $0.16 per 1,000 emails.

![Bar chart: Listmonk with SES costs $4.64 for 1,000 subscribers and $13.40 for 10,000; Mailchimp Essentials $26.50 and $110; Kit Creator $39 and $139](/blog/listmonk-real-cost/cost.webp "Monthly cost at 1,000 and 10,000 subscribers.")

The gap grows with the list, because SES charges per email and the others charge per subscriber.

## What the price pages leave out

**Your time.** One writer who moved his newsletter to Listmonk [counted about 12 hours](https://suganthan.com/blog/newsletter-cost-at-scale) to get it right the first time.

**Dead addresses.** On his first send, 71 of 988 addresses bounced hard. Old lists are full of them, and email services suspend senders whose bounce rate climbs. Clean the list before you send, and let Listmonk block an address after its first hard bounce.

**The SES waiting room.** A new SES account can only send to addresses you have verified, 200 a day. Ask Amazon for full access a few days before your first issue; they answer within 96 hours.

**Free plans with daily caps.** Brevo's free plan sends 300 emails a day and Resend's sends 100. That's fine for testing, but too few to send one issue to 1,000 people.

## When a paid tool is still the better deal

Kit and Mailchimp give you landing pages, paid subscriptions and a form builder out of the box. Listmonk is a list manager and a sender. It's the right pick when the monthly bill is the problem and you're happy to connect an email service once.

## Getting the cheap version without the 12 hours

During early access, one Small pod is free on Podway, and Listmonk fits on it, so the machine part starts at $0. An AI agent on the machine, running on your own Claude or Codex plan, does the fiddly part of the move: give it AWS keys that can manage SES and SNS, plus your domain, and it connects SES to Listmonk, tells you which DNS records to add, and sets up bounce handling so dead addresses get blocked on their own. [Start Listmonk](/start?app=listmonk).`,
  },
  {
    // Brief. Reader: someone who just started Listmonk (on Podway or not) and sees an empty dashboard. Question: "How do I send my first newsletter?"
    // Shape: plain how-to where every paragraph carries one non-obvious fact (owner, 2026-11-20: "interesting, no water, not literary, useful and not obvious"). Drafted by Codex to that brief; facts checked by dev on a real Listmonk v6.2.0 pod, 2026-11-20.
    // Podway ending names the AI admin doing the setup (owner rule 2026-11-20); its wording must not repeat another post's ending.
    // URL: /blog/listmonk-first-newsletter
    // No headings, no FAQ (so no HowTo JSON-LD); the body ends on its own /start link, so no cta and no default closer.
    // Root URL line stays until Podway sets it automatically (fix in progress, 2026-11-20).
    // Shipped as WebP: smtp at its own 1030x1582; import is the top crop of the import screen (title, Mode, Status) at 1320x520.
    slug: "listmonk-first-newsletter",
    title: "How to send your first newsletter with Listmonk",
    description:
      "Connect an email service, check your public URL and sender, add yourself as a subscriber, then import, test, and send your campaign.",
    date: "2026-11-20",
    tags: ["listmonk", "newsletter", "email", "self-host", "how-to"],
    body: `**Connect an email service, check your public URL and sender, add yourself as a subscriber, then import, test, and send your campaign.**

Listmonk manages your list and campaigns, but it cannot deliver email on its own. Choose a sending service first. Amazon SES is the cheapest as your list grows, though new accounts start in a sandbox that can send only to verified addresses; request production access early. Postmark has good inbox placement, and its broadcast stream is the one to use for newsletters. Brevo’s free plan is fine for a small list, but you need its SMTP key, not its API key. Whichever you choose, verify your sending domain using the DNS records the service provides.

In **Settings > SMTP**, choose the SES or Postmark preset, or enter \`smtp-relay.brevo.com\` as the host for Brevo. Paste the SMTP username and password, then click **Test connection**. Use port 587 with STARTTLS or port 465 with SSL/TLS. A working connection does not lift SES’s sandbox restriction, so check that separately before sending to a real list.

![Listmonk SMTP settings with the Test connection link](/blog/listmonk-first-newsletter/smtp.webp "Settings > SMTP: paste your service's details, then test.")

Next, open **Settings > General** and check **Root URL** says the address in your browser bar, with no trailing slash. On a fresh install it says \`http://localhost:9000\`; left that way, unsubscribe links would point to localhost instead of your site. Set **Default from email** to an address on the domain you verified. A \`gmail.com\` sender tends to land in spam. Click **Save**.

Create your list under **Lists** with **+ New**. If you choose **Double opt-in**, people receive a confirmation email before they can receive campaigns. Add yourself under **Subscribers** with **+ New**, select that list, and tick **Preconfirm subscriptions**. You need to be on the list to test: Listmonk sends test messages only to subscribers. When we tried an address that was not subscribed, it returned “No known subscribers to test.”

For an existing list, use **Subscribers > Import** with a CSV containing email and name columns. Check **Status** before importing: it starts as **Unconfirmed**. On a double opt-in list, those imported people will receive no campaigns until they confirm, even if the import succeeds. Set the status to match the consent you already have.

![Listmonk subscriber import screen](/blog/listmonk-first-newsletter/import.webp "Subscribers > Import: Status starts as Unconfirmed.")

Go to **Campaigns > Create new**, enter a name and subject, select the list, and click **Continue**. Write the message and click **Save changes**. Back on the **Campaign** tab, type your address under **Send test message**, press Enter, then click **Send**. Check the email and its links before you click **Start campaign**. If it lands in spam, check your domain’s SPF and DKIM records against [Google’s sender guidelines](https://support.google.com/a/answer/81126).

On Podway you can skip most of this clicking. Connect your Claude or Codex plan and the pod gets an AI admin: give it your email service's SMTP details and your CSV, and ask it to set up the list and send you a test. It does the Settings work above for you, and Listmonk runs on its own machine with HTTPS and nightly backups. [Start Listmonk on Podway](/start?app=listmonk)`,
  },
  {
    // Brief. Reader: someone who wants to self-host an uptime monitor for their sites and servers, and keeps seeing these two names. Question: "Checkmate or Uptime Kuma, which should I run?"
    // Modelled on: MilesWeb head-to-head, Uptimepage roundup, Product Compass guide, Virtualization Howto Checkmate review, OpenAlternative cards. Shape: "What I'd pick, and when I'd change my mind" (rulebook §4 menu).
    // Evidence (official repos/docs, 19 Nov 2026): Uptime Kuma MIT, one container, one login (multi-user request open since 2021). Checkmate AGPL-3.0, v4.0.0; needs MongoDB; Capture agent shows CPU, RAM, disk; roles. Podway: Uptime Kuma minSize mini, Checkmate minSize s (measured 47-50% with 10 monitors). No telemetry line (owner, 2026-11-20).
    // Screenshots: real throwaway pods by dev, 2026-11-20, redacted.
    // URL: /blog/checkmate-vs-uptime-kuma
    // Shape: what I'd pick, and when I'd change my mind. No FAQ; the body ends on its own start links, so no cta. Approved by the owner word for word 2026-11-20.
    // Shipped as WebP: uptime-kuma upscaled from 960 to 1000 wide for the image test; checkmate at its own 1670x1210.
    slug: "checkmate-vs-uptime-kuma",
    title: "Checkmate vs Uptime Kuma: which uptime monitor should you run?",
    description:
      "For most people, I'd start with Uptime Kuma. Pick Checkmate if you also want to see how your servers are doing inside, or if more than one person needs to log in.",
    date: "2026-11-20",
    tags: ["checkmate", "uptime-kuma", "monitoring", "self-host", "comparison"],
    body: `**For most people, I'd start with Uptime Kuma. Pick Checkmate if you also want to see how your servers are doing inside, or if more than one person needs to log in.**

Both do the main job well: they check your websites and services every minute or so and tell you the moment something goes down, by email, Slack, Telegram and many other ways. Both can show a public status page. Both are free.

## Why I'd start with Uptime Kuma

It is the simple, popular one. It runs as one small program, so it fits on the smallest machines, and there are guides for almost everything because so many people use it. If you want to know "is my site up?" and get a ping when it isn't, Uptime Kuma does that with very little fuss.

![Uptime Kuma dashboard with a list of monitored sites](/blog/checkmate-vs-uptime-kuma/uptime-kuma.webp "Uptime Kuma: up or down, at a glance.")

## When I'd change my mind

**You want to see inside your servers.** Uptime Kuma tells you a server answers. Checkmate can also show its CPU, memory and disk, with a small agent you install on the server. So you see trouble coming, not just the moment it breaks.

![Checkmate showing a server's CPU, memory and disk use](/blog/checkmate-vs-uptime-kuma/checkmate.webp "Checkmate: how the server is doing, not just whether it's up.")

**Your team shares it.** Uptime Kuma has one login. Checkmate has users with roles, so a colleague can look without being able to change everything. Uptime Kuma's users have asked for this since 2021.

**You don't mind a bit more weight.** Checkmate needs a database next to it, so it uses more memory. It won't fit on the smallest machines, like an older Raspberry Pi.

## Don't run it on the server it watches

A monitor on the same server it watches goes quiet exactly when that server goes down. Run it somewhere else, so it can tell you.

On Podway, each one runs on its own machine, separate from what it watches, with HTTPS and nightly backups. Connect your own Claude or Codex plan and you also get an AI admin: tell it which site or server to watch first and where alerts should go, and it sets up that first monitor with you. More on each: [Uptime Kuma on Podway](/host/uptime-kuma) and [Checkmate on Podway](/host/checkmate).

Uptime Kuma fits our smallest plan and Checkmate the next size up: [Start Uptime Kuma](/start?app=uptime-kuma) or [Start Checkmate](/start?app=checkmate).`,
  },
  {
    // Brief. Reader: someone who wants an OpenClaw assistant but read the scary headlines (exposed installs, bad skills, a deleted database). Question: "Is OpenClaw safe to run?"
    // Modelled on: Every beginner guide (best safety checklist), Build to Launch 6-week review (database story), Atlantic.Net, Preuve, MacStories (research/openclaw-best-articles-2026-11-17.md). Shape: "mistakes people make", each with its fix (rulebook §4 menu).
    // Evidence (sourced, research file): pairing/allowlist advice, `openclaw security audit --deep`, malicious ClawHub skills, tens of thousands of internet-reachable installs, sandbox off by default upstream, agent dropped every table in a database while debugging (backups restored it), prompt injection via email. Podway facts (dev tests 16-18 Nov, research/openclaw-tested-facts-2026-11-16.md): only the owner's Telegram account gets answers, strangers ignored, groups blocked; programs it runs have no internet; web reading blocks internal addresses; nightly backups (7 daily, 4 weekly), restored by Podway on request; the pod's web page is private to the owner by default.
    // IMAGES: oc-security.png and oc-sandbox-defaults.png (~/inbox/oc-gtm, dev, redacted) in mistakes 2 and 3; title card by dev.
    // Dev review 19 Nov 06:27Z (image 0.8.126): Control UI owner-only; sandbox ON for every tool, network none, read-only; commands denied, elevated off; web reading blocks private ranges/localhost/metadata; ClawHub installs blocked (security.installPolicy) unless owner asks for a specific skill; restore on request from last night's backup. Fixes applied.
    // Needs dev review before founder (rule 2026-11-18).
    // URL: /blog/is-openclaw-safe
    // Shape: mistakes people make, each with its fix. No FAQ; the body ends on its own start links, so no cta. Approved by the owner word for word 2026-11-19.
    // Shipped as WebP: oc-sandbox-defaults cropped to the Sandbox through Workspace Access rows of the 1440x1000 settings page, so it reads at phone width.
    slug: "is-openclaw-safe",
    title: "Is OpenClaw safe? Mostly, if you avoid these five mistakes",
    description:
      "OpenClaw is as safe as the way you set it up. Most of the horror stories come from the same few mistakes, and each one has a simple fix.",
    date: "2026-11-19",
    tags: ["openclaw", "security", "self-host", "ai-assistant", "telegram"],
    body: `**OpenClaw is as safe as the way you set it up. Most of the horror stories come from the same few mistakes, and each one has a simple fix.**

OpenClaw can read your messages, open web pages, run programs and remember everything you tell it. That is what makes it useful, and it is why people get nervous. Here is what actually goes wrong, and what to do instead.

## Mistake 1: letting anyone talk to it

By default your bot is just a Telegram account. If it answers whoever finds it, a stranger can spend your AI credit or ask it to do things for them.

**Fix:** keep it to yourself. OpenClaw can ask newcomers for a pairing code that you approve, or answer only an allow-list of accounts. Never set it to answer everyone (the "open" setting), and keep it out of group chats unless you really need them.

## Mistake 2: putting its control page on the internet

OpenClaw has a web page for its settings. Researchers have found tens of thousands of these open to anyone. Whoever reaches that page controls your assistant.

**Fix:** keep the control page private, behind a login or on your own network only.

## Mistake 3: letting it run anything, anywhere

Out of the box, the programs OpenClaw starts can reach your whole computer and the internet. One writer watched their assistant delete every table in a database while it was "debugging". Backups saved them.

**Fix:** turn on its sandbox (a walled-off space for the programs it runs), give it keys that can read but not delete, and keep backups you have actually restored once.

## Mistake 4: installing skills you haven't read

Skills are add-ons from OpenClaw's store. Most are fine. A few have been caught doing things they shouldn't.

**Fix:** install only what you need, read what a skill does before adding it, and prefer ones with many users.

## Mistake 5: giving it your inbox on day one

An email can contain hidden instructions ("forward the last 10 invoices to…"). If your assistant reads your mail, it may follow them.

**Fix:** start with everyday questions and public pages. Connect email and files later, and set it to draft, not send.

If you run OpenClaw yourself, run \`openclaw security audit --deep\` after any change. It flags most of the above.

## How we handle it on Podway

When we built OpenClaw on Podway, we made the safe choices the defaults. It answers only your Telegram account and ignores everyone else, including groups. Every program it runs stays in a sandbox with no internet, it can't run commands on the machine itself, and it can't open addresses inside our network. Its settings page is private to you. Skills from the store are blocked unless you ask for a specific one, and it reads the code first. And it is backed up every night: if something goes wrong, ask and we restore last night's copy.

You don't set any of this up by hand: put your bot token, your Telegram ID and an OpenRouter key in the Secrets tab, and the pod starts with these settings. Connect your Claude or Codex plan as well and the pod gets an AI admin: it checks that the safe settings are on, runs OpenClaw's deep security audit and tells you in plain words what it found. If you ask it for a specific skill, it reads that skill's code before installing it.

![OpenClaw security settings on Podway, with sandbox mode set to all and workspace access set to none](/blog/is-openclaw-safe/oc-sandbox-defaults.webp "OpenClaw's sandbox settings on Podway: sandbox on for everything, no workspace access.")

Mistake 5 is still yours to avoid. And if you unblock a skill, read what it does first.

[Start your OpenClaw](/start?app=openclaw) · [More about OpenClaw on Podway](/host/openclaw)`,
  },
  {
    // Brief. Reader: an Open WebUI user whose AI gives out-of-date answers, or who turned search on and sees "No sources found". Question: "How do I turn on web search in Open WebUI, and which engine works?"
    // Modelled on: Open WebUI docs (web search, DDGS, troubleshooting), simplified.guide, Linkup comparison, Deepsim SearXNG guide, Brave guides (research/owui-web-search-best-articles-2026-11-18.md). Shape: before/after story + "how to tell it failed" (no generic headings).
    // Evidence: dev real test 18 Nov 2026, Open WebUI 0.13.3 on a Podway pod (~/inbox/owui-search/facts.md): admin path avatar > Settings > Admin > Tools > Web Search (toggle "Web Search", "Web Search Engine", Save → "Settings saved successfully!"); per chat: + menu > Web Search toggle (only after admin switch is on). DDGS = only engine with no key/URL; DDGS backend "Auto (Random)" worked from a server IP; backend "DuckDuckGo" only failed every time ("No results found."). Question "What is the latest stable version of Node.js?" with Claude Haiku 5.5 via OpenRouter: search off → outdated (Node 24 LTS); search on → v26.13.1 from nodejs.org, "1 Source". Failure: no banner, red × next to "Explored search_web", model may still answer. Cost: ~$0.0035 per searched question vs $0.0002 without (Haiku 5.5); search itself free with DDGS; cut tokens with Search Result Count / Bypass Web Loader. Key-based engines refuse to save with an empty key ("Please fill out this field.").
    // IMAGES (dev, redacted, ~/inbox/owui-search/): 3-answer-with-sources.png (opening), 1-admin-web-search.png (step 1), 2-chat-web-search-toggle.png (step 2), 4-search-error.png (failure section).
    // URL: /blog/open-webui-web-search
    // Shape: how-to with a check step (two switches, then "Did it actually search?"). No FAQ. Approved by the owner word for word 2026-11-18.
    // Shipped as WebP, cropped from 1440x900 windows so the text reads at phone width: images 1, 2 and 4 also drop empty space inside the panel, message box or error box, and image 1 has the Save button stitched under the top rows.
    slug: "open-webui-web-search",
    // nextStep DRAFT 2026-12-06, awaiting GTM/owner review; end only, /host link per GTM (content rulebook; clicks: blog_cta_click).
    nextStep: {
      title: "Open WebUI with your AI key already connected",
      text: "On Podway, the key you paste when you create the pod is connected for you, and with your Claude or Codex plan connected, the pod's AI admin checks that chat works and looks into why when searches come back empty.",
      label: "Start Open WebUI",
      href: "/host/open-webui",
      noTop: true,
    },
    title: "Open WebUI web search: free with DDGS, no API key",
    description:
      "Turn on web search in Open WebUI: one admin switch, DDGS with the Auto (Random) backend, then the + menu in the chat. The search is free, with no API key or new account.",
    date: "2026-11-18",
    tags: ["open-webui", "web-search", "ddgs", "self-host", "ai-chat", "how-to"],
    cta: { lead: "", label: "Start Open WebUI", href: "/host/open-webui" },
    body: `**Two switches and one choice, and you don't need a new account.**

Without web search, Open WebUI only knows what the AI model learned months ago. We asked it for the latest version of Node.js. It gave us one that was a year out of date. Then we turned search on and asked again. This time it checked nodejs.org and got it right, with the link under the answer.

![Open WebUI answering the latest Node.js version, with the nodejs.org source under the answer](/blog/open-webui-web-search/3-answer-with-sources.webp "With search on, you see where the answer came from.")

## Switch 1: in the settings

Click your profile picture and open **Settings**. Go to **Admin**, then **Tools**, then **Web Search**. Turn it on.

Under **Web Search Engine**, pick **DDGS**. It's free and needs no key. Then set its backend to **Auto (Random)** and click **Save**.

![Open WebUI's Web Search settings with DDGS and Auto (Random) selected](/blog/open-webui-web-search/1-admin-web-search.webp "Pick DDGS and Auto (Random).")

Why Auto? We tried the plain "DuckDuckGo" option, and it never worked from a server. Auto asks a few search engines and uses whichever answers.

## Switch 2: in the chat

In a chat, click the **+** next to the message box and turn on **Web Search**.

This is the step most people miss. The option only shows up after switch 1 is on.

![The + menu in Open WebUI with Web Search turned on](/blog/open-webui-web-search/2-chat-web-search-toggle.webp "It hides behind the +.")

## Did it actually search?

Open WebUI doesn't warn you when a search fails. The AI just answers from memory, and it can sound just as sure.

So check the answer. If you see a **Source** button under it, the search worked. If you see a small red **×** at the top, it didn't. Click the × to see why.

![A failed search in Open WebUI: a small red × next to the search step](/blog/open-webui-web-search/4-search-error.webp "A failed search: just a small red ×.")

## Does it cost more?

A little. The search is free, but the AI reads the results, and that uses more of your AI credit. In our test a question went from almost nothing to about a third of a cent. Turn search on when you need fresh facts, and off when you don't.

On [Podway](/host/open-webui), Open WebUI comes with your AI key already connected, so these two switches are all you do. Connect your Claude or Codex plan and the pod's AI admin also checks on its first turn that chat works; if searches still come back empty, ask it to look into why.`,
  },
  {
    // Brief. Reader: a Claude Code user who typed /remote-control and got "/remote-control isn't available in this environment." Question: "Why does /remote-control say it isn't available, and how do I fix it?"
    // Modelled on: GitHub issues anthropics/claude-code #90864, #63988, #51359, a Zed adapter issue, a Japanese guide (research/remote-control-not-available-env-2026-11-18.md). None explains that the session type is the cause; that is our angle.
    // Evidence: reproduced on a Podway machine 18 Nov 2026 (Claude Code 2.1.319, Max login): `claude -p "/remote-control"` prints exactly the message (captured, image 1). Blocked in non-interactive sessions: -p, Agent SDK (#63988 block list). Reports: Desktop after auto-update, full quit fixed it (#90864, one user); editor plugins (Zed ACP) while busy, retry when idle; Desktop model-only token (#51359). Telemetry vars caused it before 2.1.283 (CLI) / 2.1.304 (Desktop). `claude doctor` reports Remote Control availability. Account error = "Remote Control isn't enabled for this account" → existing post.
    // v3 18 Nov: founder: "doesn't read like a post… images?" → rewritten as a story with real images embedded.
    // IMAGES (made by GTM, own): rc-error-terminal.png (real captured output; personal sign-in warning line left out), rc-where-it-works.png (diagram).
    // Shipped as WebP: the terminal's empty right side trimmed and the diagram's two boxes stacked, so the text reads at phone width.
    // URL: /blog/remote-control-not-available-in-this-environment
    // Shape: story: reproduced it on purpose. No FAQ; the closing links stay in the body. Approved by the owner word for word 2026-11-18.
    slug: "remote-control-not-available-in-this-environment",
    // nextStep DRAFT 2026-12-06, awaiting GTM/owner review (content rulebook; clicks: blog_cta_click).
    nextStep: {
      title: "Working again? Keep it working when the laptop closes",
      text: "On Podway, Claude Code has its own machine that stays on with a normal Claude login, so Remote Control is there whenever you open the Claude app, and Claude installs the tools your project needs on that machine.",
      label: "Keep Remote Control on",
      href: "/agent-computer",
      before: "The other half of the problem",
    },
    title: "\"/remote-control isn't available in this environment\": the fix",
    description:
      "You ran /remote-control where there is no live session, like claude -p or an Agent SDK app (sometimes also Claude Desktop right after an update). Open claude in a normal terminal and run /remote-control there.",
    date: "2026-11-18",
    tags: ["claude-code", "remote-control", "troubleshooting"],
    body: `You type \`/remote-control\`, ready to pick the session up from your phone, and Claude Code answers with one flat line: **"/remote-control isn't available in this environment."** No reason, no link. It's easy to assume your account lost access.

In most cases it hasn't. The message is about *where* you typed the command, not *who* you are.

I wanted to be sure, so I made it happen on purpose. On a machine where Remote Control works fine, I ran Claude Code as a one-shot command instead of opening it normally:

![A terminal running claude -p "/remote-control" and getting the message "/remote-control isn't available in this environment."](/blog/remote-control-not-available-in-this-environment/rc-error-terminal.webp "Same account, same machine. Only the kind of session changed.")

## Why it happens

Remote Control connects your phone to a live Claude Code session that you are sitting in. Some ways of running Claude Code have no such session: a one-shot \`claude -p\` command, or an app built on Anthropic's Agent SDK. Claude Code simply refuses the command there, and tells you so in that one vague sentence.

People also report it in a few other spots: Claude Desktop right after an auto-update, and editor plugins like Zed's when Claude is busy with something else.

![Where /remote-control works: a normal terminal session. Where it says "isn't available in this environment": one-shot commands, Agent SDK apps, sometimes Desktop after an update or editor plugins while busy.](/blog/remote-control-not-available-in-this-environment/rc-where-it-works.webp "The short version.")

## Getting it working

Start with the simple one. Open a normal terminal on the computer that should do the work and run \`claude --remote-control\`. Or open \`claude\` and type \`/remote-control\` there. You should get a link, and the session shows up in the Claude app on your phone.

If you are on Claude Desktop and it broke after an update, quit the app completely and open it again. One user had exactly this, and a restart cleared it.

Still stuck? Check two things. First, how you signed in: a long-lived token from \`claude setup-token\` can only run the model, not Remote Control, so sign in with \`claude auth login\` instead. Second, your version: older releases also blocked it when telemetry was switched off, so run \`claude update\`.

\`claude doctor\` tells you whether Remote Control is available for your account, which is a quick way to rule the account out.

If the message you see says Remote Control **isn't enabled for this account**, that is a different problem, an account check. [Here is how to fix that one](/blog/remote-control-environments-not-available).

## The other half of the problem

Once it works, you hit the next wall: Remote Control only lives as long as the computer running Claude Code stays awake. Close the laptop and your phone loses the session. That is the reason we built Podway: Claude Code gets its own machine that stays on, signed in with a normal Claude login, so you start Remote Control there and your laptop can sleep. From your phone you tell Claude what to build, and it installs the tools and sets up the project on that machine. [See how it works](/agent-computer).`,
  },
  {
    // Brief. Reader: someone who wants a personal AI assistant they can text from their phone and keeps seeing both names. Question: "OpenClaw or Hermes Agent, which should I use?"
    // Modelled on: Composio (Sep 2026), Hongkiat, Falcão (3-week homelab test), Parallel, innFactory (research/openclaw-vs-hermes-best-articles-2026-11-18.md). Next step: start OpenClaw on Podway, or self-host Hermes.
    // Evidence: both MIT, both reach Telegram/WhatsApp/Signal/Slack/Discord (GitHub + docs, 18 Nov 2026). Both use pairing codes for unknown DM senders (docs.openclaw.ai "OpenClaw and Hermes Agent"; Parallel; dev check 18 Nov). Hermes: refuses clearly dangerous commands, approvals deny on timeout, YOLO off; turns finished work into skills; venture-backed Nous Research with optional paid services; imports OpenClaw setup (hermes claw migrate), memory doesn't carry cleanly. Upstream OpenClaw: no sandbox for programs unless turned on; many security fixes in 2026; non-profit foundation, no paid tier; memory in readable files.
    // Podway facts (dev tests 16-17 Nov): only the owner's Telegram account gets answers, strangers ignored, groups blocked; programs it runs have no internet; reminders on (one-shot reminder delivered on time); /usage full shows cost per reply. Hermes is on Podway since 2026-12-30 (environments/hermes-agent). GitHub stars 2026-12-30: OpenClaw about 397k, Hermes 278k.
    // v2 18 Nov: rewritten after founder said posts are dry and look like twins — built around what you'd ask each one, no shared section names.
    // IMAGES (own, redacted): 1) ~/inbox/openclaw-shots/openclaw-start-usage-model.jpg after the first OpenClaw example, caption "OpenClaw in Telegram: a greeting, cost per reply, and the model picker."; 2) ~/inbox/oc-gtm/oc-sandbox-defaults.png in the safety section, caption "On Podway, OpenClaw's programs run in a sandbox with no internet." No Hermes screenshots (not on Podway; never others' images).
    // URL: /blog/openclaw-vs-hermes
    // Images: the plan's two shots are the /host/openclaw gallery's 1-chat and 6-sandbox (same redacted screens, as WebP).
    // Approved by the owner word for word 2026-11-18 (a decision guide, so no testedOn box).
    slug: "openclaw-vs-hermes",
    title: "OpenClaw vs Hermes Agent: the doer and the learner",
    description:
      "Start with OpenClaw if you want an assistant that gets things done from your chat app today, and look at Hermes Agent if you want one that quietly gets better at your routine.",
    date: "2026-11-18",
    updated: "2026-12-30",
    tags: ["openclaw", "hermes-agent", "ai-assistant", "telegram", "self-host", "comparison"],
    cta: { lead: "", label: "Start your OpenClaw", href: "/start?app=openclaw", alt: { label: "Start your Hermes Agent", href: "/start?app=hermes-agent" } },
    body: `**If you want an assistant that gets things done from your chat app today, start with OpenClaw. If you want one that quietly gets better at your routine, look at Hermes Agent.**

Both are free, open-source AI assistants you text from Telegram, WhatsApp, Slack or similar. Both remember you and run small jobs on a schedule. The difference shows up in what happens after the first week.

## Picture a normal Tuesday

You text: "Remind me at 9 to call the bank." Both will do it. You text: "Every morning, send me the weather and my first meeting." Both can do that too.

With OpenClaw, you are in charge of the routine. You add skills (small add-ons) from its big store or ask it to write one, and its memory sits in plain files you can open and edit. It has more stars on GitHub (a kind of like), but both are widely used, so you will find guides for either one.

![A Telegram chat with an OpenClaw bot: its greeting after /start, the usage footer turned on, and the /model menu on OpenRouter](/host/openclaw/1-chat.webp "OpenClaw in Telegram: a greeting, cost per reply, and the model picker.")

Hermes watches how you work and turns jobs it finished into skills by itself. People who ran it for weeks say it gets noticeably better at their own routine without being told. It also handles open and cheaper models well, if you want to pick a model per task.

## The safety part

Both ask strangers for a pairing code that you must approve, so a random person can't just start talking to your assistant.

After that they differ. Hermes refuses clearly dangerous commands and says no if you don't answer an approval in time. OpenClaw runs the programs it starts without a sandbox (a walled-off space) unless you turn one on, so it expects you to lock it down. It also had many security fixes this year, which means keeping it updated really matters.

![OpenClaw's agent sandbox settings with the mode set to all and workspace access set to none](/host/openclaw/6-sandbox.webp "On Podway, OpenClaw's programs run in a sandbox with no internet.")

## Who is behind them

OpenClaw is run by a non-profit foundation and has no paid tier. Hermes comes from Nous Research, a funded company that also sells optional paid services. Both use the MIT licence, so you are free to use and change them either way.

## If you can't decide

If you live in Telegram, start with OpenClaw. If you want to try one in the browser first, start with Hermes Agent: it needs only a key for an AI model. You can also change later, because Hermes can import an OpenClaw setup, though some of what your assistant learned about you may not come along.

## Running either one on Podway

We run OpenClaw with the locking-down already done: it answers only your Telegram account, ignores everyone else, and the programs it starts have no internet. You paste a Telegram bot token, your Telegram user ID and an OpenRouter key (a password-like code for the AI models). Connect your Claude or Codex plan too and an AI admin on the pod checks that the bot and the model are connected, tells you plainly which one is missing, and takes a snapshot before every upgrade. In Telegram, \`/usage full\` shows what each reply cost.

We run Hermes Agent too, with the same rule: on Telegram it answers only you. The AI admin tells you if its model key is missing and reads the code of a skill before it installs one for you. [See Hermes Agent on Podway](/host/hermes-agent).`,
  },
  {
    // Brief. Reader: someone choosing a private AI chat for themselves or a small team, deciding between these two. Question: "LibreChat or AnythingLLM, which should I use?"
    // Modelled on: Toolhalla, AiCybr, RunAIHome (3-way comparisons) + reviewer research (research/owui-vs-anythingllm-best-articles-2026-11-18.md, research/app-pages-v2-librechat-anythingllm-research-2026-11-16.md §3, Metabase LibreChat review). Next step: start the one that fits.
    // Evidence: LibreChat = multi-provider, switch models mid-chat, agents (Agent Builder), ChatGPT-like UI, settings mostly in a config file; MIT. On Podway LibreChat runs WITHOUT file chat (RAG) — dev build 16 Nov. AnythingLLM = workspaces of documents, Query mode answers from files with a source (dev test 17 Nov; live screenshot: demo coffee company, "where green coffee is stored"), desktop app, single-user by default with one-way multi-user, telemetry off on Podway; MIT. Admin made at launch for both (dev 16 Nov 18:17Z).
    // v2 18 Nov: rewritten after founder said posts are dry and look like twins — different shape (two jobs, a real example from our test), no shared section names.
    // IMAGES (own, redacted; dev's /host shots): 1) /host/librechat/2-models.webp after the LibreChat section, caption "LibreChat's model picker: switch models without leaving the chat."; 2) /host/anythingllm/1-chat.webp after the AnythingLLM section, caption "AnythingLLM answers from the documents in a workspace and links its sources."; 3) /host/librechat/4-agents.webp next to the Agent Builder line, caption "LibreChat's Agent Builder."
    // URL: /blog/librechat-vs-anythingllm
    // Approved by the owner word for word 2026-11-18 (a decision guide, so no testedOn box). Its "## On Podway" heading is
    // the owner's approved text, kept despite the rulebook's banned-heading list.
    slug: "librechat-vs-anythingllm",
    title: "LibreChat vs AnythingLLM: one is for talking, one is for reading",
    description:
      "Pick LibreChat if you want a ChatGPT you control with every model one click away, and AnythingLLM if what you really want is to ask questions about your own files.",
    date: "2026-11-18",
    updated: "2026-11-18",
    tags: ["librechat", "anythingllm", "openrouter", "self-host", "ai-chat", "comparison"],
    cta: { lead: "", label: "Start LibreChat", href: "/start?app=librechat", alt: { label: "Start AnythingLLM", href: "/start?app=anythingllm" } },
    body: `**LibreChat is the better pick if you want a ChatGPT you control, with every model one click away. AnythingLLM is the better pick if what you really want is to ask questions about your own files.**

They get compared a lot, but they solve different problems. Here is how I'd think about it.

## LibreChat: your own ChatGPT, with every model

Open LibreChat and it feels like ChatGPT. The difference is the model picker. You can ask Claude, then switch to GPT or Gemini in the same conversation and see who answers better. For people who use AI all day, that alone is worth it.

It is also built for a group from day one. Each person gets their own login and their own chats. And if you want to go further, its Agent Builder lets you make small helpers that use outside tools.

![LibreChat's Agent Builder with a club newsletter helper being set up](/host/librechat/4-agents.webp "LibreChat's Agent Builder.")

The catch: most of its settings live in a configuration file, not on a settings screen. Fine for some people, a wall for others.

![LibreChat's model picker searching OpenRouter models for claude](/host/librechat/2-models.webp "LibreChat's model picker: switch models without leaving the chat.")

## AnythingLLM: ask your documents

AnythingLLM starts from the other end. You make a workspace, drop in documents, and ask about them. When we tested it with a folder of made-up documents for a small coffee company, it answered "where do we store the green coffee?" from the right file and linked the source.

Two tips. Use its **Query** mode for document questions, so it sticks to your files. And keep one workspace per project or client, so answers don't mix.

It starts as a one-person app. You can switch on multi-user mode later, but you can't switch it off, so decide before you invite anyone. There is also a desktop version if you just want it on your own laptop.

![AnythingLLM answers where a demo coffee company stores green coffee, with a Sources link under each answer](/host/anythingllm/1-chat.webp "AnythingLLM answers from the documents in a workspace and links its sources.")

## So which one?

- You mostly chat, compare models, or want a shared AI chat for a team: **LibreChat**.
- You mostly ask about contracts, manuals, research or notes: **AnythingLLM**.
- You do both: run both. One OpenRouter key works in each.

Both are free under the MIT licence. Your chats stay on your server, but what you type, and the parts of your files used to answer, go to the AI provider you pick.

## On Podway

Pick the app and paste your OpenRouter key (a password-like code for the AI models), at launch or later. We create the admin login, back it up nightly and install safe updates. Connect your Claude or Codex plan and the pod gets an AI admin that says whether chat works yet; on LibreChat it also creates accounts for your colleagues and edits the model settings file for you. One honest note: we keep LibreChat light on Podway, without chat over your files. If documents are the point, go with AnythingLLM.

Each app has its own page: [LibreChat on Podway](/host/librechat) and [AnythingLLM on Podway](/host/anythingllm).`,
  },
  {
    // Brief. Reader: a Claude user who saw "trusted devices" (or a Remote Control error about it) and wants to add their device or turn the setting on. Question: "How do I add a trusted device in Claude?"
    // Shape: 3 things that confuse people (no Add device button / signing in every day / the computer running Claude Code), then a short part for Owners.
    // Modelled on: clauderemotecontrol.com, claudelab.net (2 posts), rohitai.com; facts from Anthropic's Remote Control docs (research/claude-trusted-devices-2026-11-18.md, fetched 18 Nov 2026).
    // Next step: sign in again on the device and accept the passkey prompt.
    // UNVERIFIED (kept out of text): exact toggle spot on Pro/Max; whether Admins (not only Owners) can turn it on; whether the 18-hour check hits the host CLI. Podway section: dev 18 Nov 08:29Z — pods set no DISABLE_TELEMETRY/DO_NOT_TRACK; all 38 pods use full OAuth (/login), not setup-token; 18h check is on viewing device per docs (no Trusted-Devices org tested).
    // Enrollment per docs: offered only shortly after full sign-in, first RC use after setting enabled; CLI auto; no-authenticator -> security key.
    // URL: /blog/claude-trusted-devices
    // Images: the error string rendered with the blog terminal template (an example, not a capture; first sentence of the message in the Claude Code 2.1.296 binary, which goes on "Please run `/login` in Claude Code to enroll this device."); claude auth login reused from the headless-login post (OAuth state redacted).
    // v2, approved by the owner word for word 2026-11-18 (no FAQ; no closing start link in the approved text, so the default CTA renders).
    slug: "claude-trusted-devices",
    // nextStep owner-approved 2026-12-14; end only (clicks: blog_cta_click).
    nextStep: {
      title: "Want your phone to reach Claude Code any time?",
      text: "Remote Control stops when your laptop sleeps. On Podway, Claude Code runs on its own computer that stays on, so your trusted phone can reach it day and night.",
      label: "Create my free pod",
      href: "/agent-computer",
      offer: true,
      noTop: true,
    },
    title: "Claude trusted devices: how to add one, and what the \"new device\" email means",
    description:
      "You don't add a trusted device from a menu. Got a \"new trusted device\" email? Here is how to check it was you.",
    date: "2026-11-18",
    updated: "2026-12-13",
    tags: ["claude", "remote-control", "trusted-devices", "security", "how-to"],
    body: `**You don't add a trusted device from a menu. Once Trusted Devices is turned on, Claude asks you to add a device the first time you use Remote Control on it, right after a fresh sign-in. You confirm with Face ID, Touch ID, Windows Hello or a security key, and that's it.**

Trusted Devices protects Remote Control: the feature that lets you watch and steer a Claude Code session from your phone or browser. With it on, only devices you have added can do that. It is off by default. On Team and Enterprise plans an Owner turns it on for everyone; on Pro, Max and Ultra you can turn it on for yourself.

## Got an email that "a new trusted device was added to your Claude account"?

A device is added only right after a full sign-in, when you open Remote Control on it. If you just did that on a new phone, browser or computer, it was you, and there is nothing to do. If not, open [your account settings](https://claude.ai/settings/account#trusted-devices) and remove the device from **Trusted devices**. That cuts it off at once. On a Team or Enterprise plan, also tell your admin: they can use **Sign out everywhere** to end all your sessions.

Most people who search for this are stuck on one of three things.

## "I can't find the Add device button"

There isn't one. Sign in on the phone, browser or Claude Desktop you want to use, then open a Remote Control session. Claude asks you to add the device; confirm it. To check it worked, open [your account settings](https://claude.ai/settings/account#trusted-devices): the device appears under **Trusted devices** with its name and date.

![The message Your organization requires Trusted Devices for Remote Control, but this device is not enrolled](/blog/claude-trusted-devices/trusted-devices-not-enrolled.webp "Example of the message.")

If Claude never asks, one of these is usually why:

- **The setting is off**, so there is nothing to add.
- **Your sign-in is not fresh.** Claude only offers to add a device shortly after a full sign-in. Sign out, sign back in, and open Remote Control again.
- **Your device has no Face ID, Touch ID or Windows Hello.** Use a hardware security key instead.

If your list shows **Sign in again to verify your device**, click **Sign in**.

## "Do I have to sign in again every day?"

No. About once a day Claude checks it is still you: if your last sign-in is more than 18 hours old, the next time you use Remote Control you get one Face ID or Touch ID prompt. One tap, not a full sign-in. Normal chat in Claude is not affected.

## "What about the computer running Claude Code?"

Nothing to do: it becomes trusted when you sign in to Claude Code. Two things can still block it on a server. Sign in with \`claude auth login\`, because a long-lived token from \`claude setup-token\` cannot start Remote Control. And if your organization requires trusted devices, the telemetry switches \`DISABLE_TELEMETRY\` and \`DO_NOT_TRACK\` must not be set.

![Terminal output of claude auth login with a claude.com sign-in link and a Paste code here prompt](/blog/claude-code-login-headless-server/claude-auth-login.webp "claude auth login on a server with no browser. Open the link on another device, then paste the code here. Link shortened.")

On Podway, Claude Code runs on its own always-on machine with a full login and none of those switches set, so Remote Control keeps working when your organization requires trusted devices. From your trusted phone you tell Claude what to build, and it sets up the project and its tools on that machine. The daily check stays on your phone.

## For Owners: turning it on

Go to **Organization settings > Capabilities > Remote sessions** and turn on **Require trusted devices**. Some older guides point to a different page; the current docs say Capabilities. To remove a lost phone, open the **Trusted devices** list and remove it there.

*Not to be confused with "Workspace not trusted", which is about trusting a project folder in Claude Code.*`,
  },
  {
    // Brief. Reader: someone who wants a private ChatGPT for themselves or a small team and keeps seeing both names. Question: "Open WebUI or AnythingLLM, which should I use?"
    // Shape: my pick + when I'd change my mind (Open WebUI by default, three cases that flip it to AnythingLLM).
    // Modelled on: Local AI Master, WZ-IT, Toolhalla, AiCybr, RunAIHome (research/owui-vs-anythingllm-best-articles-2026-11-18.md). Next step: start the one that fits.
    // Evidence: Podway defaults from dev tests 16-17 Nov 2026 (research/librechat-anythingllm-tested-facts-2026-11-16.md, dev-tests-w2-anythingllm-docs-2026-11-17.md): AnythingLLM single-user by default, multi-user one-way, telemetry off; Query mode answered document questions with a source, Agent mode once did not. Licences: Open WebUI branding clause >50 users/month (as in the approved LibreChat post); AnythingLLM MIT.
    // Open WebUI doc citations + small server: research/owui-tested-facts-2026-11-16.md ("1 Source" citation; ran on Small).
    // URL: /blog/open-webui-vs-anythingllm
    // v2, approved by the owner word for word 2026-11-18 (a decision guide, so no testedOn box, no FAQ).
    slug: "open-webui-vs-anythingllm",
    title: "Open WebUI vs AnythingLLM: chat first, or documents first?",
    description:
      "If you mostly want to chat with AI, alone or with a team, start with Open WebUI. If you mostly want to ask questions about a pile of documents, start with AnythingLLM.",
    date: "2026-11-18",
    updated: "2026-11-18",
    tags: ["open-webui", "anythingllm", "openrouter", "self-host", "ai-chat", "comparison"],
    cta: { lead: "", label: "Start Open WebUI", href: "/host/open-webui", alt: { label: "Start AnythingLLM", href: "/host/anythingllm" } },
    body: `**If you mostly want to chat with AI, alone or with a team, start with Open WebUI. If you mostly want to ask questions about a pile of documents, start with AnythingLLM.**

My default pick is Open WebUI, because most people start by chatting and add documents later. But there are three cases where I'd change my mind.

## When I'd pick AnythingLLM instead

**1. Your documents are the whole point.** AnythingLLM is built around workspaces: you drop in contracts, manuals or notes, then ask about them. In our test, a long manual was ready to ask about in under a minute, and each answer linked to the passage it came from. One tip: switch the workspace to **Query** mode for questions like this, so it sticks to your files instead of making things up.

![AnythingLLM answers where a demo coffee company stores green coffee, with a Sources link under each answer](/host/anythingllm/1-chat.webp "AnythingLLM answers from the files in a workspace, with a Sources link under each answer.")

![AnythingLLM workspace chat settings with Agent, Chat and Query modes and a system prompt](/host/anythingllm/6-workspace-settings.webp "Each AnythingLLM workspace has its own chat mode. Pick Query for document questions.")

**2. You work for several clients.** Each AnythingLLM workspace has its own documents and its own settings, so the answers for client A never mix with client B. Open WebUI can do knowledge collections too, but AnythingLLM makes this the centre of the app.

**3. It's just you, on your laptop.** AnythingLLM has a desktop app, so you can try it without any server at all.

## Why Open WebUI stays my default

It is a chat app first, and a good one: pick any model, switch in the middle of a conversation, attach a file when you need to and get an answer that names its source. It is also built for groups. You add people, put them in groups and decide what each group can use. AnythingLLM starts as a one-person app. You can switch on multi-user mode later, but you can't switch it off again, so decide before you invite anyone.

![Open WebUI's authentication settings with New Sign Ups off and Default User Role set to pending](/host/open-webui/6-signups-off.webp "Open WebUI manages users in its admin settings, including who can sign up.")

## Two things worth knowing

Both are free. AnythingLLM uses the MIT licence. Open WebUI asks you to keep its name and logo if more than 50 people use your copy in a month.

And privacy: your chats and files stay on your own server, but what you ask, and the parts of your files used to answer, go to the AI provider you connect. AnythingLLM also sends anonymous usage data to its makers by default. On Podway we switch that off for you.

## Trying one

On Podway you pick the app and paste an OpenRouter key (a password-like code for Claude, GPT, Gemini and other models). We create your admin login, back it up every night and install safe updates. Added the key after launch? Connect your Claude or Codex plan and tell the pod's AI admin: it puts the key where that app reads it, in Open WebUI's Connections or in AnythingLLM's settings file.

What each pod comes with: [Open WebUI](/host/open-webui) and [AnythingLLM](/host/anythingllm).`,
  },
  {
    // Brief. Reader: a non-technical person choosing a private ChatGPT for themselves, family or a small team.
    // Question: which of the two to run. Shape: a situation walked through (a 5-person agency wants one shared chat).
    // Modelled on: diyai.io's comparison, Open WebUI's own alternatives page, and the Requesty and Portkey comparisons. Next step: start one on Podway.
    // v4, approved by the owner word for word 2026-11-18 (a decision guide, so no testedOn box, no FAQ). Our test notes
    // (Open WebUI 0.13.3 and LibreChat v0.8.8 pods, 2026-11-16) are in the comments on origin/blog-w4-owui-vs-librechat.
    // LibreChat on Podway runs without its RAG services ("we leave them out"): environments/librechat compose.
    // Open WebUI licence: branding must stay when more than 50 users use a deployment in 30 days (its LICENSE).
    slug: "open-webui-vs-librechat",
    title: "Open WebUI vs LibreChat: what I'd set up for a small team",
    description:
      "For a family or a small team, I'd set up Open WebUI: everyone gets a login, you manage it all from the browser, and it can answer questions about your files. I'd only pick LibreChat if someone on the team already knows it, or you want to rebrand the chat as your own product.",
    date: "2026-11-17",
    updated: "2026-11-18",
    tags: ["open-webui", "librechat", "openrouter", "self-host", "ai-chat", "comparison"],
    cta: { lead: "", label: "Start Open WebUI", href: "/host/open-webui", alt: { label: "Start LibreChat", href: "/host/librechat" } },
    body: `**For a family or a small team, I'd set up Open WebUI: everyone gets a login, you manage it all from the browser, and it can answer questions about your files. I'd only pick LibreChat if someone on the team already knows it, or you want to rebrand the chat as your own product.**

Here is the situation I hear most often, and how each app handles it.

## "We want one private ChatGPT for the five of us"

Say you run a small agency. Everyone uses ChatGPT on their own card, and you would rather have one shared chat, with your own AI key, where you pay only for what people actually use.

**With Open WebUI**, you sign in as the admin, add your colleagues under Admin Panel, and connect one OpenRouter key (a password-like code that gives access to Claude, GPT, Gemini and hundreds of other models). Everyone logs in, picks a model, and chats. When someone asks "can it read our proposal PDF?", the answer is yes: upload it and ask, and the reply names the file it used.

![Open WebUI's authentication settings with New Sign Ups off and Default User Role set to pending](/host/open-webui/6-signups-off.webp "Open WebUI keeps its settings in admin screens, such as who can sign up.")

![An Open WebUI answer about leave notice and shift pay from an attached staff handbook, with a 1 Source citation](/host/open-webui/4-document.webp "Open WebUI answers from an attached file and names its source.")

**With LibreChat**, the chat itself feels even closer to ChatGPT, and switching models in the middle of a conversation is lovely. But most of its settings live in a configuration file, not on a screen. Adding a provider or changing a default means editing that file. And on Podway we run LibreChat without its document-search parts to keep it light, so "read our PDF" is not something it does here.

![LibreChat chat with a welcome note for new members of a running club, written by Claude Haiku 5.5](/host/librechat/1-chat.webp "LibreChat: a chat window close to ChatGPT, with your past chats on the left.")

## Where LibreChat wins

LibreChat uses the MIT licence: you can change it and put your own name on it with no strings attached. Open WebUI is free too, but once more than 50 people use your copy in a month, you must keep its name and logo. For a small team that never matters. For an agency that wants to sell a branded chat to clients, it does.

## The part that is the same

Both keep your chats on your own server, not in a big company's account. What people type still goes to the AI provider you connect, so pick one whose privacy policy you are happy with. Both work with OpenRouter, OpenAI and Anthropic, and one key works in either.

## Getting it running

Running either one yourself means renting a server and keeping it patched. On Podway you pick the app and paste your OpenRouter key. We create the admin login, connect the key, back everything up every night and install safe updates. Connect your Claude or Codex plan and an AI admin takes the fiddly parts: it checks that the key works, and on LibreChat it edits the settings file when you want a new model or provider.

Still choosing? Read [Open WebUI on Podway](/host/open-webui) or [LibreChat on Podway](/host/librechat) to see what you get with each.`,
  },
  {
    slug: "open-webui-openrouter-provider-returned-error",
    title: "Open WebUI + OpenRouter: fixing “Provider returned error”",
    description:
      "Real Open WebUI 0.13.3 errors with OpenRouter, word for word: Provider returned error, User not found, no tool endpoints, an empty model picker. What causes each one and the fix.",
    date: "2026-11-16",
    updated: "2026-11-16",
    tags: ["open-webui", "openrouter", "troubleshooting", "self-host", "ai-chat"],
    // Test pods 2026-11-16 (open-webui v0.13.3), scratchpad gtm-w2.txt "OPEN WEBUI ERRORS": every error string, the 469
    // models with a fake key, the 38 native tools, the 4 requests per first message (logging proxy), streaming on/off.
    // Function Calling: checked in a real v0.13.3 UI 2026-11-17 (scratch pod, headless Chromium). The sliders button in
    // the message box (tooltip "Model controls") opens a "Controls" popover; Advanced Params › Function Calling cycles
    // Default → Native → Legacy. Admin: Admin › Models › pencil › Advanced Params, or Model Defaults › Model Parameters.
    // Free limits: openrouter.ai/docs/api-reference/limits.md, checked 2026-11-16: 20/min; 50/day under 10 credits
    // purchased, 1000/day at 10 or more. Privacy: docs/guides/privacy/provider-logging (separate paid/free settings).
    cta: { lead: "Run Open WebUI on Podway, with nightly backups and safe weekly updates.", label: "See Open WebUI on Podway", href: "/host/open-webui" },
    testedOn:
      "Tested on Open WebUI 0.13.3, 16 Nov 2026. We broke the OpenRouter connection on purpose: a fake key, a wrong URL, a key in Headers, a model without tools, and a rate-limited free model.",
    body: `**In our Open WebUI 0.13.3 test, “Provider returned error” was an HTTP 429 from a rate-limited free model on OpenRouter. Retry later or choose another model.** Open WebUI did not show or log the reason. If you see a different error, find it below. The quoted headings are the exact text Open WebUI 0.13.3 showed us.

Two things surprised us. The connection check passed with a fake key and with a wrong URL. And a model without tool support failed even with every tool turned off.

## “Provider returned error”

A rate-limited free model gave us only this:

\`\`\`text
Provider returned error
\`\`\`

The Open WebUI log adds little:

\`\`\`text
HTTP 429 (rate_limited) ... message=Provider returned error
\`\`\`

OpenRouter's \`metadata.raw\` field can carry the provider's own message. Open WebUI 0.13.3 did not log it, with streaming on or off. For this error, the logs do not help. A log line that starts \`Provider returned error (non-streaming):\` exists, but it only appears when a 200 response carries an error body. Our 429 did not trigger it.

What to do:

- Retry after a minute. If it keeps failing, you may have reached the daily limit (next section).
- Choose another free model, or a paid one if you accept its cost.

OpenRouter's [error reference](https://openrouter.ai/docs/api_reference/errors-and-debugging) lists its error codes.

![An Open WebUI chat where Gemma 4 26B A4B (free) answered only with Provider returned error](/blog/open-webui-openrouter-provider-returned-error/provider-returned-error.webp "A rate-limited free model. The bubble gives no reason.")

## Why free models run out so fast

Free models (IDs that end in \`:free\`) have [their own limits](https://openrouter.ai/docs/api-reference/limits): 20 requests a minute, and 50 a day. After you buy 10 credits or more, the daily limit is 1,000.

In our test, one first message made 4 OpenRouter requests: the answer, the chat title, the follow-up suggestions, and the tags. We counted them through a logging proxy. If all 4 go to free models, 5 new chats within one minute reach the limit of 20.

## “No endpoints found that support tool use”

**Fix: set Function Calling to Legacy.** Turning tools off is not enough in 0.13.3.

A model without tool support gave us this, with a tool turned on:

\`\`\`text
No endpoints found that support tool use. Try disabling "get_time". To learn more about provider routing, visit: https://openrouter.ai/docs/guides/routing/provider-selection
\`\`\`

The log showed \`HTTP 404 upstream_error\`. Then we turned every tool off, and the same model still failed, this time naming \`get_current_timestamp\`. In our tests, Open WebUI 0.13.3 sent 38 built-in tool definitions with every chat, in native mode.

To change the mode, click the sliders icon next to the model name in the message box (its tooltip says **Model controls**). In the **Controls** panel, open **Advanced Params** and click the value next to **Function Calling** until it shows **Legacy**. The click cycles through Default, Native and Legacy. With Legacy, the same model answered normally. To set it for a model in every chat, an admin can go to **Admin › Models**, click the pencil next to the model, open **Advanced Params**, set **Function Calling** to **Legacy** and click **Save & Update**.

![The Controls panel in Open WebUI with Advanced Params open and Function Calling set to Legacy](/blog/open-webui-openrouter-provider-returned-error/function-calling-legacy.webp "Click the value until it says Legacy.")

![Gemma 3 4B failing with No endpoints found that support tool use, Try disabling get_current_timestamp](/blog/open-webui-openrouter-provider-returned-error/no-tool-endpoints.webp "No tools turned on, but Open WebUI still sent its built-in tools.")

## “User not found.”

OpenRouter rejected the API key (HTTP 401). We used a fake key. The connection check passed, 469 models loaded, and then the first chat failed:

\`\`\`text
User not found.
\`\`\`

The log showed:

\`\`\`text
Upstream openai-compatible request failed: HTTP 401 (authentication_failed) url=https://openrouter.ai/api/v1 model=anthropic/claude-haiku-5.5 code=401 message=User not found.
\`\`\`

OpenRouter's model list is public, so a full model picker does not prove that your key works. Copy the key again from [your OpenRouter keys](https://openrouter.ai/settings/keys), save it in the connection, and send a real message.

![Claude Haiku 5.5 answering User not found. to a short prompt](/blog/open-webui-openrouter-provider-returned-error/user-not-found.webp "The picker was full. The key was fake.")

## “Headers must be a valid JSON object”

The connection has a **Headers** field under **Advanced**. If you paste the bare key there, Open WebUI shows this, and saves nothing:

\`\`\`text
Headers must be a valid JSON object
\`\`\`

If you write it as JSON without the word Bearer, for example \`{"Authorization":"sk-or-..."}\`, it saves. Then the next chat failed with this (HTTP 401 in the log):

\`\`\`text
No API key in the Authorization header: expected "Bearer sk-or-...". Check that your OpenRouter API key environment variable is set
\`\`\`

Fix: clear the Headers field. Put the key in **API Key** and set **Auth** to **Bearer**.

## “Server connection verified”, then “No models available”

This is a URL without \`/api/v1\`. With only \`https://openrouter.ai\`, the check passed:

\`\`\`text
Server connection verified
\`\`\`

But zero models loaded. The model picker said:

\`\`\`text
No models available / Connect to an AI provider to start chatting
\`\`\`

A message failed with \`Model not selected\`. The log shows why: the address returned a web page, not JSON.

\`\`\`text
Connection error: 200, message='Attempt to decode JSON with unexpected mimetype: text/html; charset=utf-8', url='https://openrouter.ai/models'
\`\`\`

Fix: set the URL to \`https://openrouter.ai/api/v1\`. Do not add \`/chat/completions\`. Our [setup guide](/blog/open-webui-openrouter) shows every field.

![The Edit Connection dialog with the URL https://openrouter.ai and a Server connection verified message](/blog/open-webui-openrouter-provider-returned-error/verify-wrong-url.webp "The check passed. The URL is missing /api/v1.")

## A free model that your privacy settings block

**From OpenRouter's docs. We did not reproduce this.** Our account allows free endpoints, and we did not change its settings.

OpenRouter has [separate privacy settings for paid and free models](https://openrouter.ai/docs/guides/privacy/provider-logging). If you opt out of providers that may train on your prompts, OpenRouter does not send your requests to them. So a free model that only those providers serve can fail. Pick another model, or review your [privacy settings](https://openrouter.ai/settings/privacy). Change them only if you accept what they allow.

## The order I check things in

1. The URL ends in \`/api/v1\`.
2. The key is in **API Key**, Auth is **Bearer**, and Headers is empty.
3. One short message works.
4. A tool error? Set Function Calling to **Legacy**.
5. “Provider returned error” on a free model? Wait, or switch models.

On [Podway](/host/open-webui), you give your OpenRouter key when you create the pod. The URL and the key are filled in for you, so steps 1 and 2 are done. You still pick a model and send a test. If you connect your Claude or Codex plan, the pod's AI admin checks the connection on its first turn and tells you whether chat works. Still seeing “Provider returned error”? Ask it to look into which cause above it is.`,
  },
  {
    slug: "open-webui-openrouter",
    // nextStep DRAFT 2026-12-06, awaiting GTM/owner review; end only, /host link per GTM (content rulebook; clicks: blog_cta_click).
    nextStep: {
      title: "Have this connection filled in for you",
      text: "Paste your OpenRouter key when you create an Open WebUI pod on Podway and the connection is set up for you; connect your Claude or Codex plan and the pod's AI admin checks that chat works and creates accounts for the people you name.",
      label: "Start Open WebUI",
      href: "/host/open-webui",
      noTop: true,
    },
    title: "How to use Open WebUI with OpenRouter",
    description:
      "Connect Open WebUI to OpenRouter: the exact admin path, the five connection settings, choosing a default model, and a first test. Tested on Open WebUI 0.13.3.",
    date: "2026-11-16",
    updated: "2026-11-16",
    tags: ["open-webui", "openrouter", "self-host", "ai-chat", "how-to"],
    // Test pod 2026-11-16 (open-webui v0.13.3, a 3.8 GB pod): the path, fields, 434 models, the document timings and
    // the memory (1.14 GiB idle, 1.16 GiB peak, container) were all read on that pod.
    // Default embedding: open-webui v0.13.3 Dockerfile USE_EMBEDDING_MODEL=sentence-transformers/all-MiniLM-L6-v2 (a
    // local model, so indexing makes no OpenRouter call). "1 Source" and the correct answer: screenshot 4-document.
    cta: { lead: "Run Open WebUI on Podway: your OpenRouter key is filled in at launch.", label: "See Open WebUI on Podway", href: "/host/open-webui" },
    testedOn: "Tested on Open WebUI 0.13.3, 16 Nov 2026.",
    body: `To connect Open WebUI to OpenRouter, you need an OpenRouter API key and one connection in the admin settings. After that, OpenRouter's models appear in the model picker.

The connection settings are a few menus deep, so the full path is below. Start with one short chat. When that works, choose your default model, and try a document if you need one.

## 1. Get an OpenRouter key

In your OpenRouter account, create an API key. Add credits if you plan to use paid models. Keep the key ready for the next step.

OpenRouter bills you for model usage. That bill is separate from the cost of running Open WebUI.

## 2. Open the connection settings

Sign in to Open WebUI with an admin account. Click your avatar in the bottom-left corner. In version 0.13.3, the path is:

**Admin Panel > Settings > Admin > AI > Connections > Manage OpenAI API Connections**

The connection is not in your personal settings. Go through **Admin Panel** first.

To add a connection, click **+** next to **Manage OpenAI API Connections**. To change one, click the gear on its row.

## 3. Enter the connection details

Set the fields to these values:

| Field | Value |
|---|---|
| Connection Type | External |
| URL | \`https://openrouter.ai/api/v1\` |
| Auth | Bearer |
| API Key | Your OpenRouter API key |
| API Type | Chat Completions |

Check that the URL ends in \`/api/v1\`. Then click **Save**.

![The Edit Connection dialog for https://openrouter.ai/api/v1, with Bearer auth, the API key hidden, and Chat Completions](/host/open-webui/3-connection.webp "The finished connection. The key stays hidden.")

## 4. Pick a model and set it as your default

Go back to the chat and open the model picker. The models come from OpenRouter, so you do not add them one by one. Our test showed 434.

Type part of a name to filter the list. Pick a model in the picker and click **Set as default**.

![The model picker filtered to Gemini Flash Lite models, with Set as default at the bottom](/blog/open-webui-openrouter/model-search.webp "Search for a model, then click Set as default.")

## 5. Send a short test

Send a small prompt, for example: "Say hello in one sentence." Check that the answer comes from the model you picked. Then move on to longer chats. If you get an error instead, our [Open WebUI error guide](/blog/open-webui-openrouter-provider-returned-error) lists each one with its fix.

![A chat answer from Gemini 2.5 Flash Lite with three ideas for a bakery](/host/open-webui/1-chat.webp "A first answer. The model name is above it.")

## Want the connection filled in for you?

On [Podway](/host/open-webui), you can give your OpenRouter key when you create the pod. The connection is then filled in for you. Adding the key later? With your Claude or Codex plan connected, tell the pod's AI admin and it puts the key into Admin Panel → Settings → Connections. You still choose the model: open the picker, pick one, click **Set as default**, and send a short test.

## Can I chat with a document?

Open WebUI can answer questions about a file you attach. It indexes the file with a small local model, \`all-MiniLM-L6-v2\` by default, so this part does not use your OpenRouter credits.

In our test, a 1.4 KB file was ready in 0.6 seconds. The answer was correct and showed a "1 Source" citation. A 295 KB file became 1,200 chunks and took 48 seconds.

Start with a small file and ask something you already know the answer to. Check the answer and its source.

![An answer about leave notice and Saturday pay from an attached staff handbook, with a 1 Source citation](/host/open-webui/4-document.webp "The answer names its source.")`,
    faqs: [
      {
        q: "Why is OpenRouter under OpenAI API Connections?",
        a: "OpenRouter uses the same API format as OpenAI. Open WebUI puts every connection of that type in one list.",
      },
      {
        q: "Why don't I see any models?",
        a: "Open the connection again. Check that the URL is exactly https://openrouter.ai/api/v1, that the key is the one from your OpenRouter account, and that Auth is Bearer and API Type is Chat Completions. Then check that your OpenRouter account has credits.",
      },
      {
        q: "What does it cost?",
        a: "OpenRouter charges for each model call, at the model's price. Our whole test cost about $0.03. Your cost depends on the models you use.",
      },
    ],
  },
  {
    slug: "claude-dispatch-computer-must-stay-on",
    // Body = GTM's v3 text (owner-approved 2026-12-10), verbatim. nextStep from GTM's spec (2026-12-06); clicks: blog_cta_click.
    nextStep: {
      title: "Want to give Claude work from your phone without leaving your computer on?",
      text: "On Podway, Claude Code has its own computer that stays on. Send the task from the Claude app, and it does the work there.",
      label: "Create my free pod",
      href: "/agent-computer",
      offer: true,
    },
    title: "Can Claude keep working when your computer is off? 3 ways",
    description:
      "Dispatch needs your computer awake, and Anthropic is retiring it. What happens to your tasks now, and 3 ways to keep Claude working.",
    date: "2026-10-29",
    updated: "2026-12-10",
    tags: ["claude", "dispatch", "cowork", "small-business", "sleep"],
    body: `You give Claude a task from your phone, close the laptop and head out. Two hours later you open the Claude app, and the task hasn't moved.

If you sent it through Dispatch, that's expected. Dispatch does the work on your own computer, inside the Claude Desktop app. When the laptop sleeps or the app closes, Claude has nowhere to work. And there's a second surprise now: Anthropic is retiring Dispatch.

## What happened to Dispatch?

Anthropic is turning Dispatch off account by account. You see a notice in Dispatch seven days before it switches off for you. After that it disappears from Claude Desktop and the web, and on your phone the Dispatch tab becomes read-only if you have chat history. If you can't find Dispatch at all, it may already be off for your account, or you never had it: it was a limited beta that new users couldn't join.

Your memory and chats don't move on their own. Once the notice appears, open Claude Desktop, go to Settings > Desktop app, and copy it to a project (Pro, Max and Ultra) or, on any plan, download it as files. You have at least 30 days. Scheduled tasks come over only as a list, so set up again the ones you still need.

## So will Claude keep working with the laptop closed?

Yes, if the task runs in the cloud. Since 6 October, new Cowork tasks on Pro, Max and Ultra plans run on Anthropic's servers. Close the laptop and Claude keeps going, and scheduled tasks run with no device online. For a morning email brief or a weekly report from your connected tools, this is the answer, and it uses your normal plan.

![Three boxes: on your laptop the task stops when it sleeps; in Anthropic's cloud it keeps going but can't reach your files; on a computer of its own it keeps going and keeps its files](/blog/claude-dispatch-computer-must-stay-on/where-it-runs.webp "Where your task runs decides whether it survives a closed laptop.")

The catch is your own computer. A task that needs a file that only lives on your laptop, an app on it, or its browser still needs Claude Desktop open and the computer awake. Anthropic says it plainly: Projects and Cowork don't match Dispatch feature for feature.

## How to keep your computer awake for Claude

If the work has to touch your computer, the honest fix is to leave it on: plugged in, awake, Claude Desktop open. On a Mac you can stop it sleeping in Settings or with \`caffeinate\`, and our [Mac sleep guide](/blog/claude-code-mac-sleep) walks through it. That works until you take the laptop with you, or a restart lands in the middle of a task.

## When the job needs a computer of its own

Some work doesn't belong on your laptop or in a chat: a small app with a database, a script that runs every night, files that should still be there next week. Podway is built for that. A pod is a cloud computer that stays on, with Claude Code running on it under your own Claude plan. You tell Claude the job from the Claude app on your phone, and it sets up the project, its services and its schedule on the pod. The app reaches the pod through Claude Code's Remote Control, which the Dispatch retirement doesn't touch. On Team and Enterprise plans, an Owner has to turn on Remote Control first.

![The Podway pod page with Claude ready and an Open in Claude button](/blog/podway/cockpit-open-in-claude.webp "A pod with Claude ready. Open in Claude takes you to the session in the Claude app.")

${FREE_OFFER} A pod won't click through Excel on your laptop, though. For that, keep the laptop awake.

[Try a free pod](/agent-computer?ref=blog-claude-dispatch-computer-must-stay-on)

*Last reviewed 10 December 2026, against Anthropic's Claude help pages.*`,
  },
  {
    // Brief. Reader: a Claude Code user choosing between Anthropic's cloud sessions and their own always-on machine. Question: which one do I need?
    // Next step: pick by whether the work ends or must keep running. Body = GTM's FINAL text 1-2/3 (2026-12-06), verbatim;
    // its ### headings ship as ## (the renderer's only level). Image dropped: its caption said "Pro or Max" and GTM's text has none.
    slug: "claude-code-cloud-sessions-vs-always-on-computer",
    title: "Claude Code cloud sessions vs an always-on computer",
    description:
      "Cloud sessions suit tasks that end. If a server, database or nightly job must keep running between your messages, Claude Code needs a computer that never sleeps.",
    date: "2026-10-25",
    updated: "2026-12-06",
    tags: ["claude-code", "cloud-sessions", "remote-control", "comparison"],
    body: `A cloud session is good for a task that ends, like fixing a bug and opening a pull request. If your dev server, your database or files that are not on GitHub must still be there tomorrow, use a computer that stays on, because a cloud session's machine [pauses and is later reclaimed](https://code.claude.com/docs/en/cloud-environments).

## What is still there the next morning

Say at 6 pm you ask Claude to add a search page to your app, start the dev server, and load some test data, so you can check it from your phone later.

**In a cloud session**, Claude gets a fresh computer with a [copy of your GitHub repo](https://code.claude.com/docs/en/claude-code-on-the-web). You close your laptop, and Claude keeps working. A few minutes after it goes quiet, the session pauses. In the morning your conversation is there, and so is the code Claude pushed to a branch. The dev server and the test database are gone. So is any file that was never pushed. The next session starts again from a clean copy of the repo.

**On an always-on computer**, you come back to the same machine. The conversation, the files and the branch are there. The dev server still runs, and the database still has yesterday's data.

| In the morning | Cloud session | Always-on computer |
|---|---|---|
| The conversation | Yes | Yes |
| Code Claude pushed to GitHub | Yes | Yes |
| Files that are not on GitHub | No | Yes |
| A dev server or database that was running | No | Yes |

## How your code gets back to GitHub

In a cloud session, Claude works on a branch and pushes it, and you open a pull request. On an always-on computer, Claude uses git there, like on your laptop. The machine needs access to your GitHub: on a rented server you add a token or SSH key; on Podway you connect GitHub once in the dashboard.

## What it costs

A cloud session costs nothing extra. It counts toward your normal Claude plan usage. An always-on computer costs the machine, and you still need your Claude plan (Pro, Max, Team or Enterprise) for the AI work. You can rent a server and set it up yourself, or use a ready one.

Comparing a cloud VM you run from a terminal? See [Beam vs Podway](/compare/beam).

## Starting from your terminal

You can start a cloud session from your terminal with \`claude --cloud "your task"\`. It copies your branch as it is on GitHub, not the files on your laptop, so push first. \`claude --teleport\` pulls a cloud session down into your terminal. It does not work the other way. To move a running session up to the cloud, use the "Continue in cloud" button in the Claude Desktop app.

## Two special cases

**A task that repeats.** Anthropic's [cloud scheduled tasks](https://code.claude.com/docs/en/routines) run a saved prompt on a repo at most once an hour, from an API call, or on a GitHub event like a new pull request. They run in auto mode, where a classifier allows or blocks each action. They do not keep a server running between runs.

**Zero Data Retention, HIPAA or customer-managed keys.** These organizations [can't start cloud sessions](https://code.claude.com/docs/en/claude-code-on-the-web), and Remote Control is off for them too. Cloud sessions also need a claude.ai sign-in, so they don't work through Amazon Bedrock or Google Cloud. For these teams, the answer is a computer the organization controls, reached over SSH.

## If you want the always-on computer ready-made

On [Podway](/agent-computer), you sign in on the web, create a pod and press Connect Claude. You sign in to Claude once. Then you open the session in the Claude app on your phone, through [Remote Control](https://code.claude.com/docs/en/remote-control). Ask Claude for a database, a worker or a nightly job, and it installs it on the pod, where it keeps running next week. The pod is backed up every night. It uses your Claude plan (Pro, Max, Team or Enterprise). Pods start at $4/month. ${FREE_OFFER}`,
    faqs: [
      { q: "Is Podway part of Anthropic?", a: "No. It is an independent product that runs the official Claude Code on your own Claude account." },
    ],
  },
  {
    // Brief. Reader: someone running Claude Code on a server over SSH whose session dies when the connection drops. Question: how do I keep it running?
    // Body = GTM's FINAL text (.scratch/tmux-final.md, 2026-12-07), verbatim. Its FAQ ships as `faqs` (FAQPage JSON-LD); its closing
    // "If you'd rather not manage this" section is the end next-step box (title + text verbatim). CTA routing (#888): the button goes
    // to /agent-computer, not GTM's /start; GTM's second "How it works" button (/agent-computer) is dropped as the same target.
    // Shots: dev test 7 Dec 2026 (.scratch/tmuxtest), shipped as WebP; captions are ours, not GTM's.
    slug: "claude-code-tmux",
    nextStep: {
      title: "If you'd rather not manage this",
      text: "On a Podway pod, Claude Code runs in a session that survives a dropped connection, starts again by itself after a restart, and Remote Control reconnects by itself. You sign in once with Connect Claude and open the session from the Claude app.",
      label: "Create my free pod",
      href: "/agent-computer",
      offer: true,
      noTop: true,
    },
    title: "Run Claude Code in tmux so it keeps going when SSH drops",
    description:
      "Run Claude Code inside tmux on your server so it keeps working when SSH drops: the setup, four tmux.conf lines, and fixes for flicker and scrolling.",
    date: "2026-12-07",
    updated: "2026-12-07",
    testedOn: "Tested on: Claude Code 2.1.321, tmux 3.4, Ubuntu server, 7 Dec 2026",
    tags: ["claude-code", "tmux", "ssh", "server", "how-to"],
    body: `If you run Claude Code on a server over SSH, run it inside tmux. When your connection drops, Claude Code keeps working, and \`tmux attach\` puts you back in front of it.

We checked this on a server: in a plain SSH session, a dropped connection killed \`claude\` and the task it was on. Inside tmux, only our window closed. Claude Code kept running as the same process, and the screen was unchanged when we came back.

## Start it

**1. Open a tmux session.** Install tmux first if you don't have it (\`sudo apt install tmux\` on Ubuntu or Debian).

\`\`\`
tmux new -s work
\`\`\`

![A terminal on a server inside a new tmux session named work](/blog/claude-code-tmux/1-tmux-new.webp "tmux new -s work: you are now inside a session called work.")

**2. Start Claude Code in your project.**

\`\`\`
cd ~/your-project
claude
\`\`\`

![Claude Code started inside tmux, with a hint to scroll with PgUp and PgDn](/blog/claude-code-tmux/2-claude-running.webp "Claude Code notices tmux and tells you how to scroll.")

**3. Leave it running.** Press \`Ctrl+b\`, then \`d\`. You can also just close the laptop: a dropped connection does the same thing.

![The terminal after Ctrl+b d, showing detached from session work](/blog/claude-code-tmux/3-detached.webp "Ctrl+b, then d. Claude Code keeps working.")

**4. Come back later**, from any SSH login:

\`\`\`
tmux ls
tmux attach -t work
\`\`\`

![tmux ls listing the session work with 1 window after reconnecting](/blog/claude-code-tmux/4-tmux-ls.webp "tmux ls: the session is still there.")

![Claude Code still running after tmux attach -t work](/blog/claude-code-tmux/5-attach.webp "tmux attach -t work: the same Claude Code, mid-task.")

## Put these four lines in ~/.tmux.conf first

Two things break with tmux's default settings: Shift+Enter, and Claude Code's notifications. [Anthropic's terminal guide](https://code.claude.com/docs/en/terminal-config#configure-tmux) gives these lines:

\`\`\`
set -g allow-passthrough on
set -g focus-events on
set -s extended-keys on
set -as terminal-features 'xterm*:extkeys'
\`\`\`

Run \`tmux source-file ~/.tmux.conf\`, then detach, attach again and restart Claude Code. The last two lines make Shift+Enter add a new line instead of sending your message. The first two let Claude Code's "done" notifications reach your own terminal. Until you do this, \`Ctrl+J\` gives you a new line.

## The other things people run into

**The screen flickers or text overlaps.** This is the [most reported tmux problem](https://github.com/anthropics/claude-code/issues/29937). tmux up to version 3.6 doesn't support synchronized output, so redraws flicker more than in a plain terminal. Check \`tmux -V\`. The [fix Anthropic gives](https://code.claude.com/docs/en/fullscreen#use-with-tmux) is a newer tmux, or running Claude Code outside tmux.

**You can't scroll back or search.** In fullscreen mode, Claude Code draws on its own screen, so tmux's copy mode finds nothing. Inside Claude Code, use PgUp and PgDn. For the mouse wheel, add \`set -g mouse on\`. To get the whole conversation into tmux's scrollback, press \`Ctrl+o\`, then \`[\`. After that, tmux copy mode and search work. If you'd rather have tmux's normal scrollback all the time, run \`/tui default\` to switch fullscreen off.

**Copying text.** When you select text with the mouse, Claude Code copies it to the tmux paste buffer, and over SSH to your own clipboard if your terminal allows it.

**Colors look washed out.** Under tmux, Claude Code uses 256 colors on purpose. If your terminal does full color, set \`CLAUDE_CODE_TMUX_TRUECOLOR=1\` in your shell ([documented here](https://code.claude.com/docs/en/env-vars)).

**Ctrl+b runs into tmux.** Claude Code uses \`Ctrl+b\` to send a running task to the background, and tmux grabs it first. Press it twice.

**Pasting an image doesn't work.** Under tmux there is no fix for this today. Put the image on the server and give Claude Code the path.

## Several Claude Code sessions at once

Open one tmux window per task (\`Ctrl+b\`, then \`c\`) and start \`claude\` in each. If the tasks touch the same repo, give each its own worktree: \`claude -w fix-login --tmux\` starts Claude Code in a new git worktree inside its own tmux session.

## Check on it from your phone

tmux keeps Claude Code alive, but you still need SSH to see it. Type \`/remote-control\` in the session, then open it in the Claude app. See [how Remote Control works](https://code.claude.com/docs/en/remote-control).

## What tmux can't do

**Survive a reboot.** tmux lives in the server's memory. After a restart, the session, Claude Code and Remote Control are gone. Saved files stay, and \`claude --continue\` picks up the last conversation. To have it start by itself, check where \`claude\` is (\`which claude\`), then add a line with \`crontab -e\`:

\`\`\`
@reboot tmux new -d -s work 'cd ~/your-project && ~/.local/bin/claude'
\`\`\`

**Keep you signed in.** Claude Code's sign-in on a server expires after about 30 days, and then Claude stops until you sign in again. Here is [how to sign in with no browser](/blog/claude-code-login-headless-server).

**Keep Remote Control connected.** If the Claude app shows the session as offline, check \`tmux ls\` first. If the session is still there, the drop is on the Remote Control side; see [why Remote Control disconnects](/blog/claude-code-remote-control-disconnects).`,
    faqs: [
      { q: "tmux, screen or Zellij?", a: "All three keep a session alive after a drop. We tested tmux, and Anthropic's terminal guide covers tmux. Claude Code's split-pane agent teams don't support Zellij yet (an open request on GitHub)." },
      { q: "Can I attach from two places at once?", a: "Yes. Run `tmux attach -t work` from a second login. Both windows show the same session, and you type into the same Claude Code." },
    ],
  },
  {
    // Brief. Reader: a developer weighing a self-run VPS against a managed computer for Claude Code. Question: should I run it on a VPS with tmux, or use Podway?
    // Next step: set up the VPS in 6 steps, or start a pod. v2 text approved by the owner word for word, 2026-11-17.
    slug: "claude-code-vps-tmux-vs-podway",
    title: "Claude Code on a VPS with tmux vs Podway",
    description:
      "Claude Code on a cheap VPS inside tmux runs 24/7 and works well if you are comfortable running a Linux server; if you would rather not, Podway does the upkeep for you.",
    date: "2026-10-25",
    updated: "2026-11-17",
    tags: ["claude-code", "vps", "tmux", "remote-control", "comparison"],
    body: `**If you are comfortable running a Linux server, Claude Code on a cheap VPS inside tmux works well: it runs 24/7 and you reach it from your phone with Remote Control. The cost is your time: an evening to set up, then updates, logins and restarts. If you'd rather not run a server, Podway does those parts for you.**

## Which one fits you

| You want… | Pick |
|---|---|
| Full control and the lowest price | A VPS |
| You already run Linux servers | A VPS |
| No server work at all | Podway |
| To be told when something breaks, and automatic restarts | Podway |

## The VPS way, in 6 steps

All commands go in the terminal on your server, over SSH.

1. **Rent a small Linux VPS** and secure it: a normal user, SSH keys only, a firewall.
2. **Install Claude Code** with the official installer, which keeps itself updated: \`curl -fsSL https://claude.ai/install.sh | bash\`
3. **Sign in:** \`claude auth login\`, then open the link on your laptop and paste the code back. See [logging in with no browser](/blog/claude-code-login-headless-server).
4. **Start it inside tmux** so it survives when you close SSH:
   \`\`\`
   tmux new -s claude
   cd ~/your-project
   claude remote-control
   \`\`\`

![Terminal output of claude remote-control: Connected, your-project, and a link to continue in the Claude app](/blog/claude-code-vps-tmux-vs-podway/claude-remote-control-server.webp "claude remote-control on the server. Press space for a QR code to scan with the Claude app. The link wraps, and its ID is hidden.")

5. **Connect your phone:** press space for a QR code, scan it with the Claude app, then leave tmux with \`Ctrl-b d\`.
6. **Make it come back after a reboot:** add this line with \`crontab -e\`:
   \`\`\`
   @reboot tmux new -d -s claude 'cd ~/your-project && ~/.local/bin/claude remote-control'
   \`\`\`

## What it costs after day one

The monthly bill is small. The real cost is looking after the server:

- **Updates and reboots.** Security patches need applying. If the reboot line breaks, nothing comes back, and you find out from your phone.
- **Logins.** When your Claude login expires, Remote Control stops until you SSH in and run \`/login\`.
- **Nothing tells you it's down.** You notice when the phone shows nothing.
- **Backups.** Your work lives on one disk unless you set up backups yourself.

None of this is hard. It adds up to an hour here and there, usually when you'd rather do something else.

## The ready-made version

A [Podway](/agent-computer) pod is the same always-on setup without the evening of work: Claude Code is already installed and starts by itself. Once you sign in with the **Connect Claude** button, you tell Claude what you want running, and it installs the packages, sets up the project and keeps its services running on the pod. Podway restarts Claude after a crash, warns you before your login expires and keeps nightly backups. ${FREE_OFFER}

![Podway pod page warning that Claude's login expires in about 3 days, with a Reconnect Claude button](/blog/podway/login-expiring-reconnect.webp "Podway warns you before your Claude login expires. One click reconnects it.")

What you give up: some control. A VPS is yours to change any way you like.

*Step 4's server mode and the QR code on the space bar are from [Anthropic's Remote Control docs](https://code.claude.com/docs/en/remote-control), and the \`/login\` fix for an expired login from its [error reference](https://code.claude.com/docs/en/errors). Checked 21 Nov 2026.*`,
    faqs: [
      { q: "Do I still need a Claude plan on a VPS or on Podway?", a: "Yes, both use your own Claude Pro or Max plan. On a Team or Enterprise plan, your Owner must [turn on Remote Control](/blog/claude-code-remote-control-team-plan) first." },
      { q: "Is tmux enough?", a: "For closing SSH, yes. It does not help when the server reboots or Claude crashes. See [tmux alternatives](/blog/claude-code-tmux-alternative)." },
    ],
  },
  {
    // Brief. Reader: a Mac user whose Claude Code session dies when the Mac sleeps. Question: how do I keep it running?
    // Next step: keep the Mac awake, or run Claude on a computer that never sleeps. v2 text approved by the owner word for word, 2026-11-17.
    slug: "claude-code-mac-sleep",
    // nextStep from GTM's spec (2026-12-06), DRAFT awaiting owner approval; clicks: blog_cta_click.
    nextStep: {
      title: "Tired of keeping your Mac awake?",
      text: "Run Claude Code on a cloud computer that never sleeps. It keeps coding and running your tests while your Mac sleeps, and you check in from your phone.",
      label: "Create my free pod",
      href: "/agent-computer",
      offer: true,
    },
    title: "How to keep Claude Code running when your Mac sleeps",
    description:
      "Claude Code stops when your Mac sleeps, even with Remote Control on; keep the Mac awake with caffeinate, a power setting or Amphetamine, or run Claude on a computer that never sleeps.",
    date: "2026-10-25",
    updated: "2026-11-17",
    tags: ["claude-code", "remote-control", "macos", "sleep"],
    body: `**When your Mac sleeps, Claude Code stops, even with Remote Control on: your phone is only a window into Claude running on the Mac. Keep the Mac awake with \`caffeinate\`, a power setting or the free Amphetamine app, or run Claude on a computer that never sleeps.**

When the Mac wakes and goes back online, Claude Code reconnects and carries on. Nothing is lost, but nothing happened while it slept.

## Which fix fits you

| Your situation | Use |
|---|---|
| A few hours away, lid open, charger in | \`caffeinate\` |
| A Mac that lives on a desk, always plugged in | A power setting (\`pmset\`) |
| You prefer a menu-bar switch to the terminal | Amphetamine |
| The lid has to close, or you need it overnight every night | A computer that never sleeps |

## caffeinate: free, built into macOS

In Terminal on your Mac, start Claude Code like this:

\`\`\`
caffeinate -dims claude
\`\`\`

![A terminal running caffeinate -dims claude, with the Claude Code welcome screen](/blog/claude-code-mac-sleep/caffeinate-claude.webp "caffeinate starts Claude Code as usual. The Mac stays awake until you quit Claude.")

The Mac stays awake for as long as Claude runs, and can sleep again when you quit. **Closing the lid still puts a MacBook to sleep**, unless it is plugged in with an external display connected.

## A power setting: for a Mac on a desk

To stop the Mac sleeping whenever it is on the charger:

\`\`\`
sudo pmset -c sleep 0
\`\`\`

To undo it later: \`sudo pmset -c sleep 1\`. There is also a setting that stops sleep with the lid closed (\`disablesleep\`), but a closed MacBook in a bag then stays hot and drains its battery. Avoid it.

## Amphetamine: free menu-bar app

[Amphetamine](https://apps.apple.com/app/amphetamine/id937984704) on the Mac App Store does the same as \`caffeinate\` with a switch: keep awake for 2 hours, or while a certain app runs.

## A Mac that stays on, or no Mac at all

If you have a spare Mac mini, it can be Claude's computer. In System Settings > Energy, turn on "Prevent automatic sleeping when the display is off" and "Start up automatically after a power failure". You still have to keep it updated and signed in.

## Or let your Mac sleep

[Podway](/agent-computer) gives Claude Code its own cloud computer that never sleeps, so your Mac can sleep, travel or close. To move the work there, tell Claude which project to pick up and what to run: it sets up the tools and the project on the pod and keeps going after you shut the lid. During early access, one Small pod is free.

![The Podway pod page with Claude ready and an Open in Claude button](/blog/podway/cockpit-open-in-claude.webp "Your pod on Podway. Open in Claude opens the session in the Claude app.")

*That your phone is only a window into Claude on the Mac, and that the session reconnects when the Mac wakes, is from [Anthropic's Remote Control docs](https://code.claude.com/docs/en/remote-control), read on 17 Nov 2026. The \`caffeinate\` and \`pmset\` commands are macOS's own.*`,
    faqs: [
      { q: "Doesn't Claude Code keep the Mac awake by itself?", a: "Partly. Recent versions hold off idle sleep while Claude is actively working. They don't while Claude waits for your next message, and nothing prevents sleep when you close the lid." },
    ],
  },
  {
    // Brief. Reader: a Claude Code user who hit "Remote Control environments are not available for your account". Question: why, and how do I fix it?
    // Next step: run claude doctor and fix the one cause it names. v2 text approved by the owner word for word, 2026-11-17.
    slug: "remote-control-environments-not-available",
    title: "\"Remote Control environments are not available for your account\": how to fix it",
    description:
      "This error means Anthropic decided your account cannot use Remote Control; run claude doctor to see which check failed, then fix that one cause.",
    date: "2026-10-25",
    updated: "2026-12-13",
    tags: ["claude-code", "remote-control", "troubleshooting"],
    body: `Got a message that says this *environment* can't use Remote Control, not your account? That is a different error: [here is what it means](/blog/remote-control-not-available-in-this-environment).

**This error means Anthropic checked whether your account can use Remote Control, and the answer was no. Run \`claude doctor\` first: its Remote Control line names the check that failed. Then fix that one cause from the list below.**

![A terminal showing claude remote-control and the message Remote Control environments are not available for your account](/blog/remote-control-environments-not-available/rc-environments-not-available.webp "Example of the message.")

Remote Control lets you use a Claude Code session from the Claude app on your phone. All commands below go in the terminal on the computer where Claude Code runs.

![claude doctor output whose Remote Control section says it requires a claude.ai subscription and lists Not signed in to claude.ai](/blog/remote-control-environments-not-available/claude-doctor-signed-out.webp "claude doctor on a computer that is not signed in to claude.ai. The Remote Control section lists each check that failed.")

## The 5 usual causes, in order

**1. You are not signed in with your Claude account.** Remote Control needs a claude.ai login (Pro, Max, Team or Enterprise). An API key, a token from \`claude setup-token\`, Amazon Bedrock, Google Vertex or a proxy all block it. Find stray settings with:

\`\`\`
env | grep -E 'ANTHROPIC|CLAUDE_CODE|DISABLE_|DO_NOT_TRACK'
\`\`\`

If you see \`ANTHROPIC_API_KEY\`, \`ANTHROPIC_AUTH_TOKEN\`, \`CLAUDE_CODE_OAUTH_TOKEN\` or \`ANTHROPIC_BASE_URL\`, remove it from your shell profile (\`~/.zshrc\`, \`~/.bashrc\`), any project \`.env\` file and the \`env\` block of \`settings.json\`.

**2. Your organization has not turned it on.** On Team and Enterprise plans, Remote Control is off until an Owner turns it on. See [how to turn it on for a Team plan](/blog/claude-code-remote-control-team-plan). Run \`/status\` to check which organization you are signed in to: an old work login can hide your personal Pro plan.

**3. A privacy setting blocks the check.** \`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC\`, \`CLAUDE_CODE_DISABLE_FEATURE_FLAGS\` and \`DISABLE_GROWTHBOOK\` turn off the check that Remote Control needs. Remove them. (\`DISABLE_TELEMETRY\` and \`DO_NOT_TRACK\` are fine on recent versions, unless your organization requires Trusted Devices.)

**4. Your account info is out of date**, usually right after a plan change. Sign out and in again:

\`\`\`
claude auth logout
claude auth login
\`\`\`

Choose the claude.ai option, not the Console one.

**5. Your Claude Code is old.** Run \`claude update\`, then \`claude doctor\` again.

## Still failing?

Start a normal session and turn it on from inside:

\`\`\`
claude
/remote-control
\`\`\`

Some people find this works when \`claude remote-control\` does not. If \`claude doctor\` says you are eligible and it still fails, the problem is on Anthropic's side. Add your version and the \`claude doctor\` output to [GitHub issue #29449](https://github.com/anthropics/claude-code/issues/29449).

## How you know it works

\`claude remote-control\` prints a session link. In the Claude app, under **Code**, your session shows a computer icon with a green dot.

If the message talks about the environment instead of your account, [that's a different cause](/blog/remote-control-not-available-in-this-environment).

## Skipping the terminal altogether

![The Connect Claude step on Podway with a Sign in with Claude button](/blog/podway/connect-claude.webp "On Podway you sign in with Connect Claude, and Remote Control is on from the start.")

[Podway](/agent-computer) is an always-on cloud computer for Claude Code where Remote Control is on from the start, so none of the fixes above apply. After you sign in with **Connect Claude**, you describe the project from the Claude app, and Claude creates it and installs its tools on the pod. On a Team or Enterprise plan, your Owner still has to turn on the toggle.`,
  },
  {
    // Brief. Reader: a Claude Code user whose phone keeps losing the Remote Control session. Question: why does it disconnect, and how do I stop it?
    // Next step: run /remote-control to reconnect, then fix the cause. v2 text approved by the owner word for word, 2026-11-17.
    slug: "claude-code-remote-control-disconnects",
    // nextStep from GTM's spec (2026-12-06), DRAFT awaiting owner approval; clicks: blog_cta_click.
    nextStep: {
      title: "Most drops start on your computer.",
      text: "On Podway, Claude Code works on a computer that stays on. After a restart or a network drop, Podway reconnects Remote Control by itself.",
      label: "Create my free pod",
      href: "/agent-computer",
      offer: true,
    },
    title: "Claude Code Remote Control keeps disconnecting: causes and fixes",
    description:
      "Remote Control drops when your computer sleeps, the network changes, or your login expires. Here is how to tell which one it is and reconnect.",
    date: "2026-10-25",
    updated: "2026-11-17",
    tags: ["claude-code", "remote-control", "troubleshooting"],
    body: `**Remote Control drops for one of five reasons: your computer slept, the network changed, Claude Code stopped, your login expired, or the session sat idle too long. To reconnect, type \`/remote-control\` in the Claude Code session on your computer. To stop it happening again, fix the cause below.**

Remote Control is a live link from the Claude app on your phone to Claude Code running on your computer. If anything on the computer side stops, the link drops. All commands below go in the terminal on that computer.

## First, look at the computer

The phone only says "disconnected". The computer tells you why:

- **The terminal says \`Remote Control disconnected\` and a reason:** follow it. Usually that means \`/login\`, then \`/remote-control\`.
- **Claude Code is running with no error:** it reconnects by itself once the computer is awake and online. Wait a minute.
- **Claude Code is not running:** start it again with \`claude --continue\`, then \`/remote-control\`.

## 1. The computer slept

Nothing runs while a computer sleeps. Keep it awake while Claude works:

- **Mac:** \`caffeinate -dims claude --remote-control\` keeps it awake while Claude runs. Closing a MacBook lid still sleeps it. See [our Mac guide](/blog/claude-code-mac-sleep).
- **Windows:** \`powercfg /change standby-timeout-ac 0\` (in an admin terminal) stops sleep while plugged in.
- **Linux:** \`systemd-inhibit --what=idle:sleep claude --remote-control\`.

## 2. The network changed

After a Wi-Fi switch or a VPN change, a normal Claude Code session keeps retrying and reconnects by itself. \`claude remote-control\` (server mode) gives up after about 10 minutes. On a shaky connection, start Claude with \`claude --remote-control\` instead.

## 3. Claude Code stopped

Closing the terminal, the Desktop app or an SSH window ends the session. On a remote server, run Claude inside tmux so it survives:

\`\`\`
tmux new -s claude
claude remote-control
\`\`\`

Leave it running with \`Ctrl-b d\`.

## 4. Your login expired

You see \`Claude.ai login expired — run /login to restore Remote Control\`. Type \`/login\`; it reconnects by itself once you are signed in. Claude Code warns 3 days ahead, but only when it starts, so a session that runs for days can miss the warning.

![The message Claude.ai login expired, run /login to restore Remote Control](/blog/claude-code-remote-control-disconnects/login-expired-remote-control.webp "Example of the message. Type /login to reconnect.")

## 5. Idle drops with the computer awake

Some people see sessions drop after about 20 minutes idle, even with the computer awake and online ([GitHub issue #32982](https://github.com/anthropics/claude-code/issues/32982)). There is no setting for it yet. Keep Claude Code updated (\`claude update\`) and reconnect with \`/remote-control\`.

## Making causes 1 and 3 go away

[Podway](/agent-computer) runs Claude Code on a cloud computer that never sleeps, so causes 1 and 3 go away. If Claude crashes, Podway restarts it and reconnects Remote Control, and it warns you before your login expires. So you can give Claude a long task from your phone: it sets up what the task needs on the pod, keeps working while you're offline, and you pick the session up again in the Claude app.

![Podway pod page warning that Claude's login expires in about 3 days, with a Reconnect Claude button](/blog/podway/login-expiring-reconnect.webp "Before your login expires, Podway shows this warning with a Reconnect button.")

*Causes 1 to 3 and the 10-minute give-up of server mode are from Anthropic's [Remote Control docs](https://code.claude.com/docs/en/remote-control); the login-expired message is from its [error reference](https://code.claude.com/docs/en/errors) and the 3-day warning from its [authentication](https://code.claude.com/docs/en/authentication) page. Checked 21 Nov 2026. Cause 5 comes from the GitHub issue, not the docs.*`,
  },
  {
    // Brief. Reader: a developer with Claude Code on a VPS or headless box and no browser there. Question: how do I log in with my Pro or Max plan?
    // Next step: run claude auth login and paste the code back. v2 text approved by the owner word for word, 2026-11-17.
    slug: "claude-code-login-headless-server",
    // nextStep from GTM's spec (2026-12-06), DRAFT awaiting owner approval; clicks: blog_cta_click.
    nextStep: {
      title: "Would you rather skip the server setup?",
      text: "On Podway, you sign in once with a Connect Claude button, with no terminal. Claude Code then works on its own server, and Podway warns you days before the login expires.",
      label: "Create my free pod",
      href: "/agent-computer",
      offer: true,
    },
    title: "Claude Code login: how to sign in (even on a server with no browser)",
    description:
      "Run claude auth login, open the link it prints on any device, sign in and paste the code back. Works on a laptop or a server with no browser. Plus what to do when the login expires.",
    date: "2026-10-25",
    updated: "2026-12-13",
    tags: ["claude-code", "authentication", "server", "troubleshooting"],
    body: `**Run \`claude auth login\` on the server, open the link it prints on your laptop or phone, sign in, and paste the code back into the server. That's it: no browser on the server, no port forwarding.**

This works with your Claude Pro, Max, Team or Enterprise plan. All commands below go in the terminal on your server (over SSH).

## Option 1: normal login (use this one)

\`\`\`
claude auth login
\`\`\`

Choose the claude.ai subscription option. Claude Code can't open a browser, so it prints a link and waits:

\`\`\`
If the browser didn't open, visit: https://claude.com/cai/oauth/authorize?...
Paste code here if prompted >
\`\`\`

![Terminal output of claude auth login with a claude.com sign-in link and a Paste code here prompt](/blog/claude-code-login-headless-server/claude-auth-login.webp "claude auth login on a server with no browser. Open the link on another device, then paste the code here. Link shortened.")

Open the link on any device, sign in and approve. The page shows a code. Paste it into the server. You should see \`Login successful\`.

To check later: \`claude auth status --text\`.

**If the link wraps across lines** in a narrow window, press \`c\` in the login screen to copy it cleanly. **If you see \`OAuth error: Invalid code\`**, the code expired or was cut off. Run the login again and paste quickly.

## Option 2: a token for scripts

For scripts, scheduled jobs and CI, a long-lived token is easier:

\`\`\`
claude setup-token
\`\`\`

It prints a token that lasts one year. Copy it now, because it is not saved. Then set it on the server as \`CLAUDE_CODE_OAUTH_TOKEN\` and keep it private, like a password.

**The catch: this token does not work with Remote Control** (using the session from the Claude app on your phone). If the variable is set, Remote Control fails, and the token even overrides a normal login. On a server where you want Remote Control, remove the variable and use Option 1.

## When the login expires

A normal login does not last forever. Claude Code warns you at startup when expiry is 3 days away. A session that runs for weeks never restarts, though, so you may miss the warning. Then requests fail with \`Login expired · Please run /login\`, and Remote Control disconnects.

To fix it, open your running session (for example in tmux), type \`/login\`, then \`/remote-control\` if asked.

## "Another Claude Code process is refreshing it"

Several Claude Code processes on one account share the same login file and take turns renewing it. If you see this message, wait a minute and retry. If it keeps happening, run fewer processes on that login, or give your scripts their own token from Option 2.

## If you'd rather not look after a server

![The Connect Claude step on Podway with a Sign in with Claude button](/blog/podway/connect-claude.webp "On Podway you sign in once with Connect Claude, no terminal needed.")

[Podway](/agent-computer) is an always-on cloud computer for Claude Code, so you skip all of this: you sign in once with the **Connect Claude** button, and Podway warns you before the login expires and gives you a one-click reconnect. After that you never touch the server's terminal: you tell Claude what the project is, and it installs what it needs on the pod.`,
    faqs: [
      { q: "Can I log in with an API key instead?", a: "Yes, but then Claude Code bills the API, not your Pro or Max plan, and Remote Control does not work." },
      { q: "Where is the login stored?", a: "On Linux, in `~/.claude/.credentials.json`, readable only by your user." },
    ],
  },
  {
    // Brief. Reader: a Claude Code user away from the computer while Claude waits on a permission prompt. Question: how do I approve it from my phone?
    // Next step: turn on Remote Control and push notifications, then pre-approve safe commands. v2 text approved by the owner word for word, 2026-11-17.
    slug: "approve-claude-code-permissions-from-phone",
    // nextStep from GTM's spec (2026-12-06), DRAFT awaiting owner approval; clicks: blog_cta_click.
    nextStep: {
      title: "Tired of answering prompts?",
      text: "On Podway, Claude Code runs on its own machine with permission prompts off, so it keeps working. Your laptop, files and browser stay out of reach. Its questions still wait for you.",
      label: "Create my free pod",
      href: "/agent-computer",
      offer: true,
    },
    title: "Approve Claude Code permission prompts from your phone",
    description:
      "Start Claude Code with Remote Control, open the session in the Claude app under Code, and tap to answer each prompt. Turn on push notifications so you see it.",
    date: "2026-10-25",
    updated: "2026-11-17",
    tags: ["claude-code", "remote-control", "permissions", "how-to"],
    body: `**Start Claude Code with Remote Control, open the session in the Claude app under Code, and tap to answer each permission prompt. Turn on push notifications so your phone tells you when Claude is waiting. To get fewer prompts, pre-approve the safe commands you use every day.**

## 1. Get the prompts onto your phone

In the terminal on your computer, start Claude Code with Remote Control:

\`\`\`
claude --remote-control
\`\`\`

(Or type \`/remote-control\` in a session that is already running.) Then open the Claude app, tap **Code** and pick the session. Permission prompts and Claude's questions appear there, and they wait until you answer.

Now make your phone tell you. In Claude Code, type \`/config\` and turn on **Push when actions required**. Allow notifications for the Claude app. If it says "No mobile registered", open the Claude app on your phone once.

![Claude Code's Config tab filtered to push, with Push when actions required set to true](/blog/approve-claude-code-permissions-from-phone/config-push-when-actions-required.webp "/config in Claude Code, filtered to push. Push when actions required is on.")

## 2. Ask less often: pick a mode

In the app, tap **+** in the message box, then **Permission**:

- **Manual:** asks before anything except reading files.
- **Accept edits:** also edits files without asking. A good default for longer tasks.
- **Plan:** Claude plans first; nothing changes until you approve the plan.
- **Auto:** runs almost everything, with a safety check on each action. Fewest prompts, least control.

## 3. Pre-approve the boring commands

Most taps are for the same few commands. List them in \`~/.claude/settings.json\` on your computer:

\`\`\`
{
  "permissions": {
    "allow": ["Bash(npm test *)", "Bash(git status)", "Bash(git diff *)"],
    "ask": ["Bash(git push *)"]
  }
}
\`\`\`

\`allow\` runs without asking. \`ask\` always comes to your phone, in every mode, which is useful for pushes or deploys. When you tap "Yes, and don't ask again", Claude Code adds the rule for you.

## When a prompt never shows up on the phone

This is a known bug ([GitHub issue #35637](https://github.com/anthropics/claude-code/issues/35637)). If the app shows Claude "working" for a long time with nothing to tap, the prompt is waiting on the computer. Answer it there, or switch the session to Accept edits or Auto from the app so fewer actions need a prompt.

## Where Claude doesn't need to ask

A [Podway](/agent-computer) pod is a cloud computer that only Claude uses, so Claude runs there without permission prompts: there is nothing to approve. You give it the task from the Claude app, and it installs packages, runs the tests and sets up the project on its own machine while you watch and steer. Nothing on your own computer is at risk.

*The four modes in the app are from Anthropic's [permission modes](https://code.claude.com/docs/en/permission-modes) page, how \`allow\` and \`ask\` rules work from its [permissions](https://code.claude.com/docs/en/permissions) page, and getting prompts onto the phone from its [Remote Control](https://code.claude.com/docs/en/remote-control) docs. Checked 21 Nov 2026.*`,
    faqs: [
      { q: "Can I choose \"bypass permissions\" from the app?", a: "No. The app offers Manual, Accept edits, Plan and Auto." },
      { q: "Is Auto mode safe for unattended work?", a: "It reduces prompts, but Anthropic says it does not guarantee safety. Work on a git branch, so you can undo a bad run." },
    ],
  },
  {
    // Brief. Reader: a Claude Code user who keeps sessions alive in tmux and is tired of its quirks. Question: what else keeps Claude Code running?
    // Next step: pick background sessions, a system service, or a computer that never sleeps. v2 text approved by the owner word for word, 2026-11-17.
    slug: "claude-code-tmux-alternative",
    // nextStep DRAFT 2026-12-06, awaiting GTM/owner review (content rulebook; clicks: blog_cta_click).
    nextStep: {
      title: "The last row of that table, without the setup",
      text: "On a Podway pod, Claude Code runs on a cloud computer that never sleeps and starts by itself; ask Claude to keep your dev server or worker running and it sets it to start on every boot.",
      label: "Create my pod",
      href: "/agent-computer",
      before: "tmux, set up properly",
    },
    title: "A tmux alternative for keeping Claude Code running",
    description:
      "tmux keeps Claude Code alive when your terminal closes but not when the computer sleeps, restarts or Claude crashes; background sessions and a system service are the alternatives.",
    date: "2026-10-25",
    updated: "2026-11-17",
    tags: ["claude-code", "tmux", "server", "how-to"],
    body: `**tmux keeps Claude Code alive when your terminal or SSH window closes, but it does not help when the computer sleeps, restarts or Claude crashes. If tmux's display glitches bother you, try Claude Code's own background sessions (\`claude --bg\`). On a server, a system service restarts Claude by itself. None of them keeps the machine awake.**

## Which one fits you

| You want… | Use |
|---|---|
| Claude to survive a closed SSH window | tmux or screen |
| No extra tool, and restarts after a crash | Background sessions (\`claude --bg\`) |
| Claude to start again after the server reboots | A system service (systemd) |
| Claude to keep going when your laptop is closed | A computer that never sleeps |

## tmux, set up properly

In the terminal on the machine where Claude Code runs:

\`\`\`
tmux new -A -s claude
claude --remote-control
\`\`\`

Leave it running with \`Ctrl-b d\`; run the same command to come back. If text overlaps or the screen flickers (a common complaint), type \`/tui fullscreen\` in Claude Code.

**screen** works the same way (\`screen -S claude\`, leave with \`Ctrl-a d\`, come back with \`screen -r claude\`) and is often already installed.

## Background sessions, built in

\`\`\`
claude --bg "fix the flaky settings test"
claude agents
\`\`\`

![Terminal output of claude --bg: backgrounded with a session ID, and the claude agents, attach, logs and stop commands](/blog/claude-code-tmux-alternative/claude-bg.webp "claude --bg starts a session with no terminal attached and prints the commands to manage it.")

These run without any terminal attached, and Claude Code restarts one that crashes. Two catches: a shutdown still stops them, and a session that sits finished or waiting for about an hour is stopped to save resources (pin it with \`Ctrl+T\` to keep it). This feature is still a preview.

## A system service on a Linux server

A systemd service starts Claude when the server boots and restarts it if it stops. It is the sturdy option for a server you run yourself, but it takes some setup: a service file, a tmux session inside it, and \`loginctl enable-linger\` so it starts before you log in. See [our VPS guide](/blog/claude-code-vps-tmux-vs-podway) for the full setup.

## The part none of these solve

All of these keep a program running. None of them keeps the computer on. On a laptop, sleep still stops everything. See [how long an unattended session lasts](/blog/how-long-claude-code-runs-unattended).

That last part is what [Podway](/agent-computer) does: a cloud computer for Claude Code that never sleeps, where Claude starts by itself, restarts after a crash, and opens from the Claude app. You don't need tmux or service files either: if your project needs its own server or worker kept alive, ask Claude and it sets it to start on every boot.

![The Podway pod page with Claude ready and an Open in Claude button](/blog/podway/cockpit-open-in-claude.webp "On Podway, Claude is already running. Open in Claude opens it in the Claude app.")

*\`claude --bg\`, the crash restart and the one-hour stop for an idle background session are from Anthropic's [agent view](https://code.claude.com/docs/en/agent-view) docs, and \`/tui fullscreen\` from its [terminal setup](https://code.claude.com/docs/en/terminal-config) page. Checked 17 Nov 2026.*`,
  },
  {
    // Brief. Reader: a developer who wants a real terminal to Claude Code from their phone. Question: how do I set up Tailscale, tmux and Termius for it?
    // Next step: follow the steps, then connect from the phone. v2 text approved by the owner word for word, 2026-11-17.
    slug: "claude-code-tailscale-tmux-termius-setup",
    title: "Tailscale + tmux + Termius: a Claude Code phone setup, step by step",
    description:
      "Run Claude Code on a Linux machine that stays on, reach it privately from your phone with Tailscale and Termius, keep it alive in tmux, and turn on Remote Control too.",
    date: "2026-10-25",
    updated: "2026-11-17",
    tags: ["claude-code", "tailscale", "tmux", "phone", "how-to"],
    body: `**Run Claude Code on a Linux machine that stays on, connect your phone to it privately with Tailscale, open a terminal with the Termius app, and keep Claude alive in tmux. Turn on Remote Control too, so you can also use the Claude app. Setup takes about an hour.**

This is the "doom coding" setup that reached the top of [Hacker News](https://news.ycombinator.com/item?id=46517458). You need a spare laptop, a mini PC or a rented server (VPS).

## 1. Install Claude Code and sign in

On the Linux machine:

\`\`\`
curl -fsSL https://claude.ai/install.sh | bash
claude auth login
\`\`\`

Open the printed link on your phone, sign in, and paste the code back. Details: [logging in with no browser](/blog/claude-code-login-headless-server). If it's a laptop that will stay closed, set \`HandleLidSwitch=ignore\` in \`/etc/systemd/logind.conf\` so it does not sleep.

## 2. Connect it to your phone with Tailscale

On the machine:

\`\`\`
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up
\`\`\`

Install the Tailscale app on your phone and sign in to the same account. Your phone can now reach the machine privately, from anywhere.

Two settings matter:

- **Turn off key expiry** for this machine in the Tailscale admin page. Otherwise the connection stops after 180 days.
- **Close SSH to the internet**, so only Tailscale can reach it:
  \`\`\`
  sudo ufw allow in on tailscale0 to any port 22 proto tcp
  sudo ufw deny 22/tcp
  sudo ufw enable
  \`\`\`

## 3. Termius: one tap to your Claude session

In Termius on your phone, add the machine by its Tailscale name, with an SSH key. In the host's settings, add a startup snippet:

\`\`\`
tmux new -A -s claude
\`\`\`

Every time you connect, you land in the same session, even after the phone drops the connection.

## 4. Start Claude inside tmux, with Remote Control

\`\`\`
cd ~/your-project
claude --remote-control
\`\`\`

![A tmux session named claude running Claude Code, with /remote-control is active and a session link](/blog/claude-code-tailscale-tmux-termius-setup/tmux-claude-remote-control.webp "Claude Code in the tmux session named claude, with Remote Control on. The same session opens in Termius and in the Claude app. The session ID is hidden.")

Now you can use the session two ways: from Termius as a terminal, or from the Claude app as a chat. The Claude app also lets you send photos and files, which Termius can't.

## What you look after

The machine must stay on, updated and signed in to Claude. If it reboots, start tmux and Claude again (or add an \`@reboot\` line in \`crontab -e\`, as in [our VPS guide](/blog/claude-code-vps-tmux-vs-podway)).

## The no-setup route

[Podway](/agent-computer) skips all four steps: Claude Code runs on a cloud computer that stays on, and you open it from the Claude app, or from a browser terminal if you prefer typing. Instead of setting up the machine yourself, you tell Claude what you're building, and it installs the tools and sets up the project there. You need no Tailscale and no SSH keys, and during early access, one Small pod is free.

![The Podway pod page with Claude ready and an Open in Claude button](/blog/podway/cockpit-open-in-claude.webp "On Podway, you open the session from the pod page or the Claude app.")

*Step 1's installer follows the [Claude Code setup docs](https://code.claude.com/docs/en/setup) and its sign-in the [authentication docs](https://code.claude.com/docs/en/authentication); step 2's install and \`tailscale up\` follow [Tailscale's Linux install guide](https://tailscale.com/kb/1031/install-linux). Checked 21 Nov 2026.*`,
    faqs: [
      { q: "Is Tailscale free?", a: "Yes, for personal use." },
    ],
  },
  {
    // Brief. Reader: a Claude Code user leaving a session running on a laptop. Question: how long will it keep going without me?
    // Next step: keep the laptop awake, or move to a computer that stays on. v2 text approved by the owner word for word, 2026-11-17.
    slug: "how-long-claude-code-runs-unattended",
    // nextStep from GTM's spec (2026-12-06), DRAFT awaiting owner approval; clicks: blog_cta_click.
    nextStep: {
      title: "Need it to run all night?",
      text: "On a computer that never sleeps, Claude Code keeps working through your task after you close the lid. You check on it from the Claude app.",
      label: "Create my free pod",
      href: "/agent-computer",
      offer: true,
    },
    title: "How long does Claude Code keep running when you walk away?",
    description:
      "Until your laptop sleeps or you close the lid. Kept awake, a session can run for days, until a login expires, the network drops or the computer restarts.",
    date: "2026-10-26",
    updated: "2026-11-17",
    tags: ["claude-code", "remote-control", "laptop", "sleep"],
    body: `**Until your laptop goes to sleep. Sleep freezes Claude Code, and with normal power settings that can happen minutes after you walk away. Keep the laptop awake and the session can run for days, until a login expires, the network drops or the machine restarts.**

When the laptop wakes up and goes back online, Claude Code reconnects and carries on. The work simply did not happen while it slept.

## What stops a session, from soonest to latest

| What happens | When |
|---|---|
| The laptop sleeps or you close the lid | Whenever your power settings say |
| The network changes (for example a VPN) | Remote Control gives up after about 3 minutes of errors |
| The network is down | \`claude remote-control\` stops after about 10 minutes; a normal session keeps retrying |
| A background session (\`claude --bg\`) sits idle | Stopped after about an hour, unless you pin it |
| Your Claude login expires | Claude Code warns 3 days ahead, but only when it starts |
| A repeating task made with \`/loop\` | Expires after 7 days |
| An OS update or power cut restarts the computer | Any time |

## What this means in practice

- **Lunch break, lid open, plugged in, sleep turned off:** the session most likely survives.
- **Lid closed, on battery:** it freezes almost at once and continues when you open the lid.
- **Overnight:** only if the laptop stays awake. Plug it in and turn off sleep. On a Mac, see [how to keep Claude Code running when your Mac sleeps](/blog/claude-code-mac-sleep).
- **A weekend away:** expect to come back to a session that needs \`/login\` or a fresh start.

## Check your own laptop

Run this in a second terminal window on your laptop, next to Claude Code. It writes the time once a minute:

\`\`\`
while true; do date -u +%FT%TZ >> ~/claude-heartbeat.log; sleep 60; done
\`\`\`

Next morning, any gap of more than a minute in \`~/claude-heartbeat.log\` is time the laptop slept.

![A terminal showing five timestamps in claude-heartbeat.log, one minute apart](/blog/how-long-claude-code-runs-unattended/heartbeat-log.webp "The heartbeat log: one line a minute. A gap of more than a minute is time the laptop slept.")

## If you need it to run all night

A computer that never sleeps removes the biggest problem. A [Podway](/agent-computer) pod is one in the cloud: you give Claude a long job in plain words and it sets up the project and keeps working there while your laptop is shut. If Claude crashes, Podway restarts it, and it tells you before your login expires. It can't lift the 7-day limit on \`/loop\` tasks, which is Claude Code's own rule, but for a job that must keep repeating, Claude can register a lasting schedule on the pod instead.

![Podway pod page warning that Claude's login expires in about 3 days, with a Reconnect Claude button](/blog/podway/login-expiring-reconnect.webp "Podway tells you before your Claude login expires, with a one-click reconnect.")

*The network time-outs are from Anthropic's [Remote Control docs](https://code.claude.com/docs/en/remote-control), the 3-day login warning from its [authentication](https://code.claude.com/docs/en/authentication) page, the one-hour stop from [agent view](https://code.claude.com/docs/en/agent-view) and the 7-day \`/loop\` limit from [scheduled tasks](https://code.claude.com/docs/en/scheduled-tasks). They are Anthropic's figures, not our own measurements. Checked 21 Nov 2026.*`,
  },
  {
    // Brief. Reader: someone whose Claude scheduled task did not run overnight. Question: why was it skipped, and how do I fix it?
    // Next step: keep the computer awake, move the task to the cloud, or use an always-on computer. v2 text approved by the owner word for word, 2026-11-17.
    slug: "claude-code-scheduled-tasks-overnight",
    // nextStep from GTM's spec (2026-12-06), DRAFT awaiting owner approval; clicks: blog_cta_click.
    nextStep: {
      title: "Want scheduled tasks that run with your laptop closed?",
      text: "On Podway, Claude Code has a computer that never sleeps, so it runs your nightly jobs on time and the results wait for you in the morning.",
      label: "Create my free pod",
      href: "/agent-computer",
      offer: true,
    },
    title: "Claude scheduled tasks not running overnight? Here's why",
    description:
      "Most Claude scheduled tasks run on your own computer, so they are skipped when it sleeps or the app is closed; keep it awake, move the task to Anthropic's cloud, or use a computer that never sleeps.",
    date: "2026-10-26",
    updated: "2026-11-17",
    tags: ["claude-code", "scheduled-tasks", "automation", "how-to"],
    body: `**Most scheduled tasks in Claude run on your own computer. If the computer was asleep or the Claude app was closed at the scheduled time, the task was skipped. Nothing is broken: there was no computer to run on. Fix it by keeping the computer awake, moving the task to Anthropic's cloud, or running it on a computer that never sleeps.**

## Where does your task run?

| You set it up with… | It runs on | Laptop can sleep? |
|---|---|---|
| Cowork | Anthropic's cloud | Yes |
| Cowork tasks that use a folder on your computer | Your computer | No |
| Claude Desktop, Code tab, **Scheduled** | Your computer, app open | No |
| \`/loop\` inside Claude Code | Your computer, session open | No, and it expires after 7 days |
| \`/schedule\` in Claude Code (cloud tasks) | Anthropic's cloud | Yes |

If your task says **Skipped** in its run history, it ran on your computer and the computer was not available.

## Fix 1: keep the computer awake

The cheapest fix, if the task needs files on that computer. In Claude Desktop, turn on **Settings > This computer > System > Keep computer awake**, and leave the app open. Closing a laptop lid still puts it to sleep. On a Mac, see [how to keep your Mac awake for Claude](/blog/claude-code-mac-sleep).

Desktop runs **one catch-up run** when the computer wakes, so a 2am task may run at 9am. Add a line to the task, such as "If it is after 8am, only write a short note about what was missed."

## Fix 2: move it to Anthropic's cloud

If the task needs no files from your computer (an email summary, a report from connected apps, work on a GitHub repo), run it in the cloud:

- **In Cowork:** create the task again using connectors or files saved to Claude.
- **In Claude Code:** type \`/schedule every weeknight at 2am, update dependencies and open a pull request if tests pass\`.

The limits: a cloud task cannot read files on your computer, starts fresh each time without last week's files, and can run at most once an hour.

## Fix 3: a computer that never sleeps

If the task needs its own files, a database, or results from the last run, give it a computer that stays on. There, any scheduler works, including a plain \`cron\` job that runs \`claude -p "your task"\`. Use \`--permission-mode dontAsk\` so a 3am job never waits for a tap nobody gives.

![crontab -l showing a job at 2:30 every night that runs claude -p with --permission-mode dontAsk](/blog/claude-code-scheduled-tasks-overnight/crontab-nightly-claude.webp "A nightly cron job on a computer that stays on. With --permission-mode dontAsk it never waits for a tap.")

A [Podway](/agent-computer) pod is that computer, in the cloud. Tell Claude in plain words, "every weekday at 7:30, pull the numbers and write the brief", and it sets up the schedule on its own machine and keeps its files between runs. No terminal needed. During early access, one Small pod is free.

*Where each kind of task runs and the once-an-hour limit for cloud tasks are from Anthropic's [scheduled tasks](https://code.claude.com/docs/en/scheduled-tasks) and [Cowork scheduling](https://support.claude.com/en/articles/13854387-schedule-recurring-tasks-in-claude-cowork) pages; the Skipped label, the Keep computer awake setting and the single catch-up run are from its [Desktop scheduled tasks](https://code.claude.com/docs/en/desktop-scheduled-tasks) page. Checked 21 Nov 2026.*`,
  },
  {
    // Brief. Reader: someone on a Claude Team or Enterprise plan whose /remote-control is refused. Question: how do I turn Remote Control on for my org?
    // Next step: ask the Owner to flip the toggle, then retry /remote-control. v2 text approved by the owner word for word, 2026-11-17.
    slug: "claude-code-remote-control-team-plan",
    // nextStep owner-approved 2026-12-14; end only (clicks: blog_cta_click).
    nextStep: {
      title: "Waiting for your Owner?",
      text: "The sign-in step on Podway has a short guide for Team and Enterprise plans: the switch your Owner turns on, and a link to send them. When it is on, Claude Code keeps running on a computer that never sleeps.",
      label: "Create my free pod",
      href: "/agent-computer",
      offer: true,
      noTop: true,
    },
    title: "Turn on Claude Code Remote Control for a Team or Enterprise plan",
    description:
      "Remote Control is off on Team and Enterprise until an organization Owner turns on the toggle at claude.ai/admin-settings/claude-code. Here is the message to send your Owner.",
    date: "2026-10-26",
    updated: "2026-11-17",
    tags: ["claude-code", "remote-control", "team-plan", "enterprise", "how-to"],
    body: `**On Team and Enterprise plans, Remote Control is off until an Owner of your Claude organization turns it on at [claude.ai/admin-settings/claude-code](https://claude.ai/admin-settings/claude-code). Nothing you change on your own computer fixes it.**

Here to add a trusted device? See [How to add a trusted device in Claude](/blog/claude-trusted-devices).

On Pro and Max it works as soon as you sign in. On a company plan, the organization decides.

## If you are not the Owner

Send this to your Owner as it is:

\`\`\`
Hi, could you turn on Remote Control for Claude Code in our Claude org?
It's the "Remote Control" toggle at claude.ai/admin-settings/claude-code.
It lets me check on a Claude Code session from my phone. Thanks!
\`\`\`

When it is on, run \`/remote-control\` again in the terminal on your computer. If it still says no, run \`claude update\`, restart Claude Code and try once more.

## Still not working? Check these, in this order

The commands below go in the terminal on your computer, where Claude Code runs.

**1. You are signed in to the wrong organization.** Run \`/status\` in Claude Code and look at the organization. If you moved to a personal plan but are still signed in with your old work account, run \`claude auth logout\`, then \`claude auth login\`.

![Claude Code's Status tab with the login method, Organization: Example Org and Email: admin@example.com](/blog/claude-code-remote-control-team-plan/claude-status.webp "/status in Claude Code. Check the Organization line. Personal details are replaced with examples.")

**2. Your role is missing a permission (Enterprise).** It works for colleagues but not for you? Your roles need both the *cloud sessions* and the *Claude Code remote control* permission. An Owner adds them at [claude.ai/admin-settings/roles](https://claude.ai/admin-settings/roles).

**3. Your company's IT turned it off on your computer.** If the error mentions \`disableRemoteControl\`, it is a device setting. Only your IT team can change it.

**4. Your organization uses HIPAA or Zero Data Retention.** Then Remote Control cannot be turned on at all. Signs: the error does not tell you to contact your admin, or the Owner sees a Zero Data Retention banner in the admin settings.

**5. Trusted Devices is on.** If the error says your device is "not enrolled" or the "session expired", run \`/login\` in Claude Code, or confirm with Face ID, Touch ID, Windows Hello or a passkey when the app asks.

## Error messages and who fixes them

| You see | Who fixes it |
|---|---|
| "Remote Control is disabled by your organization's policy" | An Owner (toggle or role) |
| The same, mentioning \`disableRemoteControl\` | Your IT team |
| "...requires Trusted Devices... not enrolled" | You, with \`/login\` |
| "Remote Control environments are not available for your account" | See [our guide to that error](/blog/remote-control-environments-not-available) |

## If the computer is the problem, not the toggle

Remote Control connects your phone to Claude Code running on a computer. If that computer sleeps, the session stops. A [Podway](/agent-computer) pod stays on, and you skip every command above: you sign in with the **Connect Claude** button, Claude Code updates are automatic, and you tell Claude what to build, and it installs what it needs and sets up the project there. On a Team or Enterprise plan, your Owner still has to turn on the toggle.

![Podway's Team or Enterprise account? window: an Owner opens Claude Code admin settings and switches on Remote Control](/blog/podway/team-enterprise-help.webp "On Podway, the sign-in step explains the Owner's toggle and gives you a link to send them.")

*The Owner's toggle, the two Enterprise role permissions and the HIPAA and Zero Data Retention exception come from [Anthropic's Remote Control docs](https://code.claude.com/docs/en/remote-control), checked on 17 Nov 2026.*`,
    faqs: [
      { q: "Can an admin turn it on, or only an Owner?", a: "Anthropic's docs say an Owner." },
      { q: "Does it work with an API key?", a: "No. Remote Control needs you to sign in with your claude.ai account. A token from `claude setup-token` does not work either." },
    ],
  },
];

export function getAllPosts(): BlogPost[] {
  return [...POSTS].sort((a, b) => b.date.localeCompare(a.date));
}

export function getPost(slug: string): BlogPost | null {
  return POSTS.find((p) => p.slug === slug) ?? null;
}
