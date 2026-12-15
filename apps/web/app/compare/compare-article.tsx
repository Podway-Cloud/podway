import Link from "next/link";
import LandingFooter from "@/components/landing-footer";
import { BlogBody } from "@/components/blog-body";
import styles from "@/components/blog.module.css";
import landing from "../landing-agent.module.css";
import { LANDING_THEME_SCRIPT } from "../landing-theme";
import BlogHeader from "../blog/blog-header";

type ComparePage = {
  title: string;
  checked: string;
  /** The end sources line; omit it when the body links its sources inline (Beam). */
  sources?: readonly { label: string; href: string }[];
  ctaLine: string;
  /** Close the sources line with "Read <checked date>." (the Beam text has it). */
  sourcesRead?: boolean;
  cta: { label: string; href: string };
};

/** A competitor comparison: the blog's look and body renderer, on its own URL (/compare/<slug>). */
export function CompareArticle({ page, body }: { page: ComparePage; body: string }) {
  const checked = new Date(page.checked).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
  return (
    // suppressHydrationWarning: the inline script may set data-theme="dark" before React hydrates.
    <main className={`${landing.landing} ${styles.page}`} data-landing-root suppressHydrationWarning>
      <script dangerouslySetInnerHTML={{ __html: LANDING_THEME_SCRIPT }} />
      <BlogHeader />
      <div className={styles.grid}>
        <div className={styles.main}>
          <h1 className={styles.title}>{page.title}</h1>
          <p className={styles.meta}>
            Checked <time dateTime={page.checked}>{checked}</time>
          </p>
          <BlogBody body={body} />
          {page.sources && (
            <p className={styles.meta} data-testid="compare-sources">
              Sources:{" "}
              {page.sources.map((s, i) => (
                <span key={s.href}>
                  {i ? ", " : ""}
                  <a href={s.href} rel="noopener" className={styles.back}>
                    {s.label}
                  </a>
                </span>
              ))}
              .{page.sourcesRead && ` Read ${checked}.`}
            </p>
          )}
          <aside className={styles.cta} aria-label="Next step">
            <strong>{page.ctaLine}</strong>
            <span className={styles.ctaActions}>
              <Link href={page.cta.href} className={landing.primaryCta}>
                {page.cta.label}
              </Link>
            </span>
          </aside>
        </div>
        <aside className={styles.rail}>
          <Link href={page.cta.href} className={`${landing.primaryCta} ${styles.railCta}`}>
            {page.cta.label}
          </Link>
        </aside>
      </div>
      <LandingFooter className={`${landing.shell} ${landing.footer}`} wordmarkClassName={landing.wordmark} />
    </main>
  );
}
