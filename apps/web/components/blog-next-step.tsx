"use client";

import type { ReactNode } from "react";
import { track } from "@/lib/track";

export type CtaPosition = "top" | "bottom" | "rail";

/** Where a blog CTA leads, for the event: "start", "agent-computer" or "host" (the first path segment). */
export const ctaTarget = (href: string) => href.split(/[?#]/)[0]!.split("/")[1] ?? "";

/** A blog next-step link that also reports the click (`blog_cta_click`, GTM's event name). A plain <a>, not
 * next/link: a client-side navigation is a fetch, and proxy.ts only stores ?ref= from a real page load, so a
 * <Link> to /agent-computer or /host lost ref=blog-<slug> (their own buttons then stamp their own ref). */
export function NextStepLink({ slug, href, position, className, children }: { slug: string; href: string; position: CtaPosition; className?: string; children: ReactNode }) {
  return (
    <a href={href} className={className} data-cta={position} onClick={() => track("blog_cta_click", { slug, position, target: ctaTarget(href) }, { beacon: true })}>
      {children}
    </a>
  );
}
