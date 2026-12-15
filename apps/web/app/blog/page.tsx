import type { Metadata } from "next";
import Link from "next/link";
import LandingFooter from "@/components/landing-footer";
import styles from "@/components/blog.module.css";
import { getAllPosts } from "@/lib/blog";
import landing from "../landing-agent.module.css";
import { LANDING_THEME_SCRIPT } from "../landing-theme";
import BlogHeader from "./blog-header";

export const metadata: Metadata = {
  title: "Blog",
  description:
    "Notes on running coding agents in the cloud — persistent workspaces, reaching your agent from anywhere, and getting more out of the subscription you already pay for.",
  alternates: { canonical: "/blog" },
  openGraph: { title: "Blog", url: "/blog", siteName: "Podway", type: "website", images: ["/opengraph-image.png"] },
};

export default function BlogIndex() {
  const posts = getAllPosts();
  return (
    // suppressHydrationWarning: the inline script may set data-theme="dark" before React hydrates.
    <main className={`${landing.landing} ${styles.page}`} data-landing-root suppressHydrationWarning>
      <script dangerouslySetInnerHTML={{ __html: LANDING_THEME_SCRIPT }} />
      <BlogHeader />
      <div className={styles.index}>
        <h1 className={styles.title}>Blog</h1>
        <p className={styles.lede}>Notes on running coding agents in the cloud.</p>
        <ul className={styles.list}>
          {posts.map((post) => (
            <li key={post.slug}>
              <Link href={`/blog/${post.slug}`}>
                <time dateTime={post.date}>
                  {new Date(post.date).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" })}
                </time>
                <h2>{post.title}</h2>
                <p>{post.description}</p>
              </Link>
            </li>
          ))}
        </ul>
      </div>
      <LandingFooter className={`${landing.shell} ${landing.footer}`} wordmarkClassName={landing.wordmark} />
    </main>
  );
}
