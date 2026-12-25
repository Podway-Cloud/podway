/**
 * Pod compute tiers — the size ladder, anchored to RAM. The launch/resize picker offers these
 * presets. CPU and RAM are RESERVED per pod (CPU is a burstable ceiling, overcommitted); disk is a
 * grow-only quota — a pod resized DOWN keeps its larger disk, so a pod is stored as (size, diskGb)
 * where diskGb may exceed the size's own disk. Each size also carries its flat monthly price (cloud;
 * self-host ignores it). See docs/strategy/pricing-model.md.
 *
 * The ladder is RAM-anchored with disk at 6 GB per GB of RAM (owner decision 2026-09-25, matching the
 * server rule pods = usable_NVMe / 24). Measured 2026-09-27: a fresh pod's home uses ~1 GB, the busiest
 * pod 27 GB. Sizes: mini 1 · s 2 · m 4 · l 8 · xl 16 GB.
 */

export type PodSize = "mini" | "s" | "m" | "l" | "xl";

export interface PodResources {
  cpus: number;
  memoryGb: number;
  diskGb: number;
}

export interface PodTier extends PodResources {
  label: string;
  /** Flat price per month in USD (cloud edition). */
  monthlyUsd: number;
}

export const POD_TIERS: Record<PodSize, PodTier> = {
  mini: { label: "Mini", cpus: 1, memoryGb: 1, diskGb: 6, monthlyUsd: 4 },
  s: { label: "Small", cpus: 2, memoryGb: 2, diskGb: 12, monthlyUsd: 7 },
  m: { label: "Medium", cpus: 2, memoryGb: 4, diskGb: 24, monthlyUsd: 12 },
  l: { label: "Large", cpus: 4, memoryGb: 8, diskGb: 48, monthlyUsd: 22 },
  xl: { label: "XL", cpus: 6, memoryGb: 16, diskGb: 96, monthlyUsd: 42 },
};

export const POD_SIZES: PodSize[] = ["mini", "s", "m", "l", "xl"];

/** The default size that runs the prebuilt stack (Next build + in-pod Postgres). Mini/Small are too
 * small for that, so the default is Medium. Also the backfill value for a legacy row missing a size. */
export const DEFAULT_POD_SIZE: PodSize = "m";

/** Flat monthly price (USD) for a size — cloud only. */
export function priceForSize(size: PodSize): number {
  return POD_TIERS[size].monthlyUsd;
}

/** Flat rate a SUSPENDED pod bills, any size (its disk is archived off the box). */
export const SUSPENDED_USD = 1;

/**
 * The one-time signup credit granted once a card is on file (cents). This is the SINGLE source of
 * truth for the "$15 free" figure — both the control-plane grant (`SIGNUP_CREDIT_CENTS` re-exported
 * from billing) and the customer-facing dollar figure (`SIGNUP_CREDIT_USD` in the web pricing
 * catalog) derive from it, so the advertised amount and the amount actually granted can never drift.
 */
export const SIGNUP_CREDIT_CENTS = 1500;

/**
 * Per-account RAM budget (GB) — the pre-billing abuse limit that replaced the old "slot" budget
 * (size-based-pod-pricing). A running pod counts its size's RAM against it; a SUSPENDED pod frees it.
 * Default 16 GB (≈ four Mediums, or one XL); `PODWAY_ACCOUNT_RAM_GB` overrides it without a deploy.
 * Read server-side only — the client receives the cap as a prop.
 */
export const ACCOUNT_RAM_GB =
  Number(typeof process !== "undefined" ? process.env?.PODWAY_ACCOUNT_RAM_GB : undefined) || 16;

/** Campaign-lead pass (owner, 2026-10-07): a no-card account whose first-touch ref starts with this may
 * run ONE Small (2 GB) instead of one Mini — and it is free in alpha like the Mini (2026-10-08: those
 * leads were emailed "free while we're in alpha"). ponytail: the ref comes from a public link, so anyone
 * who types ?ref=email-… gets it too — owner accepted; switch to a verified lead list if abused. */
export const LEAD_REF_PREFIX = "email-";
/** selfh.st paid-reader tiles (owner, 2026-10-08): same one free Small in alpha as the email leads. */
export const LEAD_REF_PREFIXES = [LEAD_REF_PREFIX, "selfhst-tile-"];
export const LEAD_RAM_GB = 2;

/** Free-pod offers (owner, 2026-10-08), claimed by visiting /start?ref=<key> while fewer than `cap`
 * accounts hold that offer (user.free_offer). The account's ONE biggest pod up to `ramGb` is never
 * billed — with or without a card, for the life of the account; other pods follow the normal rules.
 * It may be suspended after 60 idle days. ponytail: the key is a public link; the cap bounds abuse. */
export interface FreePodOffer {
  ramGb: number;
  cap: number;
  label: string;
}
export const FREE_POD_OFFERS: Record<string, FreePodOffer> = {
  // Support restore (owner, 2026-12-13): a post-card-cutoff account that wrote to support gets its free
  // Small back WITHOUT a card. Set by hand (user.free_offer), never claimed from a link. Exempt from the
  // cutoff in freePodNeedsCard.
  "support-restored": { ramGb: 2, cap: 10000, label: "Free pod · restored by support" },
  "selfhst-insider": { ramGb: 2, cap: 100, label: "Free for life · selfh.st insider" },
  "noted-jeremy": { ramGb: 4, cap: 100, label: "Free pod · Noted.lol partner" },
  "selfhst-ethan": { ramGb: 4, cap: 100, label: "Free pod · selfh.st partner" },
  // Creator deal (owner, 2026-10-12): the creator's own Medium is free + 30% of revenue from their ref.
  // cap 1 = only the FIRST account on the link (the creator, who signs up first) gets the free pod;
  // their viewers keep the ref (for the revenue share) but get the normal free Mini.
  "creator-evan": { ramGb: 4, cap: 1, label: "Free pod · Podway creator" },
  "creator-mike": { ramGb: 4, cap: 1, label: "Free pod · Podway creator" },
  "creator-rajeev": { ramGb: 4, cap: 1, label: "Free pod · Podway creator" },
  // First partner (owner, 2026-10-14): the claude-code-telegram maintainer tests podway before adding a
  // "Deploy on Podway" section — a free Medium for the first account on his link.
  "partner-claude-code-telegram": { ramGb: 4, cap: 1, label: "Free pod · Podway partner" },
  // 18 more creators (owner, 2026-10-15; keys from the podway GTM pod): same deal as creator-evan.
  ...Object.fromEntries(
    [
      "creator-ronnie",
      "creator-hyperautomation",
      "creator-hafiz",
      "creator-robert",
      "creator-krzysztof",
      "creator-luca",
      "creator-inam",
      "creator-searls",
      "creator-wmedia",
      "creator-homelabhaven",
      "creator-automatewithmarc",
      "creator-devdigest",
      "creator-tristen",
      "creator-smartlife",
      "creator-cleberg",
      "creator-rsgm",
      "creator-brennan",
      "creator-phunky",
      // 5 creators (owner, 2026-12-13; GTM outreach): same deal, and no card step (freePodNeedsCard).
      "creator-webshanks",
      "creator-pimylifeup",
      "creator-mervin",
      "creator-tonyteachestech",
      "creator-kunaal",
      // 5 YouTubers (owner, 2026-12-25; GTM outreach): same deal.
      "creator-bartslodyczka",
      "creator-lukebyrne",
      "creator-meticsmedia",
      "creator-atharva",
      "creator-fazt",
    ].map((k) => [k, { ramGb: 4, cap: 1, label: "Free pod · Podway creator" }]),
  ),
};

/** The free-pod size (GB) an account's claimed offer grants; 0 for none / an unknown key. */
export function offerRamGb(offer: string | null | undefined): number {
  return (offer && Object.hasOwn(FREE_POD_OFFERS, offer) ? FREE_POD_OFFERS[offer]!.ramGb : 0);
}

/** The early-access free pod's size. The public offer (owner, 2026-11-23) is worded from it, ONE way:
 * "During early access, one Small pod is free." (apps/web/lib/free-offer.ts). */
export const EARLY_ACCESS_FREE_SIZE: PodSize = "s";

/**
 * Grandfathered free pod (owner, 2026-10-12): an account created during early access keeps ONE free pod
 * for life — a Small (create-wizard-v1, owner 2026-10-18; was a Mini) — even after it adds a card and pays for
 * more. Early access ends when PODWAY_EARLY_ACCESS_ENDED_AT (ISO date) is set; accounts created before it
 * stay grandfathered. Server-side only.
 */
export function earlyAccessFreeGb(_ref: string | null | undefined, createdAt: Date | null | undefined): number {
  if (!createdAt) return 0;
  const raw = typeof process !== "undefined" ? process.env?.PODWAY_EARLY_ACCESS_ENDED_AT : undefined;
  const ended = raw ? Date.parse(raw) : NaN;
  if (!Number.isNaN(ended) && createdAt.getTime() >= ended) return 0;
  return POD_TIERS[EARLY_ACCESS_FREE_SIZE].memoryGb;
}

/** The free pod's size (GB) an account gets for life: the bigger of its claimed offer and early access. */
export function freePodGb(u: { ref?: string | null; offer?: string | null; createdAt?: Date | null }): number {
  return Math.max(offerRamGb(u.offer), earlyAccessFreeGb(u.ref, u.createdAt));
}

/**
 * The free pod needs a card (owner, 2026-12-13): an account created at or after
 * PODWAY_FREE_POD_NEEDS_CARD_FROM (ISO date) can run nothing without a card on file — its free pod
 * (freePodGb) is still free once the card is there. Unset = the old no-card budget. Server-side only.
 * The "support-restored" offer and creator-* offers are exempt (their free pod runs with no card).
 */
export function freePodNeedsCard(createdAt: Date | null | undefined, offer?: string | null): boolean {
  // Creator links skip the card step too (owner, 2026-12-13): the first account on a creator-* link.
  if (offer === "support-restored" || offer?.startsWith("creator-")) return false;
  const raw = typeof process !== "undefined" ? process.env?.PODWAY_FREE_POD_NEEDS_CARD_FROM : undefined;
  const from = raw ? Date.parse(raw) : NaN;
  return !Number.isNaN(from) && !!createdAt && createdAt.getTime() >= from;
}

/** The no-card RAM budget (GB) for an account with this first-touch ref (+ any claimed offer's free pod)
 * — what it may run, and what it runs for free. One rule for the launch gate (web) and billing (dunning).
 * 0 for an account created after the card cutoff (freePodNeedsCard); a signed-out visitor passes `new Date()`. */
export function noCardRamGb(
  ref: string | null | undefined,
  offerGb = 0,
  createdAt?: Date | null,
  offer?: string | null,
): number {
  if (freePodNeedsCard(createdAt, offer)) return 0;
  const lead = LEAD_REF_PREFIXES.some((p) => ref?.startsWith(p));
  return Math.max(ACCOUNT_RAM_GB, lead ? LEAD_RAM_GB : 0, offerGb);
}

/** The RAM budget for an account WITH a card on file. A carded user pays per pod beyond their free
 * credit, so they must not be hard-blocked at the free budget — but a generous ceiling still guards
 * against a runaway bill from a mistake. Override with PODWAY_CARDED_RAM_GB. */
export const CARDED_RAM_GB =
  Number(typeof process !== "undefined" ? process.env?.PODWAY_CARDED_RAM_GB : undefined) || 64;

/** RAM (GB) a pod of this size reserves — the unit the account budget is spent in. */
export function ramGbForSize(size: PodSize): number {
  return POD_TIERS[size].memoryGb;
}

export function isPodSize(x: unknown): x is PodSize {
  return x === "mini" || x === "s" || x === "m" || x === "l" || x === "xl";
}

/** The larger of two sizes by the mini→xl order. Used to floor a launch to an env's minimum size. */
export function maxSize(a: PodSize, b: PodSize): PodSize {
  return POD_SIZES.indexOf(a) >= POD_SIZES.indexOf(b) ? a : b;
}

/** Is `size` at least `floor` in the mini→xl order? */
export function sizeAtLeast(size: PodSize, floor: PodSize): boolean {
  return POD_SIZES.indexOf(size) >= POD_SIZES.indexOf(floor);
}

/**
 * Resolve a stored (size, diskGb) to the concrete resources a provider needs.
 * diskGb is passed through (it's the high-water mark and may be larger than the
 * size's default); CPU/RAM come from the size preset.
 */
export function resolveResources(size: PodSize, diskGb: number): PodResources {
  const t = POD_TIERS[size];
  return { cpus: t.cpus, memoryGb: t.memoryGb, diskGb: Math.max(diskGb, t.diskGb) };
}

/**
 * Swap reserved for a pod, in GB = min(RAM, 4). Mirrors the per-pod swapfile in
 * `scripts/incus/provision-pod-base.sh` (`podway-swap`, size = min(pod RAM, 4GiB)). The provider
 * provisions this ON TOP of the disk quota so the swapfile does not eat the user's advertised disk —
 * a pod of tier T gets a volume of `diskGb + swapReserveGb`, leaving `diskGb` usable
 * (swap-on-top-of-disk-quota). Cloud/Incus only; a self-host Docker pod leaves swap to the host.
 */
export function swapReserveGb(memoryGb: number): number {
  return Math.min(memoryGb, 4);
}

/** Human label for a stored (size, diskGb): the tier name, plus a disk note when
 * the pod kept a larger disk than its current size implies (a resize-down). */
export function labelForPod(size: PodSize, diskGb: number): string {
  const t = POD_TIERS[size];
  return diskGb > t.diskGb ? `${t.label} · ${diskGb} GB disk` : t.label;
}
