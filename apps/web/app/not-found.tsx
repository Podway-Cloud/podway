import type { Metadata } from "next";
import Link from "next/link";
import LandingFooter from "@/components/landing-footer";
import AccountCta from "@/components/account-cta";
import LandingThemeToggle from "./landing-theme-toggle";
import { LANDING_THEME_SCRIPT } from "./landing-theme";
import landing from "./landing-agent.module.css";

export const metadata: Metadata = { title: "Page not found", robots: { index: false } };

/** The site-wide 404 (QA F06): the landing header and footer, so a dead link still leads somewhere. Same
 * header as the /host pages. The docs have their own (app/docs/not-found.tsx), inside the docs layout. */
export default function NotFound() {
  return (
    // suppressHydrationWarning: the inline script may set data-theme="dark" before React hydrates.
    <main className={landing.landing} data-landing-root suppressHydrationWarning>
      <script dangerouslySetInnerHTML={{ __html: LANDING_THEME_SCRIPT }} />
      <header className={`${landing.shell} ${landing.header}`}>
        <Link className={landing.brand} href="/" aria-label="Podway home">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className={landing.brandMark} src="/podway-mark.svg" alt="" />
          <span className={landing.wordmark}><span>pod</span>way</span>
        </Link>
        <nav className={landing.nav} aria-label="Primary navigation">
          <Link className={landing.navExtra} href="/#apps">Apps</Link>
          <Link href="/#pricing">Pricing</Link>
          <Link href="/docs">Docs</Link>
          <LandingThemeToggle />
          <AccountCta signedOut={{ label: "Sign in", href: "/signin" }} />
        </nav>
      </header>
      <section className={landing.shell} style={{ padding: "72px 0 96px" }}>
        <p className={landing.eyebrow}>404</p>
        <h1 style={{ margin: "10px 0 12px", fontSize: 36, lineHeight: 1.1 }}>Page not found</h1>
        <p style={{ maxWidth: 520, color: "var(--lp-muted)" }}>
          This page moved or never existed. One of these should get you where you were going.
        </p>
        <div className={landing.heroActions} style={{ marginTop: 28 }}>
          <Link className={landing.primaryCta} href="/">Go to the home page</Link>
          <Link className={landing.secondaryCta} href="/start?tab=apps">Browse the apps</Link>
          <Link className={landing.secondaryCta} href="/docs">Read the docs</Link>
        </div>
      </section>
      <LandingFooter className={`${landing.shell} ${landing.footer}`} wordmarkClassName={landing.wordmark} />
    </main>
  );
}
