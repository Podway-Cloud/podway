import Image from "next/image";
import Link from "next/link";
import {
  ArrowUpRight,
  Boxes,
  Check,
  Eye,
  FlaskConical,
  MonitorSmartphone,
  Server,
  KeyRound,
  MessagesSquare,
  ShieldCheck,
  Wifi,
  Zap,
  Wrench,
} from "lucide-react";
import { TrackedLink } from "./landing-examples";
import { getCurrentUser } from "@/lib/session";
import styles from "./landing-agent.module.css";
import GithubMark from "@/components/github-mark";
import LandingAccountLink from "@/components/landing-account-link";
import AccountCta from "@/components/account-cta";
import { accountCtaState } from "@/lib/account-cta";
import { FREE_OFFER } from "@/lib/free-offer";
import LandingFooter from "@/components/landing-footer";
import LandingPodNetwork from "./landing-pod-network";
import HeroVideo from "./hero-video";
import LandingThemeToggle from "./landing-theme-toggle";
import { LANDING_THEME_SCRIPT } from "./landing-theme";
import { LandingSection } from "./landing-section";
import {
  PRICING_TIERS,
  INCLUDED_FEATURES,
  SUSPENDED_USD,
} from "@/lib/pricing-catalog";
import { CLAUDE_PLAN_FAQ } from "@/lib/claude-plan-faq";

// Owner-approved copy (via the podway GTM pod, confirmed in chat 2026-10-14). Cloud-session facts:
// code.claude.com/docs/en/claude-code-on-the-web ("Environment expired": the VM is reclaimed when idle;
// conversation restored, running background work not).
// Ordered by demand (GTM search + issue research, 2026-10-15): plan/pricing, Remote Control, phone, cloud.
// A blank line in an answer starts a new paragraph; the optional 3rd item is an anchor id.
/** An optional comparison table under an FAQ answer: header row, then rows (first cell = row label). */
type FaqTable = {
  head: readonly string[];
  rows: readonly (readonly string[])[];
  /** Where the facts about the other product come from, and when we checked (shown under the table). */
  source?: { label: string; href: string; asOf: string };
};
/** The answer as plain text for the FAQPage structured data (table rows flattened, then the answer). */
const faqText = (a: string, t?: FaqTable) =>
  t ? `${t.rows.map(([label, ...cells]) => `${label}: ${cells.map((c, i) => `${t.head[i + 1]}: ${c}`).join("; ")}`).join(". ")}. ${a}${t.source ? ` Source: ${t.source.label} (${t.source.href}), as of ${t.source.asOf}.` : ""}` : a;

const FAQ: readonly (readonly [string, string, string?, FaqTable?])[] = [
  [CLAUDE_PLAN_FAQ.q, CLAUDE_PLAN_FAQ.a],
  // Owner-approved (GTM copy v2, 2026-12-17). The login line follows Anthropic's legal page
  // (code.claude.com/docs/en/legal-and-compliance). Deliberately no "you won't be banned" promise.
  ["Is it OK to run Claude Code on a cloud computer?", "Yes. You sign in with your own Claude account through Anthropic\u2019s own sign-in. Podway never sees, stores or shares your login, and never resells Claude usage. Normal Anthropic usage limits and the Usage Policy apply.", "cloud-ok"],
  ["What if Remote Control drops?", "Podway reconnects it for you. After a crash, it restarts Claude. Before your Claude login expires, Podway warns you 7, 3, 2 and 1 day ahead, with a link to reconnect. A silent drop is caught within about 3 minutes. Restarts and updates reconnect too."],
  ["Can I use it from my phone?", "Yes. The session runs on the pod, so you open it in the Claude app on your phone. No computer needed."],
  ["Can I run several sessions at once?", "Each pod runs one always-on session. For more jobs at once, use more pods."],
  [
    "How is this different from Claude Duet?",
    "Duet is Anthropic\u2019s assistant for apps like Gmail and Slack. Podway is a dev machine that runs your own Claude Code.",
    "vs-duet",
    {
      // Duet facts: Anthropic's announcement (claude.com/blog/claude-duet, 21 Oct 2026, read 23 Nov 2026):
      // "a new app where Claude works as a proactive agent", for "professionals and small business owners",
      // using connectors ("Find the Gmail and Slack messages…"); iOS, Android and claude.ai; "A research preview
      // is available by waitlist today, starting with US Pro, Max, and Ultra subscribers". The old "repo, shell,
      // installs: Not stated" and "Host your apps: Not offered" rows were dropped: the post does not say (it
      // lists "prototyping, and building web apps" among tasks), so we cannot source them.
      head: ["", "Claude Duet", "Podway"],
      rows: [
        ["Made for", "Work across your connected apps", "Coding and running apps"],
        ["Runs", "Anthropic\u2019s Duet app", "Your own Claude Code"],
        ["Available", "Waitlist, US first", "Now, worldwide"],
      ],
      source: { label: "Anthropic\u2019s Claude Duet announcement", href: "https://claude.com/blog/claude-duet", asOf: "23 November 2026" },
    },
  ],
];

export default async function AgentComputerLanding({
  user: suppliedUser,
  hero,
}: {
  user?: Awaited<ReturnType<typeof getCurrentUser>>;
  /** Hero A/B arm B (owner, 2026-12-17; picked by landingHeroItem). Omitted = today's hero (A). */
  hero?: "close-laptop";
}) {
  const user = suppliedUser === undefined ? await getCurrentUser() : suppliedUser;
  // Signed out → the public catalog (workspaces first) and its signed-out wizard; sign-in comes at Create
  // (landing-funnel-fixes, owner 2026-10-14).
  const primaryHref = "/start?ref=agent-computer";
  const primaryLabel = "Create my free pod";
  const cta = await accountCtaState(user);

  return (
    // suppressHydrationWarning: the inline script may set data-theme="dark" before React hydrates.
    <main className={styles.landing} data-landing-root suppressHydrationWarning>
      <script dangerouslySetInnerHTML={{ __html: LANDING_THEME_SCRIPT }} />
      <p className={styles.offerBanner}>{FREE_OFFER}</p>
      <header className={`${styles.shell} ${styles.header} ${user ? styles.headerSignedIn : ""}`}>
        <Link className={styles.brand} href={user ? "/dashboard" : "/"} aria-label="Podway home">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className={styles.brandMark} src="/podway-mark.svg" alt="" />
          <span className={styles.wordmark}><span>pod</span>way</span>
        </Link>
        <nav className={styles.nav} aria-label="Primary navigation">
          <a className={styles.navExtra} href="#compare">Why Podway</a>
          <a className={styles.navExtra} href="#fleet">How it works</a>
          <a className={styles.navExtra} href="#trust">Safety</a>
          <a href="#pricing">Pricing</a>
          <Link href="/docs">Docs</Link>
          <LandingThemeToggle />
          {user ? <LandingAccountLink user={user} /> : <Link href="/signin">Sign in</Link>}
        </nav>
      </header>

      <section className={`${styles.shell} ${styles.hero}`}>
        <div className={styles.heroCopy}>
          {hero === "close-laptop" ? (
            <>
              <h1>Close your laptop. <span className={styles.noWrap}>Claude Code</span> keeps going.</h1>
              <p className={styles.heroText}>
                Your session, dev server and database run on a small computer in the cloud. Check in from the
                Claude app on your phone, and wake up to finished work.
              </p>
            </>
          ) : (
            <>
              <h1>Give <span className={styles.noWrap}>Claude Code</span> a computer that never sleeps.</h1>
              <p className={styles.heroText}>
                Your session, your dev server and your database keep running when your laptop is closed. Open it
                from the Claude app on your phone.
              </p>
            </>
          )}
          <div className={styles.heroActions}>
            <AccountCta initial={cta} className={styles.primaryCta} signedOut={{ label: primaryLabel, href: primaryHref }} item="agent-computer-hero" />
            <a
              className={styles.secondaryCta}
              href="https://github.com/podway-cloud/podway"
              target="_blank"
              rel="noopener"
            >
              <GithubMark /> Self-host Podway <ArrowUpRight aria-hidden />
            </a>
          </div>
          <div className={styles.subscriptionLine}>
            <KeyRound aria-hidden />
            <span className={styles.subscriptionCopy}>
              <strong>You bring your Claude Pro or Max plan.</strong>
            </span>
          </div>
        </div>

        {/* The "how to get your free pod" video is the hero visual (owner via GTM, 2026-12-14); it replaced the
            "Commute" film, which stays at /landing/commute-demo.html. */}
        <figure className={styles.heroVisual} aria-label="Video: how to get your free pod">
          <HeroVideo className={styles.heroVideo} landing="main" />
        </figure>
      </section>

      {/* Moved up from the FAQ (GTM copy v2, owner 2026-12-17). Cloud-session facts:
          code.claude.com/docs/en/claude-code-on-the-web (included in paid plans; the VM is reclaimed when idle,
          the conversation comes back, running work does not). No "free" and no usage-cap claim. */}
      <LandingSection id="cloud-vs-pod" ariaLabel="Why not Claude's cloud sessions">
        <div className={styles.sectionHeading}>
          <div>
            <h2>Why not Claude&rsquo;s cloud sessions?</h2>
          </div>
          <div className={styles.sectionCopy}>
            <p>
              They are included in paid Claude plans and are great for one-off repo tasks. But when a cloud session
              sits idle, its machine is reclaimed: your conversation comes back, but running commands, servers and
              background work stop.
            </p>
            <p>
              A pod stays on. Your servers, databases, files and tools are still there in the morning. One fixed
              price from ${PRICING_TIERS[0].monthlyUsd}/month, no meter. {FREE_OFFER}
            </p>
          </div>
        </div>
      </LandingSection>

      {/* The without/with comparison. Asked for by a real reader of this page (Nadya, 2026-09-06):
          "I'm missing a small comparison table — how it is without a pod and how with, what I don't
          have in Claude and this gives". Placed straight after the demo film, which is where
          that question forms: the reader has just watched the session persist and wants to know
          what that actually changes for them.

          Every row restates a claim this page ALREADY makes further down. A comparison table is the
          easiest place on a landing page to drift into a promise the product does not keep, so the
          rule here is: if a row is not backed by a section below, it does not belong. */}
      <LandingSection id="compare" ariaLabel="Claude Code with and without a pod">
        <div className={styles.sectionHeading}>
          <div>
            <p className={styles.eyebrow}>What changes</p>
            <h2>Without a pod, and with one.</h2>
          </div>
          <p>Claude Code is the same either way. What changes is where it lives.</p>
        </div>
        {/* Before/after cards with a large colored icon each. Extended with the copy that used to
            live in the separate "More than remote access" section (now folded in here). Each card
            names ONE difference and states both sides once. */}
        <div className={styles.changeGrid}>
        {/* Ordered by demand: GitHub issue themes + Google searches (GTM research, 2026-10-15). */}
        <article className={styles.changeCard}>
          <Zap className={styles.changeIcon} aria-hidden />
          <h3>No more permission prompts</h3>
          <dl>
            <dt>Laptop</dt><dd>Claude stops to ask before each command.</dd>
            <dt>Pod</dt><dd>Claude runs without prompts and keeps going. Other pods can wake it with a message, and Autopilot, if you turn it on, nudges it when it stops.</dd>
          </dl>
        </article>
        <article className={styles.changeCard}>
          <Wifi className={styles.changeIcon} aria-hidden />
          <h3>No more dropped sessions</h3>
          <dl>
            <dt>Laptop</dt><dd>The session drops when your laptop sleeps, crashes, or updates.</dd>
            <dt>Pod</dt><dd>The session runs on the pod around the clock. Podway reconnects Remote Control after a restart or a network drop, and warns you days before your login expires.</dd>
          </dl>
        </article>
        <article className={styles.changeCard}>
          <ShieldCheck className={styles.changeIcon} aria-hidden />
          <h3>Your laptop stays yours</h3>
          <dl>
            <dt>Laptop</dt><dd>Claude works on your everyday computer.</dd>
            <dt>Pod</dt><dd>Claude works on an isolated computer. Your files, browser, and network stay out of reach.</dd>
          </dl>
        </article>
        <article className={styles.changeCard}>
          <MessagesSquare className={styles.changeIcon} aria-hidden />
          <h3>No more lost conversations</h3>
          <dl>
            <dt>Laptop</dt><dd>A crash or a new laptop loses the thread.</dd>
            <dt>Pod</dt><dd>Conversations live on the pod&rsquo;s disk and in the nightly backup. They resume after restarts.</dd>
          </dl>
        </article>
        <article className={styles.changeCard}>
          <Boxes className={styles.changeIcon} aria-hidden />
          <h3>Nothing stops when you close the lid</h3>
          <dl>
            <dt>Laptop</dt><dd>Servers and jobs stop when your laptop does.</dd>
            <dt>Pod</dt><dd>Servers, databases, workers, and jobs run around the clock. Develop with a live preview, or serve production from the pod.</dd>
          </dl>
        </article>
        <article className={styles.changeCard}>
          <Eye className={styles.changeIcon} aria-hidden />
          <h3>Claude checks its own work</h3>
          <dl>
            <dt>Laptop</dt><dd>Builds slow your laptop, and there is no live app to check.</dd>
            <dt>Pod</dt><dd>Claude builds and runs the app, then clicks through it to check its work.</dd>
          </dl>
        </article>
        </div>
      </LandingSection>

      <LandingSection id="fleet">
        <LandingPodNetwork />
      </LandingSection>

      <LandingSection id="trust">
        <div className={styles.trust}>
          <div>
            <p className={styles.eyebrow}>A boundary for agent work</p>
            <h2>Powerful inside the pod. Guarded at the edges.</h2>
          </div>
          <div className={styles.trustGrid}>
            <article>
              <KeyRound aria-hidden />
              <h3>Project secrets, outside chat</h3>
              <p>Add project credentials in the dashboard instead of pasting secret values into a conversation.</p>
            </article>
            <article>
              <ShieldCheck aria-hidden />
              <h3>Official CLI, your account</h3>
              <p>Claude runs through the official CLI with your subscription. Podway does not proxy model authentication or add token markup.</p>
            </article>
            <article>
              <Wrench aria-hidden />
              <h3>You keep full access</h3>
              <p>Open the browser terminal whenever you want to inspect, debug, or recover the workspace.</p>
            </article>
          </div>
        </div>
      </LandingSection>

      {/* Structured data, built from the FAQ shown below so the two never disagree (SEO audit, 2026-10-25). */}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify([
            {
              "@context": "https://schema.org",
              "@type": "FAQPage",
              mainEntity: FAQ.map(([q, a, , t]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: faqText(a, t) } })),
            },
            {
              "@context": "https://schema.org",
              "@type": "SoftwareApplication",
              name: "Podway",
              applicationCategory: "DeveloperApplication",
              operatingSystem: "Web",
              url: "https://podway.io/agent-computer",
              offers: { "@type": "Offer", price: String(PRICING_TIERS[0].monthlyUsd), priceCurrency: "USD", description: `Pods from $${PRICING_TIERS[0].monthlyUsd}/month. ${FREE_OFFER}` },
            },
          ]).replace(/</g, "\\u003c"),
        }}
      />
      <LandingSection id="faq">
        <div className={styles.sectionHeading}>
          <div>
            <h2>Questions</h2>
          </div>
        </div>
        <div className={styles.faqList}>
          {FAQ.map(([q, a, id, t]) => (
            <details key={q} id={id} className={styles.faqItem}>
              <summary>{q}</summary>
              {t && (
                <div className={styles.faqTableWrap}>
                  <table className={styles.faqTable}>
                    <thead>
                      <tr>
                        {t.head.map((h, i) => (i === 0 ? <td key={i} /> : <th key={i} scope="col">{h}</th>))}
                      </tr>
                    </thead>
                    <tbody>
                      {t.rows.map(([label, ...cells]) => (
                        <tr key={label}>
                          <th scope="row">{label}</th>
                          {cells.map((c, i) => <td key={i}>{c}</td>)}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {t.source && (
                    <p className={styles.faqSource}>
                      Source: <a href={t.source.href} rel="noopener" target="_blank">{t.source.label}</a>, as of {t.source.asOf}.
                    </p>
                  )}
                </div>
              )}
              {a.split("\n\n").map((para) => <p key={para}>{para}</p>)}
            </details>
          ))}
        </div>
        <p className={styles.faqRead}>
          Read: <Link href="/blog/claude-code-vps-tmux-vs-podway">running Claude Code on a server</Link>, or <Link href="/compare/beam">Beam vs Podway</Link>
        </p>
      </LandingSection>

      <LandingSection id="pricing">
          <div className={styles.sectionHeading}>
            <div>
              <p className={styles.eyebrow}>Simple, flat pricing</p>
              <h2>Keep your agent running from ${PRICING_TIERS[0].monthlyUsd}/month.</h2>
            </div>
            <p>Pick a size and pay one price a month. No usage meters, no bandwidth charges, no surprise bills.</p>
          </div>
          <div className={styles.pricingGrid}>
            {PRICING_TIERS.map((t) => (
              <article
                key={t.id}
                className={`${styles.pricingCard} ${t.tag === "default" ? styles.pricingCardFeatured : ""}`}
              >
                {t.tag === "default" && <span className={styles.pricingTagPopular}>Most popular</span>}
                {t.tag === "light" && <span className={styles.pricingTagLight}>Light</span>}
                <h3>{t.name}</h3>
                <p className={styles.pricingPrice}>
                  <strong>${t.monthlyUsd}</strong>
                  <span>/mo</span>
                </p>
                <p className={styles.pricingBlurb}>{t.blurb}</p>
                <dl className={styles.pricingSpecs}>
                  <div><dt>RAM</dt><dd>{t.ramGb} GB</dd></div>
                  <div><dt>vCPU</dt><dd>{t.vcpu} burst</dd></div>
                  <div><dt>Disk</dt><dd>{t.diskGb} GB</dd></div>
                </dl>
                {/* Launch a blank workspace at this size — /start carries the size + ref through
                    sign-in and opens the prefilled wizard (name focused, size preselected). */}
                <TrackedLink
                  className={`${styles.pricingCta} ${t.tag === "default" ? styles.pricingCtaFeatured : ""}`}
                  href={`/start?size=${t.id}&ref=pricing`}
                  eventName="landing_primary_cta"
                  item={`pricing-${t.id}`}
                >
                  Get started
                </TrackedLink>
              </article>
            ))}
          </div>
          <p className={styles.pricingCredit}>
            {FREE_OFFER}
          </p>
          <div className={styles.pricingFooter}>
            <div className={styles.pricingIncludes}>
              <h3>Every pod includes</h3>
              <ul>
                {INCLUDED_FEATURES.map((f) => (
                  <li key={f}><Check aria-hidden /> {f}</li>
                ))}
              </ul>
            </div>
            <div className={styles.pricingAside}>
              <p className={styles.pricingPause}>
                Suspend a pod anytime and it drops to ${SUSPENDED_USD}/mo while we keep your disk safe.
              </p>
            </div>
          </div>
      </LandingSection>

      <LandingSection className={styles.finalCta}>
        <h2>Give your <span className={styles.noWrap}>Claude Code</span> a permanent home</h2>
        <AccountCta initial={cta} className={styles.primaryCta} signedOut={{ label: primaryLabel, href: primaryHref }} item="agent-computer-footer" />
        <p className={styles.founderNote}>
          I built podway because I wanted Claude Code to keep working when I closed my laptop, and I didn&rsquo;t want
          to babysit a server to get there. If you like podway, want to complain about something, or just want to
          chitchat, <a href="mailto:itzhak@podway.io">drop me a note</a>. I read every email. <span>&mdash; Itzhak</span>
        </p>
      </LandingSection>

      <LandingFooter
        className={`${styles.shell} ${styles.footer}`}
        wordmarkClassName={styles.wordmark}
      />
    </main>
  );
}
