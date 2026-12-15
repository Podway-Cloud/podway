import type { Metadata } from "next";
import { redirect } from "next/navigation";
import BusinessLanding, { BUSINESS_FAQS } from "./business-landing";
import LandingExperimentExposure from "@/app/landing-experiment-client";
import { editionOss, getCurrentUser } from "@/lib/session";
import { FREE_OFFER_SHORT } from "@/lib/free-offer";

export const dynamic = "force-dynamic";

const url = "https://podway.io/business";
const title = "Hire an AI that works while you sleep";
const socialTitle = `Podway: ${title}`;
const description =
  `Give Claude its own always-on computer in the cloud: a schedule, memory, tools. It chases invoices, replies to leads and writes the Monday report while you sleep. $4 a month for the computer, on your own Claude plan. ${FREE_OFFER_SHORT}.`;

export const metadata: Metadata = {
  title: { absolute: socialTitle },
  description,
  alternates: { canonical: url },
  openGraph: {
    title: socialTitle,
    description,
    url,
    siteName: "Podway",
    type: "website",
    images: [{ url: "/opengraph-image.png", width: 1200, height: 630, alt: "Podway" }],
  },
  twitter: {
    card: "summary_large_image",
    title: socialTitle,
    description,
    images: [{ url: "/twitter-image.png", alt: "Podway" }],
  },
};

export default async function BusinessPage() {
  if (editionOss()) redirect("/dashboard");
  const user = await getCurrentUser();
  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "WebPage", "@id": url, url, name: socialTitle, description },
      {
        "@type": "FAQPage",
        mainEntity: BUSINESS_FAQS.map((f) => ({
          "@type": "Question",
          name: f.q,
          acceptedAnswer: { "@type": "Answer", text: f.a },
        })),
      },
    ],
  };
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }}
      />
      {/* A direct visit counts as a business exposure (middleware tags the visitor). */}
      <LandingExperimentExposure variant="business" />
      <BusinessLanding user={user} />
    </>
  );
}
