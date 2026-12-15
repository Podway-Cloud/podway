import Link from "next/link";
import AccountCta from "@/components/account-cta";
import LandingThemeToggle from "../landing-theme-toggle";
import landing from "../landing-agent.module.css";

/** The landing header on the blog (design B, 2026-11-29); same as the /host pages and the 404. */
export default function BlogHeader() {
  return (
    <header className={`${landing.shell} ${landing.header}`}>
      <Link className={landing.brand} href="/" aria-label="Podway home">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className={landing.brandMark} src="/podway-mark.svg" alt="" />
        <span className={landing.wordmark}><span>pod</span>way</span>
      </Link>
      <nav className={landing.nav} aria-label="Primary navigation">
        <Link className={landing.navExtra} href="/#apps">Apps</Link>
        <Link href="/#pricing">Pricing</Link>
        <Link className={landing.navExtra} href="/docs">Docs</Link>
        <LandingThemeToggle />
        {/* Static page: the signed-in state comes from /api/account-cta after load. */}
        <AccountCta signedOut={{ label: "Sign in", href: "/signin" }} />
      </nav>
    </header>
  );
}
