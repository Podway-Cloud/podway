import "server-only";

import { ACCOUNT_RAM_GB, CARDED_RAM_GB, noCardRamGb, offerRamGb } from "@podway/shared/tiers";
import { isAdmin } from "./access-rules";
import { editionOss } from "./session";
import { getBillingService, getPodService } from "./pod-service";
import { stripeConfigured } from "@podway/control-plane";
import { accountMeta } from "./attribution";

export const ACCOUNT_CHECK_FAILED = "We couldn't check your account; try again in a minute.";

/**
 * The account's pod-RAM budget (GB) — the ceiling on total running-pod RAM.
 *
 * - Admins and self-host are unbounded.
 * - A user WITH a card on file gets the higher carded budget: they pay per pod beyond their free
 *   credit, so the free-tier budget must not hard-block them (velsa: "current users should be able to
 *   create a pod when they have credit"). A generous ceiling still guards against a runaway bill.
 * - Everyone else gets the free-tier budget.
 */
export async function accountRamCapGb(userId: string, email: string): Promise<number> {
  if (isAdmin(email) || editionOss()) return Infinity;
  // E2E ONLY: the suite lifts the budget for everyone (one user launches many pods), so ONE dedicated
  // account keeps a real budget to exercise the gate in a browser. "email=GB"; inert without test login.
  const [tightEmail, tightGb] = (process.env.PODWAY_E2E_TIGHT_RAM ?? "").split("=");
  if (process.env.PODWAY_TEST_LOGIN === "1" && tightEmail && email === tightEmail) return Number(tightGb);
  if (!stripeConfigured()) return ACCOUNT_RAM_GB; // billing off → only the free budget exists
  const hasCard = await getBillingService()
    .getAccount(userId)
    .then((a) => a.hasCard || a.creditCents > 0) // credit (e.g. an admin grant) counts like a card
    .catch(() => false);
  if (hasCard) return CARDED_RAM_GB;
  // Fail CLOSED (owner, 2026-12-13): an unreadable account has no createdAt, which would mean the OLD
  // free budget — a free pod past the card cutoff. Refuse instead; the caller shows a retryable error.
  const m = await accountMeta(userId).catch(() => {
    throw new Error(ACCOUNT_CHECK_FAILED);
  });
  // Lead passes + free-pod offers; 0 for an account created after the card cutoff (shared/tiers.ts).
  return noCardRamGb(m.ref, offerRamGb(m.offer), m.createdAt, m.offer);
}

/** Show "Billing" in the sidebar? Not for a no-card account with no credit (create-wizard-v1: a free-path
 * user sees no money). Such an account can't exceed its free allowance, and the create flow offers "Add a
 * card" the moment they pick something bigger. Billing off ⇒ the page doesn't apply. */
export async function billingNavVisible(userId: string): Promise<boolean> {
  if (editionOss() || !stripeConfigured()) return false;
  const billing = await getBillingService().getAccount(userId).catch(() => null);
  return !billing || billing.hasCard || billing.creditCents > 0;
}

/** One free pod (owner, 2026-10-18): an account with no card and no credit may hold ONE pod, running or
 * suspended. More pods need a card or credit. False when the rule doesn't apply (admin, OSS, billing off). */
export async function freePodTaken(userId: string, email: string): Promise<boolean> {
  if (isAdmin(email) || editionOss() || !stripeConfigured()) return false;
  const billing = await getBillingService().getAccount(userId).catch(() => null);
  if (!billing || billing.hasCard || billing.creditCents > 0) return false;
  const gone = ["error", "gone", "destroyed", "destroying"]; // a failed pod never blocks a retry
  return (await getPodService().listPods(userId)).some((p) => !gone.includes(p.status));
}
