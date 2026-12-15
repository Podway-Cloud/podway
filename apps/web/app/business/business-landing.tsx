import Link from "next/link";
import { FREE_OFFER, FREE_OFFER_SHORT, FREE_SIZE_LABEL } from "@/lib/free-offer";
import LandingAccountLink from "@/components/landing-account-link";
import BusinessHero, { OwnerAsks } from "./business-hero";
import { startHref } from "@/lib/landing-owner-asks";
import AccountCta from "@/components/account-cta";
import { accountCtaState } from "@/lib/account-cta";
import type { getCurrentUser } from "@/lib/session";
import { PRICING_TIERS } from "@/lib/pricing-catalog";
import styles from "./business-landing.module.css";
import { CLAUDE_PLAN_FAQ } from "@/lib/claude-plan-faq";

// The small-business landing (/business). Not "cheap hosting": the product here is the 24/7 agent
// on its own cloud computer, doing the jobs a small team has nobody for. Light theme on purpose
// (owner, 2026-10-26). Every claim is one the site already makes: a real always-on computer, prepared
// schedules, durable memory, a live URL, your own Claude plan, and "asks before changing the outside
// world". The night log is an EXAMPLE shift, labelled as such; nothing in it is a promise of sending.

const CLAUDE_PRO_USD = 20;
const PRICING = PRICING_TIERS.filter((t) => t.id === "mini" || t.id === "s" || t.id === "m");
const PRICING_COPY: Record<string, string> = {
  mini: "One light job: a morning brief, a watcher, a small tool it built for you.",
  s: "A working assistant: follow-ups, reports, research, plus an app like a CRM or a shared database.",
  m: "A busy one: several jobs, more data, more people asking it for things.",
};

/** What owners say about today's AI assistants: verbatim public posts and reviews (Oct 2026), each
 * followed by the one thing Podway changes. Sources are linked; names are left out on purpose. */
/** "It works at 3 a.m." — verbatim public posts about AI that stops when the laptop sleeps (GTM research,
 * Oct 2026). Sources are linked; only quotes seen on the page. */
const SLEEP = [
  {
    quote: "It worked great, until the Mac restarted. Then all seven tabs were gone.",
    source: "a founder's blog, on running seven Claude agents on a Mac mini",
    href: "https://dirkpaessler.blog/2026/10/25/terminal-window-wrangling-how-i-keep-seven-claude-code-agents-alive-on-a-mac-mini/",
  },
];

/** "No credits": how credit- or task-priced AI tools charge, from each one's own pricing page, fetched
 * 2026-11-23 (podway fetch get; Manus rendered in a browser, its page is client-side). Owner, 2026-11-23:
 * keep outside data, drop the named complaint quotes; say only what the pricing pages say. Page text:
 * - Lindy: "Team $49.99/mo 5,000 credits / mo", "Top up anytime at $10 per 1,000 credits", "Monthly credits
 *   refresh at the start of each billing cycle and don't roll over", "Every active user ... is billed".
 * - Zapier: "Professional Starting from $29.99/month" on "Pay monthly" ($19.99 on "Pay yearly", the default view), task tiers "100 tasks /mo" to "2M tasks /mo", "if you reach
 *   your limit, you'll be switched to pay-as-you-go unless you turn it off", "Pay-per-task billing is charged
 *   at a higher per-task rate than your base subscription tasks."
 * - Manus: "Pro ... $100/month ... 20,000 credits / month", "Max ... $200/month ... 40,000 credits / month",
 *   "Pay as you go when credits run out" (a Black Friday first-month discount ran on the day; list prices used).
 * - Replit: "Core $20 / month ... $20 towards more powerful models", "Pro $100 / month ... $100 credits". */
const CHECKED = "November 2026";
const CREDITS = [
  {
    name: "Lindy",
    text: "From $49.99 a month per user for 5,000 credits. More credits cost $10 per 1,000. Monthly credits do not roll over.",
    href: "https://www.lindy.ai/pricing",
  },
  {
    name: "Zapier",
    text: "From $29.99 a month ($19.99 billed yearly), priced by tasks per month. Past the limit it switches to pay-per-task, at a higher rate, unless you turn that off.",
    href: "https://zapier.com/pricing",
  },
  {
    name: "Manus",
    text: "Pro is $100 a month for 20,000 credits. Max is $200 a month for 40,000 credits, then pay as you go.",
    href: "https://manus.im/pricing",
  },
  {
    name: "Replit",
    text: "Core is $20 a month with $20 toward the stronger models. Pro is $100 a month with $100 in credits.",
    href: "https://replit.com/pricing",
  },
];




export const BUSINESS_FAQS = [
  {
    q: "Why not Claude's own scheduled tasks or routines?",
    a: "They are great for a single prompt. When a job needs files, tools or memory that last from one day to the next, Claude needs a computer of its own, and that is what Podway gives it.",
  },
  CLAUDE_PLAN_FAQ,
  {
    q: "Will it burn through my Claude plan?",
    a: "It uses your plan the way any Claude Code session does, and scheduled jobs count. Podway adds no markup and no token resale. You see every run, so nothing burns quietly.",
  },
  {
    q: "Can it actually reach my tools?",
    a: "It has a real computer. It installs and runs tools, calls APIs you give it keys for, and runs the open-source apps below. Passwords go in its settings, not in chat. It cannot use an account you have not given it.",
  },
  {
    q: "What happens when it gets stuck at 2am?",
    a: "It stops and writes you what it tried and what it needs. It does not loop quietly. The run is logged, so you can read what happened before you answer.",
  },
  {
    q: "Is my data safe? Who can see it?",
    a: "Your computer is yours alone: other customers cannot reach it. Its disk is backed up every night to separate storage, and you can delete it, with everything on it, at any time.",
  },
  {
    q: "Do I need to be technical?",
    a: "No. You describe the job in plain words, the way you would brief a new hire. Setting up takes about two minutes.",
  },
  {
    q: "Can I stop or cancel?",
    a: "Yes, at any time. There is no contract. Ask it to export your data first, and take it with you.",
  },
  {
    q: "What does it cost, all in?",
    a: `The computer, from $${Math.min(...PRICING.map((t) => t.monthlyUsd))} a month (during early access, one ${FREE_SIZE_LABEL} pod is free). Plus your Claude Pro or Max plan, from $${CLAUDE_PRO_USD} a month, paid to Anthropic. Podway adds no markup and no per-task fees.`,
  },
];


export default async function BusinessLanding({ user }: { user: Awaited<ReturnType<typeof getCurrentUser>> }) {
  const cta = await accountCtaState(user);
  const freeLine = FREE_OFFER;
  const fromUsd = Math.min(...PRICING.map((t) => t.monthlyUsd));

  return (
    <div className={styles.landing}>
      <p className={styles.offerBanner}>{freeLine}</p>
      <header className={styles.wrap}>
        <div className={styles.top}>
          <Link className={styles.brand} href="/" aria-label="Podway home">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img className={styles.brandMark} src="/podway-mark.svg" alt="" />
            <span className={styles.wordmark}><span>pod</span>way</span>
          </Link>
          <nav className={styles.nav} aria-label="Main navigation">
            <a href="#pricing">Pricing</a>
            <Link href="/docs">Docs</Link>
            {user ? <LandingAccountLink user={user} /> : <Link href="/signin">Sign in</Link>}
          </nav>
        </div>
      </header>

      <main>
        <BusinessHero cta={cta} />
        <OwnerAsks />

        <section id="sleep" className={`${styles.band} ${styles.lined}`}>
          <div className={styles.wrap}>
            <h2 className={styles.secH}>It works at 3 a.m. Your laptop doesn&rsquo;t.</h2>
            <p className={styles.secP}>
              Your AI employee runs on its own computer in the cloud. We call it a pod. Close the laptop, get on a plane, let it install updates:
              the work goes on, and the results wait for you in the Claude app.
            </p>
            <div className={styles.quotes}>
              {SLEEP.map((q) => (
                <blockquote key={q.href} className={styles.quote}>
                  <p>&ldquo;{q.quote}&rdquo;</p>
                  <cite><a href={q.href} target="_blank" rel="noopener noreferrer">{q.source}</a></cite>
                </blockquote>
              ))}
            </div>
          </div>
        </section>

        <section id="approve" className={`${styles.band} ${styles.tint}`}>
          <div className={`${styles.wrap} ${styles.approveGrid}`}>
            <div>
              <h2 className={styles.secH}>It tells you before it sends.</h2>
              <p className={styles.secP}>
                It writes the reminder, the reply or the post. Then it asks you in the Claude app on your phone. Nothing
                goes out until you say yes.
              </p>
            </div>
            <div className={styles.phone} role="img" aria-label="The Claude app on a phone: your AI employee asks before it sends three payment reminders, and you answer yes">
              <div className={styles.phoneTop}>Claude · your AI employee</div>
              <div className={styles.msgAgent}>
                Good morning. 3 invoices are more than 14 days late. I wrote a friendly reminder for each. Here is the first one:
                <span className={styles.msgDraft}>&ldquo;Hi Dana, a quick reminder that invoice 1042 for $480 is now 16 days overdue. You can pay it here. Thank you!&rdquo;</span>
                Send all 3?
              </div>
              <div className={styles.msgYou}>Yes, send them.</div>
              <div className={styles.msgAgent}>Sent. I will check again tomorrow at 7.</div>
            </div>
          </div>
        </section>

        <section id="pricing" className={styles.band}>
          <div className={styles.wrap}>
            <h2 className={styles.secH}>Flat ${fromUsd} a month. No credits.</h2>
            <p className={styles.secP}>
              Many AI tools charge by credits or tasks, so the bill moves with how much the AI works. Podway charges for
              the computer, at one flat price.
            </p>
            <div className={styles.creditGrid}>
              <div className={styles.creditThem}>
                <p className={styles.creditLabel}>How credit-based tools charge</p>
                <dl className={styles.priceRows}>
                  {CREDITS.map((r) => (
                    <div key={r.name} className={styles.priceRow}>
                      <dt>{r.name}</dt>
                      <dd>
                        {r.text}{" "}
                        <a href={r.href} target="_blank" rel="noopener noreferrer">Pricing page, {CHECKED}</a>
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>
              <div className={styles.priceBand}>
                <div>
                  <p className={styles.creditLabel}>Podway</p>
                  <p className={styles.priceBig}><strong>${fromUsd}</strong><span>/month for its computer</span></p>
                  <p className={styles.priceSub}>
                    Plus your Claude Pro or Max plan, from ${CLAUDE_PRO_USD}/month, paid to Anthropic. No credits, no meter,
                    no seats. Claude&rsquo;s own usage limits still apply.
                  </p>
                  <p className={styles.fine}>Bigger computers ${PRICING[1].monthlyUsd} and ${PRICING[2].monthlyUsd}.</p>
                </div>
                <div className={styles.priceCta}>
                  <AccountCta initial={cta} className={styles.btnPrimary} signedOut={{ label: "Start free", href: startHref("business-price") }} item="business-price" />
                  <span>{FREE_OFFER_SHORT}.</span>
                </div>
              </div>
            </div>
          </div>
        </section>


        <section id="faq" className={styles.band}>
          <div className={styles.wrap}>
            <h2 className={styles.secH}>Questions owners ask.</h2>
            <div className={styles.faq}>
              {BUSINESS_FAQS.map((f) => (
                <details key={f.q} className={styles.faqItem}>
                  <summary>{f.q}</summary>
                  <p>{f.a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        <section className={`${styles.final} ${styles.lined}`}>
          <div className={styles.wrap}>
            <h2>Give it one job tonight.</h2>
            <p className={styles.sub}>See what is done by morning.</p>
            <div className={styles.cta}>
              <AccountCta initial={cta} className={styles.btnPrimary} signedOut={{ label: "Start free", href: startHref("business-final") }} item="business-final" />
            </div>
            <p className={styles.fine}>{FREE_OFFER}</p>
          </div>
        </section>
      </main>

      <footer className={`${styles.wrap} ${styles.footer}`}>
        <span>© 2026 Podway · A 24/7 AI employee on its own cloud computer, steered from Claude.</span>
        <nav aria-label="Footer navigation">
          <a href="#pricing">Pricing</a>
          <a href="#faq">FAQ</a>
          <Link href="/blog">Blog</Link>
          <Link href="/privacy">Privacy</Link>
          <Link href="/terms">Terms</Link>
        </nav>
      </footer>
    </div>
  );
}
