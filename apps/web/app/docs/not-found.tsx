import type { Metadata } from "next";
import Link from "next/link";
import { DocsBody, DocsDescription, DocsPage, DocsTitle } from "fumadocs-ui/page";

export const metadata: Metadata = { title: "Page not found", robots: { index: false } };

/** A missing docs page (QA F06): stays inside the docs layout, so the sidebar and search still work. */
export default function DocsNotFound() {
  return (
    <DocsPage>
      <DocsTitle>Page not found</DocsTitle>
      <DocsDescription>This docs page moved or never existed. The sidebar and search have everything else.</DocsDescription>
      <DocsBody>
        <ul>
          <li><Link href="/docs">Docs home</Link></li>
          <li><Link href="/start?tab=apps">Browse the apps</Link></li>
          <li><Link href="/">Podway home page</Link></li>
        </ul>
      </DocsBody>
    </DocsPage>
  );
}
