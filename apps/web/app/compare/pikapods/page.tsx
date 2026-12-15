import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { editionOss } from "@/lib/session";
import { HIDDEN_APPS } from "@/lib/app-catalog";
import { COMPARE_PIKAPODS as page } from "@/lib/compare-pikapods";
import { listEnvironments } from "@/lib/environments";
import { CompareArticle } from "../compare-article";

const url = `/compare/${page.slug}`;

export const metadata: Metadata = {
  title: page.metaTitle,
  description: page.description,
  alternates: { canonical: url },
  openGraph: { title: page.metaTitle, description: page.description, type: "article", url, siteName: "Podway", images: ["/opengraph-image.png"] },
  twitter: { card: "summary_large_image", title: page.metaTitle, description: page.description, images: ["/twitter-image.png"] },
};

/** A competitor comparison (GTM v2, owner-approved 2026-12-03). */
export default async function ComparePikapodsPage() {
  // Cloud marketing only, like /host (edition-parity): self-host has no hosting offer to compare.
  if (editionOss()) notFound();
  // The same catalog the create page and the home page count (HIDDEN apps are not offered).
  const catalog = (await listEnvironments()).filter((e) => e.kind === "app" && !HIDDEN_APPS.has(e.name));
  return <CompareArticle page={page} body={page.body({ apps: catalog.length, smallApps: catalog.filter((e) => e.minSize === "s").length })} />;
}
