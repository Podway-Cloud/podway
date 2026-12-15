import type { Metadata } from "next";
import { FREE_OFFER_SHORT } from "@/lib/free-offer";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AlertTriangle, Check, ExternalLink, Sparkles } from "lucide-react";
import LandingFooter from "@/components/landing-footer";
import AccountCta from "@/components/account-cta";
import { editionOss } from "@/lib/session";
import { fetchLatestStableRelease } from "@/lib/github-stars";
import { HOST_APPS, SHOT_H, SHOT_W, hostApp, hostFaqs, hostJsonLd, hostPriceUsd, hostRuns, hostStartHref, hostUrl, type HostApp, type HostPoint } from "@/lib/host-pages";
import { TrackedLink } from "../../landing-examples";
import { LandingSection } from "../../landing-section";
import LandingThemeToggle from "../../landing-theme-toggle";
import { LANDING_THEME_SCRIPT } from "../../landing-theme";
import landing from "../../landing-agent.module.css";
import styles from "./host-page.module.css";
import { HostGallery } from "./host-gallery";

// Per-app hosting pages, v2 (openspec/specs/app-pages; rulebook docs/runbooks/app-pages.md). Static per app; cloud only — the self-host build sets
// PODWAY_EDITION=oss at build time, so it prerenders no pages and every /host/* is a 404 there.
export const dynamicParams = false;

export function generateStaticParams() {
  return editionOss() ? [] : HOST_APPS.map((a) => ({ slug: a.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const app = hostApp((await params).slug);
  if (!app || editionOss()) return {};
  const url = hostUrl(app);
  const img = { url: app.gallery[0].src, width: SHOT_W, height: SHOT_H, alt: app.gallery[0].alt };
  return {
    title: { absolute: app.title },
    description: app.description,
    alternates: { canonical: url },
    openGraph: { title: app.title, description: app.description, url, siteName: "Podway", type: "website", images: [img] },
    twitter: { card: "summary_large_image", title: app.title, description: app.description, images: [img] },
  };
}

const fmtDate = (d: string | Date) => new Date(d).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });

/** `code` → <code>, [label](https://…) → an external link, **text** → <strong>; everything else is plain text. */
function Inline({ text }: { text: string }) {
  return (
    <>
      {text.split(/(`[^`]+`|\[[^\]]+\]\(https:\/\/[^)\s]+\)|\*\*[^*]+\*\*)/).map((t, i) => {
        if (i % 2 === 0) return t;
        if (t.startsWith("`")) return <code key={i}>{t.slice(1, -1)}</code>;
        if (t.startsWith("**")) return <strong key={i}>{t.slice(2, -2)}</strong>;
        const [, label, href] = t.match(/^\[([^\]]+)\]\((.+)\)$/)!;
        return <a key={i} href={href} target="_blank" rel="noopener noreferrer">{label}</a>;
      })}
    </>
  );
}

/** Owner-approved copy in its own sections (OpenClaw), in place of the v2 lists and the hosting box. */
function Sections({ app, href }: { app: HostApp; href: string }) {
  return (
    <div className={styles.copy}>
      {app.intro?.map((p) => <p key={p}><Inline text={p} /></p>)}
      {app.sections!.map((s) => (
        <section key={s.heading}>
          <h2 className={styles.h2Small}>{s.heading}</h2>
          {s.blocks.map((b, i) =>
            typeof b === "string" ? (
              <p key={i}><Inline text={b} /></p>
            ) : Array.isArray(b) ? (
              <ul key={i} className={styles.bullets}>{b.map((li) => <li key={li}><Inline text={li} /></li>)}</ul>
            ) : (
              <table key={i} className={styles.table}>
                <thead><tr>{b.head.map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead>
                <tbody>{b.rows.map((r) => <tr key={r[0]}>{r.map((c, j) => <td key={j}><Inline text={c} /></td>)}</tr>)}</tbody>
              </table>
            ),
          )}
          {s.cta && (
            <p>
              <TrackedLink className={landing.primaryCta} href={href} eventName="landing_primary_cta" item={`host-${app.slug}-section`}>
                {s.cta}
              </TrackedLink>
            </p>
          )}
        </section>
      ))}
      {app.guides?.length ? (
        <section>
          <h2 className={styles.h2Small}>Guides</h2>
          <ul className={styles.bullets}>{app.guides.map((g) => <li key={g.href}><Link href={g.href}>{g.label}</Link></li>)}</ul>
        </section>
      ) : null}
    </div>
  );
}

function Points({ items }: { items: HostPoint[] }) {
  return (
    <ul className={styles.points}>
      {items.map((p) => (
        <li key={p.title}>
          <strong>{p.title}.</strong> {p.body}
          {p.source && (
            <>
              {" "}
              <a href={p.source.href} target="_blank" rel="noopener noreferrer">
                {p.source.label}
                <ExternalLink aria-hidden />
              </a>
            </>
          )}
        </li>
      ))}
    </ul>
  );
}

export default async function HostAppPage({ params }: { params: Promise<{ slug: string }> }) {
  const app = hostApp((await params).slug);
  if (!app || editionOss()) notFound();
  const href = hostStartHref(app);
  const price = `${FREE_OFFER_SHORT} · more pods from $${hostPriceUsd(app)}/month`;
  // ponytail: "as of" is the render time; with ISR it moves with the 6 h fetch cache, close enough for a date.
  const latest = await fetchLatestStableRelease(app.sourceUrl, app.plainTagIsStable);

  return (
    // suppressHydrationWarning: the inline script may set data-theme="dark" before React hydrates.
    <main className={`${landing.landing} ${styles.page}`} data-landing-root suppressHydrationWarning>
      <script dangerouslySetInnerHTML={{ __html: LANDING_THEME_SCRIPT }} />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(hostJsonLd(app)).replace(/</g, "\\u003c") }}
      />
      <header className={`${landing.shell} ${landing.header}`}>
        <Link className={landing.brand} href="/" aria-label="Podway home">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className={landing.brandMark} src="/podway-mark.svg" alt="" />
          <span className={landing.wordmark}><span>pod</span>way</span>
        </Link>
        <nav className={landing.nav} aria-label="Primary navigation">
          <Link className={landing.navExtra} href="/#apps">Apps</Link>
          <Link className={landing.navExtra} href="/#pricing">Pricing</Link>
          <LandingThemeToggle />
          {/* Static page: the signed-in state comes from /api/account-cta after load. */}
          <AccountCta signedOut={{ label: "Sign in", href: "/signin" }} />
        </nav>
      </header>

      <section className={`${landing.shell} ${styles.hero}`}>
        <div className={styles.titleRow}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className={styles.appIcon} src={app.logo} alt="" width={44} height={44} />
          <h1>Host {app.name} on Podway</h1>
        </div>
        <p className={styles.sub}>{app.sub}</p>
        <div className={styles.ctaRow}>
          <TrackedLink className={landing.primaryCta} href={href} eventName="landing_primary_cta" item={`host-${app.slug}-hero`}>
            Start my {app.ctaName}
          </TrackedLink>
          <span className={styles.price}>{price}</span>
        </div>
        <HostGallery name={app.name} frameHost={app.frameHost} shots={app.gallery} width={SHOT_W} height={SHOT_H} />
        <p className={styles.facts}>
          {app.galleryNote && <span>{app.galleryNote}</span>}
          <span>
            Open source · {app.license} ·{" "}
            <a href={app.sourceUrl} target="_blank" rel="noopener noreferrer">source on GitHub</a> · new pods start on {app.version}
            {latest && <> · latest stable release {latest.tag} ({fmtDate(latest.publishedAt)}), as of {fmtDate(new Date())}</>}
          </span>
        </p>
      </section>

      <LandingSection>
        {app.sections ? (
          <Sections app={app} href={href} />
        ) : (
          <>
        <div className={styles.grid}>
          <div>
            <h2>Why people pick it</h2>
            <Points items={app.why} />
          </div>
          <div className={styles.limits}>
            <h2><AlertTriangle aria-hidden /> Know before you choose</h2>
            <Points items={app.limits} />
          </div>
        </div>

        <div className={styles.grid}>
          <div>
            <h2 className={styles.h2Small}>Pick something else if</h2>
            <ul className={styles.plain}>
              {app.alternatives.map((a) => (
                <li key={a.when}>{a.when} → <strong>{a.pick}</strong></li>
              ))}
            </ul>
          </div>
          <div>
            <h2 className={styles.h2Small}>Before you start</h2>
            <ul className={styles.bullets}>
              {app.before.map((b) => <li key={b}>{b}</li>)}
              {app.guides?.map((g) => <li key={g.href}><Link href={g.href}>{g.label}</Link></li>)}
            </ul>
          </div>
        </div>

        <div className={styles.runs}>
          <h2 className={styles.h2Small}>How Podway runs it</h2>
          <ul>{hostRuns(app).map((r) => <li key={r}><Check aria-hidden /> {r}</li>)}</ul>
          <p className={styles.aiLine}>
            <Sparkles aria-hidden /> Optional: connect your own Claude Pro/Max or Codex plan. {app.aiLine}
          </p>
        </div>

          </>
        )}

        <div className={styles.faq}>
          <h2 className={styles.h2Small}>FAQ</h2>
          {hostFaqs(app).map((f) => (
            <details key={f.q}>
              <summary>{f.q}</summary>
              <p><Inline text={f.a} /></p>
            </details>
          ))}
          {app.related.length > 0 && (
          <p className={styles.related}>
            Goes well with:{" "}
            {app.related.map((r, i) => (
              <span key={r.href}>
                {i > 0 && " · "}
                <Link href={r.href}>{r.name}</Link> ({r.note})
              </span>
            ))}
            {" · "}
            <Link href="/#apps">All apps</Link>
          </p>
          )}
        </div>
      </LandingSection>

      <div className={styles.stickyCta}>
        <TrackedLink className={landing.primaryCta} href={href} eventName="landing_primary_cta" item={`host-${app.slug}-sticky`}>
          Start my {app.ctaName} — free
        </TrackedLink>
      </div>
      <LandingFooter className={`${landing.shell} ${landing.footer}`} wordmarkClassName={landing.wordmark} />
    </main>
  );
}
