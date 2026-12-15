import Link from "next/link";
import LandingFooter from "@/components/landing-footer";
import styles from "@/components/blog.module.css";
import landing from "@/app/landing-agent.module.css";
import { LANDING_THEME_SCRIPT } from "@/app/landing-theme";
import BlogHeader from "@/app/blog/blog-header";

/**
 * Shared shell for the long-form legal pages (/privacy, /terms, /cookies). Same shell, type and
 * light/dark theme as the blog (landing header + footer, blog prose); the pages supply their sections.
 */
export default function LegalDoc({
  title,
  updated,
  intro,
  children,
}: {
  title: string;
  updated: string;
  intro?: string;
  children: React.ReactNode;
}) {
  return (
    // suppressHydrationWarning: the inline script may set data-theme="dark" before React hydrates.
    <main className={`${landing.landing} ${styles.page}`} data-landing-root suppressHydrationWarning>
      <script dangerouslySetInnerHTML={{ __html: LANDING_THEME_SCRIPT }} />
      <BlogHeader />
      <div className={styles.index}>
        <Link href="/" className={styles.back}>
          ← Podway
        </Link>
        <h1 className={styles.title}>{title}</h1>
        <p className={styles.meta}>Last updated: {updated}</p>
        <article className={styles.prose}>
          {intro && <p>{intro}</p>}
          {children}
        </article>

        <p className={`${styles.prose} ${styles.more}`}>
          <span>
            Questions? Email <a href="mailto:privacy@podway.io">privacy@podway.io</a>. See also our{" "}
            <Link href="/privacy">Privacy Policy</Link>, <Link href="/terms">Terms</Link>, and{" "}
            <Link href="/cookies">Cookie Policy</Link>.
          </span>
        </p>
      </div>
      <LandingFooter className={`${landing.shell} ${landing.footer}`} wordmarkClassName={landing.wordmark} />
    </main>
  );
}
