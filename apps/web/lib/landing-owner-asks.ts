// Real owner requests for /business (landing-agreement spec). Client-safe: data only.

/** Goes straight to creating a pod. `ref` says which button sent the visitor. */
export const startHref = (ref: string) => `/start?app=byo-project&ref=${ref}`;

export interface OwnerAsk {
  id: string;
  who: string;
  /** Word for word from a public job post, checked on the page 2026-11-01. "…" joins lines of one post. */
  quote: string;
  /** The same request in the owner's voice: the box's placeholder, and the text "Use this" puts in the box. */
  ask: string;
}

/**
 * Shown without links on purpose: many of these pages name the company or the owner, and job posts
 * expire. The growth pod keeps the source of each one. These posts ask for a person, not for AI, so the
 * page must not say owners asked AI for them. No patient, legal-client or tax-client work here: we do not
 * claim those duties.
 */
export const OWNER_ASKS: OwnerAsk[] = [
  {
    id: "permits",
    who: "A home builder",
    quote: "We want someone who can receive a project address, scope of work, and completed construction plans, then independently determine what is required to obtain the necessary permits.",
    ask: "Given an address and plans, tell me which permits I need.",
  },
  {
    id: "contract-deadlines",
    who: "A real estate team",
    quote: "Build the deadline calendar from the executed contract, using the dates and the counting rules that contract states.",
    ask: "Build my deadline calendar from each signed contract.",
  },
  {
    id: "vendor-overbilling",
    who: "A property manager, 300 units",
    quote: "Review all vendor invoices against approved scopes of work and identify overbilling, duplicate charges, and unauthorized scope expansion prior to owner billing",
    ask: "Check vendor invoices against approved scope before owners get billed.",
  },
  {
    id: "report-discrepancies",
    who: "A home services business",
    quote: "Investigate discrepancies instead of simply forwarding a spreadsheet to the owner.",
    ask: "Investigate report discrepancies before the numbers reach me.",
  },
  {
    id: "delivery-payouts",
    who: "A bookkeeper for restaurants",
    quote: "Reconcile DoorDash, Uber Eats, Grubhub, and similar platforms, separating gross sales, commissions, adjustments, and payouts.",
    ask: "Split delivery app payouts into sales, commissions, adjustments and deposits.",
  },
  {
    id: "grants",
    who: "A community nonprofit",
    quote: "Verify opportunities through funders’ official websites. … Prepare short summaries explaining eligibility, funding amounts, deadlines, and program fit.",
    ask: "Find grants we qualify for and summarize eligibility, amounts and deadlines.",
  },
  {
    id: "commissions",
    who: "An insurance agency",
    quote: "Reconcile insurance carrier commission statements and payments. … Identify and resolve missing or incorrect commissions.",
    ask: "Catch missing or wrong commissions on my carrier statements.",
  },
  {
    id: "inspection-reports",
    who: "A home inspector",
    quote: "Review inspection notes, photos, videos, and information provided by the home inspector … Complete all assigned reports within 24 hours of receiving the inspection information",
    ask: "Turn my inspection notes and photos into a finished report.",
  },
  {
    id: "profit-per-ad",
    who: "An online store company",
    quote: "Pull ad metrics and Shopify orders daily and calculate real profit per product and per ad",
    ask: "Show me real profit per product and per ad, every day.",
  },
];

/** Extra placeholder text: owners' public posts, in our words (those authors are not quoted or linked). */
const MORE_ASKS = [
  "Read these 40 invoices: is the new vendor actually cheaper?",
  "Match supplier invoices to my POs and flag every mismatch.",
  "Compare my supplier price sheet to my price book, flag the odd ones.",
];

export const PLACEHOLDER_ASKS = [...OWNER_ASKS.map((a) => a.ask), ...MORE_ASKS];
