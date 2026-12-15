import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Link from "next/link";
import LandingFooter from "@/components/landing-footer";
import { BlogBody, Inline, bodyHeadings, plainText as plain, tableCells } from "@/components/blog-body";
import styles from "@/components/blog.module.css";
import { BLOG_BYLINE, getAllPosts, getPost, nextStepFor, type BlogPost, type NextStep } from "@/lib/blog";
import { FREE_OFFER } from "@/lib/free-offer";
import { NextStepLink } from "@/components/blog-next-step";
import landing from "../../landing-agent.module.css";
import { LANDING_THEME_SCRIPT } from "../../landing-theme";
import BlogHeader from "../blog-header";
import OnThisPage from "./on-this-page";

export function generateStaticParams() {
  return getAllPosts().map((p) => ({ slug: p.slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const post = getPost(slug);
  if (!post) return { title: "Not found" };
  return {
    title: post.title,
    description: post.description,
    alternates: { canonical: `/blog/${post.slug}` },
    openGraph: {
      title: post.title,
      description: post.description,
      type: "article",
      url: `/blog/${post.slug}`,
      publishedTime: post.date,
      // The card image comes from ./opengraph-image.tsx and ./twitter-image.tsx (one generated card per post).
    },
    twitter: { card: "summary_large_image", title: post.title, description: post.description },
  };
}

function articleJsonLd(post: BlogPost) {
  return {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: post.title,
    description: post.description,
    datePublished: post.date,
    dateModified: post.updated ?? post.date,
    url: `https://podway.io/blog/${post.slug}`,
    author: { "@type": "Person", name: BLOG_BYLINE.name, jobTitle: BLOG_BYLINE.role },
    publisher: {
      "@type": "Organization",
      "@id": "https://podway.io/#organization",
      name: "Podway",
      url: "https://podway.io/",
    },
    keywords: post.tags.join(", "),
  };
}

/** "## 1. Step" headings → HowTo steps (text = the step's prose, markdown stripped). */
function howToJsonLd(post: BlogPost) {
  const steps = [...post.body.matchAll(/^## \d+\. (.+)\n\n([\s\S]*?)(?=\n## |$(?![\s\S]))/gm)].map(([, name, text]) => ({
    "@type": "HowToStep",
    name,
    text: text!
      .split("\n\n")
      .filter((b) => !b.startsWith("!["))
      // A table becomes "Field: Value." sentences, so the step keeps its values.
      .map((b) => (b.startsWith("|") ? b.split("\n").slice(2).map((r) => `${tableCells(r).join(": ")}.`).join(" ") : b))
      .join(" ")
      .replace(/\*\*|`|\\/g, "")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1"),
  }));
  if (!steps.length) return null;
  return { "@context": "https://schema.org", "@type": "HowTo", name: post.title, description: post.description, step: steps };
}

function faqJsonLd(post: BlogPost) {
  if (!post.faqs?.length) return null;
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: post.faqs.map((f) => ({ "@type": "Question", name: plain(f.q), acceptedAnswer: { "@type": "Answer", text: plain(f.a) } })),
  };
}

/** Blog › post, for search results (SEO audit, 2026-10-25). */
function breadcrumbJsonLd(post: BlogPost) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Blog", item: "https://podway.io/blog" },
      { "@type": "ListItem", position: 2, name: post.title, item: `https://podway.io/blog/${post.slug}` },
    ],
  };
}

/** The post's one next step as a compact block: after the answer (top) and again at the end (owner + GTM, 2026-12-06). */
function NextStepBlock({ slug, step, position }: { slug: string; step: NextStep; position: "top" | "bottom" }) {
  return (
    <aside className={styles.next} aria-label="Next step" data-testid={`next-step-${position}`}>
      <div className={styles.nextRow}>
        <div>
          <strong>{step.title}</strong>
          <span className={styles.nextText}>{step.text}</span>
        </div>
        <span className={styles.ctaActions}>
          <NextStepLink slug={slug} href={step.href} position={position} className={landing.primaryCta}>
            {step.label}
          </NextStepLink>
          {position === "bottom" && step.alt && (
            <NextStepLink slug={slug} href={step.alt.href} position={position} className={landing.secondaryCta}>
              {step.alt.label}
            </NextStepLink>
          )}
        </span>
      </div>
      {step.offer && (
        <p className={styles.nextNote}>
          {FREE_OFFER} You bring your Claude plan.
        </p>
      )}
    </aside>
  );
}

const WORDS_PER_MINUTE = 230;

export default async function BlogPostPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const post = getPost(slug);
  if (!post) notFound();
  const extraLd = [howToJsonLd(post), faqJsonLd(post)].filter(Boolean);
  const fmt = (d: string) => new Date(d).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
  const words = plain(post.body).split(/\s+/).filter(Boolean).length;
  const headings = [...bodyHeadings(post.body), ...(post.faqs?.length ? [{ id: "faq", text: "FAQ" }] : [])];
  const step = nextStepFor(post);
  const more = getAllPosts().filter((p) => p.slug !== post.slug).slice(0, 3);

  return (
    // suppressHydrationWarning: the inline script may set data-theme="dark" before React hydrates.
    <main className={`${landing.landing} ${styles.page}`} data-landing-root suppressHydrationWarning>
      <script dangerouslySetInnerHTML={{ __html: LANDING_THEME_SCRIPT }} />
      {extraLd.map((ld, i) => (
        <script key={i} type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(ld).replace(/</g, "\\u003c") }} />
      ))}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(articleJsonLd(post)).replace(/</g, "\\u003c"),
        }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(breadcrumbJsonLd(post)).replace(/</g, "\\u003c"),
        }}
      />
      <BlogHeader />
      <div className={styles.grid}>
        <div className={styles.main}>
          <Link href="/blog" className={styles.back}>
            ← Blog
          </Link>
          <h1 className={styles.title}>{post.title}</h1>
          <p className={styles.meta}>
            {BLOG_BYLINE.name}, {BLOG_BYLINE.role} ·{" "}
            <time dateTime={post.updated ?? post.date}>{post.updated ? `Updated ${fmt(post.updated)}` : fmt(post.date)}</time> ·{" "}
            {Math.ceil(words / WORDS_PER_MINUTE)} min read
          </p>
          {post.stats?.length ? (
            <dl className={styles.stats} aria-label="Key numbers">
              {post.stats.slice(0, 4).map((s) => (
                <div key={s.label}>
                  <dt>{s.value}</dt>
                  <dd>{s.label}</dd>
                </div>
              ))}
            </dl>
          ) : null}
          {post.testedOn && <p className={styles.tested}>{post.testedOn}</p>}
          <BlogBody body={post.body} insert={step.noTop ? undefined : { before: step.before, node: <NextStepBlock slug={post.slug} step={step} position="top" /> }} />
          {post.faqs?.length ? (
            <section className={styles.prose}>
              <h2 id="faq">FAQ</h2>
              {post.faqs.map((f) => (
                <div key={f.q}>
                  <h3><Inline text={f.q} /></h3>
                  <p><Inline text={f.a} /></p>
                </div>
              ))}
            </section>
          ) : null}
          <NextStepBlock slug={post.slug} step={step} position="bottom" />
          {/* Every post leads somewhere (SEO audit, 2026-10-25): the product page and the other posts. */}
          {more.length ? (
            <nav aria-label="More posts" className={styles.more}>
              <span className={styles.label}>More posts</span>
              {more.map((p) => (
                <Link key={p.slug} href={`/blog/${p.slug}`}>
                  {p.title}
                </Link>
              ))}
            </nav>
          ) : null}
        </div>
        <aside className={styles.rail} data-testid="blog-rail">
          {headings.length ? <OnThisPage headings={headings} /> : null}
          <NextStepLink slug={post.slug} href={step.href} position="rail" className={`${landing.primaryCta} ${styles.railCta}`}>
            {step.label}
          </NextStepLink>
        </aside>
      </div>
      <LandingFooter className={`${landing.shell} ${landing.footer}`} wordmarkClassName={landing.wordmark} />
    </main>
  );
}
