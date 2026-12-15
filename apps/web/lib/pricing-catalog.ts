/**
 * Customer-facing PRICING catalog for the marketing/billing surfaces. Since the tier remap
 * (size-based-pod-pricing), the numbers DERIVE from `@podway/shared` `POD_TIERS` — one source of
 * truth for size + price — and this file only adds display metadata (blurb, tag) and the marketing
 * copy (signup credit). Cloud only; self-host has no per-pod price.
 */
import { POD_TIERS, POD_SIZES, SUSPENDED_USD, SIGNUP_CREDIT_CENTS, type PodSize } from "@podway/shared/tiers";

export type { PodSize };
export { SUSPENDED_USD };

export interface PricingTier {
  id: PodSize;
  name: string;
  ramGb: number;
  vcpu: number;
  diskGb: number;
  monthlyUsd: number;
  blurb: string;
  /** "default" = pre-selected / most popular; "light" = not for heavy builds. */
  tag?: "default" | "light";
}

/** Signup credit granted once a card is on file (advertised figure). DERIVED from the single
 * source of truth (`SIGNUP_CREDIT_CENTS` in `@podway/shared`) so the advertised dollars and the
 * cents actually granted by the control-plane can never drift apart. */
export const SIGNUP_CREDIT_USD = SIGNUP_CREDIT_CENTS / 100;

const META: Record<PodSize, { blurb: string; tag?: "default" | "light" }> = {
  mini: { tag: "light", blurb: "Bots, static sites, small scripts." },
  s: { tag: "default", blurb: "Light apps and prototypes." },
  m: { blurb: "Full-stack apps with a database." },
  l: { blurb: "Production apps and heavier builds." },
  xl: { blurb: "Heavy compute and lots of data." },
};

export const PRICING_TIERS: PricingTier[] = POD_SIZES.map((id) => {
  const t = POD_TIERS[id];
  return {
    id,
    name: t.label,
    ramGb: t.memoryGb,
    vcpu: t.cpus,
    diskGb: t.diskGb,
    monthlyUsd: t.monthlyUsd,
    blurb: META[id].blurb,
    tag: META[id].tag,
  };
});

/** Everything every pod includes, regardless of size. */
export const INCLUDED_FEATURES = [
  "Always-on, 24/7 — no sleeping",
  "The coding agent, prewired",
  "Continue from desktop, mobile, or web",
  "Custom domains + automatic HTTPS",
  "Persistent disk",
  "Nightly backups, restored on request",
  "Unlimited bandwidth",
];

/** Price a running pod by its RAM (GB), via the tier table. Null if no tier matches. */
export function priceForRamGb(ramGb: number): number | null {
  return PRICING_TIERS.find((t) => t.ramGb === ramGb)?.monthlyUsd ?? null;
}

export function tierForRamGb(ramGb: number): PricingTier | null {
  return PRICING_TIERS.find((t) => t.ramGb === ramGb) ?? null;
}

/** The create page's free line (launch-configure); app cards (owner, 2026-12-13: just "Free", no card wording on public pages). App cards on the landing and in the
 * catalog print these exact words, so a card never says "From $7/mo" for a pod the next page offers free
 * (QA F02). */
export const FREE_POD_LABEL = "Free";

/** The create page's line for a no-card account after the card cutoff (shared/tiers.ts freePodNeedsCard). */
export const CARD_FOR_FREE_POD = "Add a card to start your free pod";
/** …and the line under it. True as written: other sizes and more pods ARE billed, so it says "your free pod". */
export const CARD_FOR_FREE_POD_NOTE = "It verifies your account. We won't charge it for your free pod.";

/** Format a whole-dollar monthly price. */
export function fmtUsd(n: number): string {
  return `$${n}`;
}
