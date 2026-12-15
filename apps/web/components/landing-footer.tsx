import * as React from "react";
import Link from "next/link";
import styles from "./landing-footer.module.css";

export default function LandingFooter({
  className,
  wordmarkClassName,
}: {
  className: string;
  wordmarkClassName: string;
}) {
  return (
    <footer className={className}>
      <span className={wordmarkClassName}><span>pod</span>way</span>
      <nav className={styles.links} aria-label="Docs, blog, legal and support">
        <Link href="/docs">Docs</Link>
        <Link href="/agent-computer">Claude Code 24/7</Link>
        <Link href="/blog">Blog</Link>
        <Link href="/privacy">Privacy</Link>
        <Link href="/terms">Terms</Link>
        <Link href="/cookies">Cookies</Link>
        <a href="mailto:support@podway.io">Support</a>
      </nav>
      <span className={styles.meta}>podway.io · © {new Date().getFullYear()}</span>
    </footer>
  );
}
