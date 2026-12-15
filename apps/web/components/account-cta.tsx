"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { TrackedLink } from "@/app/landing-examples";

export type AccountCtaState = "signed-out" | "no-pods" | "has-pods";

const SIGNED_IN: Record<Exclude<AccountCtaState, "signed-out">, { label: string; href: string }> = {
  "has-pods": { label: "Open dashboard", href: "/dashboard" },
  "no-pods": { label: "Create your first pod", href: "/dashboard/create" },
};

// One request per page load, however many CTAs the page has.
let pending: Promise<AccountCtaState> | null = null;
function fetchState(): Promise<AccountCtaState> {
  pending ??= fetch("/api/account-cta", { credentials: "same-origin" })
    .then((r) => (r.ok ? r.json() : { state: "signed-out" }))
    .then((j: { state?: AccountCtaState }) => j.state ?? "signed-out")
    .catch(() => "signed-out" as const);
  return pending;
}

/**
 * The marketing CTA on every landing page. Signed out it is the page's own button ("Start free" and its
 * link); signed in it is "Open dashboard", or "Create your first pod" when the visitor has no pod yet.
 * Dynamic pages pass `initial` from the server (no flash, no request). Static pages (/host/*) omit it and
 * ask /api/account-cta after load, so they stay static; a signed-in visitor sees the signed-out label until then.
 */
export default function AccountCta({
  initial,
  signedOut,
  className,
  item,
  after,
}: {
  initial?: AccountCtaState;
  signedOut: { label: string; href: string };
  className?: string;
  /** Landing analytics item; omit for an untracked link (e.g. a nav "Sign in"). */
  item?: string;
  /** Rendered after the label in every state (e.g. an arrow icon). */
  after?: ReactNode;
}) {
  const [state, setState] = useState<AccountCtaState>(initial ?? "signed-out");
  useEffect(() => {
    if (initial === undefined) void fetchState().then(setState);
  }, [initial]);
  const { label, href } = state === "signed-out" ? signedOut : SIGNED_IN[state];
  const children = <>{label}{after}</>;
  return item ? (
    <TrackedLink className={className ?? ""} href={href} eventName="landing_primary_cta" item={item}>
      {children}
    </TrackedLink>
  ) : (
    <Link className={className} href={href}>{children}</Link>
  );
}
