import Link from "next/link";
import { Activity, Check, DatabaseBackup, History, MessageSquare, ShieldCheck, Wrench } from "lucide-react";
import LandingAccountLink from "@/components/landing-account-link";
import AccountCta from "@/components/account-cta";
import { accountCtaState } from "@/lib/account-cta";
import { TrackedLink } from "../landing-examples";
import type { getCurrentUser } from "@/lib/session";
import { FREE_POD_LABEL, PRICING_TIERS, SUSPENDED_USD } from "@/lib/pricing-catalog";
import { listEnvironments } from "@/lib/environments";
import { HIDDEN_APPS, catalogCopy } from "@/lib/app-catalog";
import { LINEUP, MAINTENANCE_REPORTS, appPriceUsd, freeToStart } from "./selfhost-lineup";
import HeroVideo from "../hero-video";
import styles from "./selfhost-landing.module.css";
import LandingThemeToggle from "../landing-theme-toggle";
import { LANDING_THEME_SCRIPT } from "../landing-theme";
import { FREE_OFFER, FREE_OFFER_SHORT } from "@/lib/free-offer";
import { POD_TIERS, earlyAccessFreeGb } from "@podway/shared/tiers";
import { CLAUDE_PLAN_FAQ } from "@/lib/claude-plan-faq";

// The self-hosted AI admin landing (served at /selfhost, and at / for the `selfhost` A/B arm).
// Compact by design: one idea per section, cards over prose. Every claim here is true TODAY — the
// owner ruled out aspirational copy (2026-10-06): no "watches upstream", no own-hardware mode.

const PRICING = PRICING_TIERS.filter((t) => t.id === "mini" || t.id === "s" || t.id === "m");
const PRICING_COPY: Record<string, string> = {
  mini: "One light app, such as analytics, uptime checks or a password vault.",
  s: "Heavier apps, such as a CRM, a shared database or BI dashboards.",
  m: "A busy app with room to grow: more users, more data, more workflows.",
};
const INCLUDED = [
  "Always on, 24/7",
  "Your AI admin, in Claude",
  "App checked every 5 minutes",
  "Nightly encrypted backups",
  "Snapshot before every upgrade",
  "Automatic rollback after a failed upgrade",
  "Custom domain + automatic HTTPS",
  "Unlimited bandwidth",
];

const SUPPORT = [
  {
    icon: Wrench,
    title: "Set up your app",
    text: "Your admin handles the app's setup and helps with configuration changes you request.",
  },
  {
    icon: MessageSquare,
    title: "Investigate problems",
    text: "Ask in Claude when something breaks. Your admin can inspect the app and help fix it.",
  },
  {
    icon: ShieldCheck,
    title: "Keep secrets out of chat",
    text: "Add passwords and API keys in pod settings so your admin can use them without pasting them into a conversation.",
  },
  {
    // Both true since 2026-10-12: app watch (control-plane/src/app-watch.ts) and the nightly off-server
    // backup (scripts/incus/backup-to-storagebox.sh, restore proven).
    icon: Activity,
    title: "Watches your app",
    text: "Podway checks it every 5 minutes. If it's down, it restarts it and emails you what happened.",
  },
  {
    icon: DatabaseBackup,
    title: "Nightly backups",
    text: "Your app's data is backed up every night to separate storage, encrypted.",
  },
  {
    icon: History,
    title: "Upgrade safely",
    text: "Before upgrades, it snapshots data and settings. If the new version fails its health check, it restores the previous version and data.",
  },
];

const FAQS = [
  {
    q: "Where does my app run?",
    a: "In Podway's cloud, in an always-on pod for that app. You manage it through your Podway account and your Claude conversation.",
  },
  {
    q: "What does the AI admin actually do?",
    a: "It sets up the app, takes backups, handles upgrades you request, and helps investigate problems from your Claude conversation. Risky upgrades wait for your approval.",
  },
  CLAUDE_PLAN_FAQ,
  {
    q: "Can I use my existing Claude subscription?",
    a: "Yes. Sign in with Claude Pro or Max. Podway adds no token markup, and you can continue the same session from the Claude desktop or mobile app.",
  },
  {
    q: "Do my apps keep running when I close my laptop?",
    a: "Yes. Every pod runs 24/7 in Podway's cloud.",
  },
  {
    q: "How do I give it passwords or API keys?",
    a: "Add them in your pod's settings. The admin can use them without you pasting secrets into the chat.",
  },
  {
    q: "What if an upgrade goes wrong?",
    a: "If the upgraded app fails its health check, your admin restores the previous app version and the snapshot taken before the upgrade.",
  },
];

/** The apps the "upkeep" hero names; "or N more" is the rest of the same catalog "Explore all N" counts. */
const HERO_NAMED = ["Ghost", "Umami", "Baserow"];

export default async function SelfhostLanding({
  user,
  hero,
}: {
  user: Awaited<ReturnType<typeof getCurrentUser>>;
  /** First-screen drafts for owner review (landing-funnel-fixes §2), shown only on /preview/landing/hero-*. */
  hero?: "apps" | "upkeep";
}) {
  const primaryHref = "/start?tab=apps&ref=selfhost-landing";
  const primaryLabel = "Start free";
  const cta = await accountCtaState(user);
  // The free offer, said ONE way everywhere (lib/free-offer.ts; owner, 2026-11-23).
  const freeLine = FREE_OFFER;
  const fromUsd = Math.min(...LINEUP.map(appPriceUsd));
  // Names and the app count come from the catalog the create page shows (QA F12, F25), so the two never
  // disagree ("Stirling-PDF" here, "Stirling PDF" there; 12 shown of an unstated total).
  const catalog = (await listEnvironments()).filter((e) => e.kind === "app" && !HIDDEN_APPS.has(e.name));
  const catalogName = new Map(catalog.map((e) => [e.name, catalogCopy(e).title]));
  const nameOf = (app: { slug: string; name: string }) => catalogName.get(app.slug) ?? app.name;
  // An app whose smallest pod is the early-access free pod (a Small) is free to start: the create page says
  // so, and the card must say the same words (QA F02).
  const freeGb = earlyAccessFreeGb(null, new Date());

  return (
    // suppressHydrationWarning: the inline script may set data-theme="dark" before React hydrates.
    <div className={styles.landing} data-landing-root suppressHydrationWarning>
      <script dangerouslySetInnerHTML={{ __html: LANDING_THEME_SCRIPT }} />
      <p className={styles.offerBanner}>{freeLine}</p>
      <header className={styles.wrap}>
        <div className={styles.top}>
          <Link className={styles.brand} href="/" aria-label="Podway home">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img className={styles.brandMark} src="/podway-mark.svg" alt="" />
            <span className={styles.wordmark}><span>pod</span>way</span>
          </Link>
          <nav className={styles.nav} aria-label="Main navigation">
            <a href="#apps">Apps</a>
            <a href="#pricing">Pricing</a>
            <LandingThemeToggle />
            <Link href="/docs">Docs</Link>
            {user ? <LandingAccountLink user={user} /> : <Link href="/selfhost/signin">Sign in</Link>}
          </nav>
        </div>
      </header>

      <main>
        {hero === "apps" ? (
          <section className={`${styles.wrap} ${styles.heroWide}`}>
            <p className={styles.eyebrow}>open-source apps · hosted · run by Claude</p>
            <h1>
              Run Ghost, Umami or Baserow.<br />
              <span className={styles.accent}>Claude keeps it running.</span>
            </h1>
            <p className={styles.sub}>
              Pick an app. Podway hosts it 24/7. Connect Claude on your own Pro or Max plan, and it handles big
              upgrades and fixes the app when it breaks.
            </p>
            <div className={styles.heroApps}>
              {LINEUP.slice(0, 8).map((app) => (
                <TrackedLink
                  key={app.slug}
                  className={styles.heroApp}
                  href={`/start?app=${app.slug}&ref=selfhost-hero-apps`}
                  eventName="landing_primary_cta"
                  item={`hero-apps-${app.slug}`}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={app.logo} alt="" width={28} height={28} />
                  <span>{nameOf(app)}</span>
                </TrackedLink>
              ))}
              <TrackedLink className={styles.heroAppMore} href="/start?tab=apps&all=1&ref=selfhost-hero-apps" eventName="landing_primary_cta" item="hero-apps-all">
                All apps →
              </TrackedLink>
            </div>
            <p className={styles.fine}>
              <b>{FREE_OFFER_SHORT}</b>. A Claude plan is optional.
            </p>
          </section>
        ) : hero === "upkeep" ? (
          <section className={`${styles.wrap} ${styles.hero}`}>
            <div>
              <p className={styles.eyebrow}>open-source apps · hosted · run by Claude</p>
              <h1>
                Self-hosted apps,<br />
                <span className={styles.accent}>without the sysadmin work.</span>
              </h1>
              <p className={styles.sub}>
                Pick {HERO_NAMED.join(", ")} or <span data-testid="hero-more-count">{catalog.length - HERO_NAMED.length}</span> more. Podway hosts it 24/7. Connect Claude on your own Pro or Max
                plan, and it becomes the app&rsquo;s admin.
              </p>
              <div className={styles.cta}>
                <TrackedLink className={styles.btnPrimary} href="/start?tab=apps&ref=selfhost-hero-upkeep" eventName="landing_primary_cta" item="hero-upkeep">
                  Pick your app
                </TrackedLink>
              </div>
              <p className={styles.fine}>{FREE_OFFER} Bigger apps from <b>${POD_TIERS.s.monthlyUsd}/month</b>.</p>
            </div>
            <ul className={styles.upkeepCard} aria-label="What Podway does for your app">
              <li><b>Upgrades</b><span>A snapshot first, so a bad upgrade can be undone.</span></li>
              <li><b>Watches it</b><span>Checked every 5 minutes. Down? Restarted, and you get an email.</span></li>
              <li><b>Backups</b><span>Every night, encrypted, on separate storage.</span></li>
              <li><b>Ask in Claude</b><span>“Why is my Ghost site slow?” — it reads the logs and proposes the fix.</span></li>
            </ul>
          </section>
        ) : (
        <section className={`${styles.wrap} ${styles.hero}`}>
            <div>
              <p className={styles.eyebrow}>open-source apps · hosted on Podway</p>
              <h1>
                Self-host anything.<br />
                <span className={styles.accent}>Your AI admin runs it.</span>
              </h1>
              <p className={styles.sub}>
                Choose an app like Ghost, Umami or Baserow. Podway runs it 24/7 in a cloud pod.
                Your AI admin handles setup, snapshots and upgrades, helps investigate problems and steer your app.
              </p>
              <div className={styles.cta}>
                <AccountCta initial={cta} className={styles.btnPrimary} signedOut={{ label: primaryLabel, href: primaryHref }} item="selfhost-hero" />
                <a className={styles.btnSecondary} href="#apps">Browse apps</a>
              </div>
              <p className={styles.fine}>
                Bigger apps from <b>${POD_TIERS.s.monthlyUsd}/month</b>.<br />
                Optional: bring your Claude Pro or Max plan for the AI admin.
              </p>
            </div>
  
            <HeroVideo className={styles.heroVideo} landing="selfhost" />
          </section>
        )}

        {/* GTM v2 block (owner-approved 2026-12-03), facts checked against the repo: app install + first sign-in
            (manifest `signIn`, 23 apps put the password in Secrets), the weekly safe update with snapshot, rollback
            and email (control-plane spec: Automatic app updates), app watch every 5 minutes, nightly backups. */}
        <section className={`${styles.band} ${styles.lined}`} aria-labelledby="what-podway-does">
          <div className={styles.wrap}>
            <h2 id="what-podway-does" className={styles.secH}>What Podway does for your app, and what your AI admin adds</h2>
            <div className={styles.prose}>
              <p>
                <b>Podway installs it.</b> You pick an app and Podway installs it on your pod. Then you open it and sign in.
                For some apps the admin password is in your Secrets tab. For others, you make the admin account on your
                first visit.
              </p>
              <p>
                <b>Podway keeps it up to date.</b> Once a week, at night, Podway installs a safe new version of your app.
                It takes a snapshot first. If the new version fails its health check, Podway puts the old one back and
                emails you. A new major version is never installed on its own.
              </p>
              <p>
                <b>Podway watches it.</b> Podway checks your app every 5 minutes. If it goes down, Podway restarts it and
                emails you. Every night it also makes an encrypted backup.
              </p>
              <p>
                <b>Your AI admin does what you ask.</b> Connect Claude or ChatGPT on your own paid plan. Then ask in plain
                words. For example, give it your SMTP details and it sets up email and sends you a test. When something
                breaks, it reads the logs and finds the cause with you.
              </p>
            </div>
          </div>
        </section>

        <section className={`${styles.band} ${styles.lined}`}>
          <div className={styles.wrap}>
            <p className={styles.eyebrow}>the upkeep</p>
            <h2 className={styles.secH}>Open-source apps still need someone to maintain them.</h2>
            <p className={styles.secP}>A routine upgrade can break a workflow or leave an app unable to start. These are reports from people running the apps themselves.</p>
            <div className={styles.receipts}>
              {MAINTENANCE_REPORTS.map((r) => (
                <a key={r.href} className={styles.receipt} href={r.href} target="_blank" rel="noopener noreferrer">
                  <q>{r.quote}</q>
                  <cite>Source: {r.source}</cite>
                </a>
              ))}
            </div>
            <p className={styles.punch}>
              Let your AI admin handle the maintenance.
            </p>
          </div>
        </section>

        <section id="apps" className={`${styles.band} ${styles.tint}`}>
          <div className={styles.wrap}>
            <p className={styles.eyebrow}>supported apps</p>
            <h2 className={styles.secH}>Pick an app to run on Podway.</h2>
            <p className={styles.secP}>
              Choose an app and get it running in minutes with your AI admin in control.
            </p>
            <div className={styles.apps}>
              {LINEUP.map((app) => (
                <TrackedLink
                  key={app.slug}
                  className={styles.app}
                  href={`/start?app=${app.slug}&ref=selfhost-lineup`}
                  eventName="landing_primary_cta"
                  item={`selfhost-app-${app.slug}`}
                >
                  <span className={styles.appTop}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img className={styles.appLogo} src={app.logo} alt="" width={28} height={28} />
                    <span className={styles.appName}>{nameOf(app)}</span>
                  </span>
                  <span className={styles.benefit}>{app.benefit}</span>
                  <span className={styles.appMeta}>
                    {freeToStart(app, freeGb)
                      ? <span className={styles.freeTag} data-testid="lineup-price">{FREE_POD_LABEL}</span>
                      : <span data-testid="lineup-price">From <strong>${appPriceUsd(app)}/mo</strong></span>}
                    <span>Replaces {app.replaces}</span>
                  </span>
                </TrackedLink>
              ))}
            </div>
            <p className={styles.appMore}>
              These are just a few of the apps you can run.{" "}
              <TrackedLink className={styles.appMoreLink} href="/start?tab=apps&all=1&ref=selfhost-full-catalog" eventName="landing_primary_cta" item="selfhost-full-catalog">
                Explore all {catalog.length} supported apps →
              </TrackedLink>
            </p>
          </div>
        </section>

        <section id="trust" className={styles.band}>
          <div className={styles.wrap}>
            <p className={styles.eyebrow}>features</p>
            <h2 className={styles.secH}>A sysadmin, without hiring one.</h2>
            <p className={styles.secP}>Setup, monitoring, backups, safe upgrades and fixes, handled. Just ask in Claude.</p>
            <div className={styles.steps}>
              {SUPPORT.map(({ icon: Icon, title, text }) => (
                <article key={title} className={styles.step}>
                  <Icon aria-hidden className={styles.stepIcon} />
                  <h3>{title}</h3>
                  <p>{text}</p>
                </article>
              ))}
            </div>
            <ul className={styles.included}>
              {INCLUDED.map((feature) => <li key={feature}><Check aria-hidden /> {feature}</li>)}
            </ul>
          </div>
        </section>

        <section id="pricing" className={`${styles.band} ${styles.tint}`}>
          <div className={styles.wrap}>
            <p className={styles.eyebrow}>simple, flat pricing</p>
            <h2 className={styles.secH}>One predictable hosting price per app.</h2>
            <p className={styles.secP}>
              Each app runs in its own always-on cloud pod. Choose a size that fits it. There are no usage meters,
              bandwidth bills or per-seat fees from Podway. {FREE_OFFER} Bigger sizes use these prices.
            </p>
            <div className={styles.pricing}>
              {PRICING.map((t) => (
                <article key={t.id} className={`${styles.tier} ${t.id === "s" ? styles.tierFeatured : ""}`}>
                  <div className={styles.tierHead}>
                    <h3>{t.name}</h3>
                    <p><strong>${t.monthlyUsd}</strong>/mo</p>
                  </div>
                  <p className={styles.tierBlurb}>{PRICING_COPY[t.id]}</p>
                  <p className={styles.tierSpecs}>{t.ramGb} GB RAM · {t.vcpu} vCPU · {t.diskGb} GB disk</p>
                  <TrackedLink
                    className={t.id === "s" ? styles.btnPrimary : styles.btnSecondary}
                    href={`/start?tab=apps&ref=selfhost-pricing-${t.id}`}
                    eventName="landing_primary_cta"
                    item={`selfhost-pricing-${t.id}`}
                  >
                    Pick an app
                  </TrackedLink>
                </article>
              ))}
            </div>
            <p className={styles.fine}>
              Suspend a pod anytime; it drops to
              ${SUSPENDED_USD}/mo and keeps your data. Bigger sizes available in the dashboard.
            </p>
          </div>
        </section>

        <section id="faq" className={styles.band}>
          <div className={styles.wrap}>
            <p className={styles.eyebrow}>before you hand over the chores</p>
            <h2 className={styles.secH}>What you&rsquo;re probably wondering.</h2>
            <dl className={styles.faq}>
              {FAQS.map((f) => (
                <div key={f.q} className={styles.faqItem}>
                  <dt><span className={styles.faqMark} aria-hidden="true">Q</span>{f.q}</dt>
                  <dd><span className={styles.faqMark} aria-hidden="true">A</span>{f.a}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>

        <section className={`${styles.final} ${styles.lined}`}>
          <div className={styles.wrap}>
            <h2>Launch an app. Manage it in Claude.</h2>
            <p className={styles.sub}>Choose a supported app, review its setup and ask your admin for help with the upkeep.</p>
            <div className={styles.cta}>
              <AccountCta initial={cta} className={styles.btnPrimary} signedOut={{ label: primaryLabel, href: primaryHref }} item="selfhost-final" />
            </div>
          </div>
        </section>
      </main>

      <footer className={`${styles.wrap} ${styles.footer}`}>
        <span>© 2026 Podway · Open-source apps, hosted on Podway and managed in Claude.</span>
        <nav aria-label="Footer navigation">
          <a href="#apps">Apps</a>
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
