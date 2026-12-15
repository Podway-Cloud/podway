import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { editionOss } from "@/lib/session";
import { COMPARE_BEAM as page } from "@/lib/compare-beam";
import { CompareArticle } from "../compare-article";

const url = `/compare/${page.slug}`;

export const metadata: Metadata = {
  title: page.metaTitle,
  description: page.description,
  alternates: { canonical: url },
  openGraph: { title: page.metaTitle, description: page.description, type: "article", url, siteName: "Podway", images: ["/opengraph-image.png"] },
  twitter: { card: "summary_large_image", title: page.metaTitle, description: page.description, images: ["/twitter-image.png"] },
};

/** A competitor comparison (GTM final text, owner-approved 2026-12-06). */
export default function CompareBeamPage() {
  // Cloud marketing only, like /host (edition-parity): self-host has no hosting offer to compare.
  if (editionOss()) notFound();
  return <CompareArticle page={page} body={page.body} />;
}
