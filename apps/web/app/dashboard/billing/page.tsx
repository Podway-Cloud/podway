import { notFound } from "next/navigation";
import { getPodService } from "@/lib/pod-service";
import { editionOss, requireUser } from "@/lib/session";
import DashboardPage from "@/components/dashboard-page";
import BillingView, { type PodLine } from "@/components/billing-view";
import {
  getBillingSummary,
  getInvoices,
  getPaymentMethod,
  getCreditGrants,
  getReferralStatus,
  getNextChargeDate,
} from "@/lib/billing-actions";
import { SIGNUP_CREDIT_USD } from "@/lib/pricing-catalog";
import { billingLines } from "@/lib/billing-lines";
import { accountMeta } from "@/lib/attribution";

export const dynamic = "force-dynamic";
export const metadata = { title: "Billing" };

/**
 * Billing — a TABBED page (Overview · Invoices · Payment method · Referral). This server component
 * fetches the real state (the owner's pods priced by size, plus the Stripe reads when configured)
 * and hands it to the client `BillingView`. Every tab degrades to a "coming soon" placeholder when
 * Stripe isn't configured (`getBillingSummary()` → null). Cloud-only — self-host has no per-pod
 * billing, so we `notFound()` in OSS.
 */
export default async function BillingPage() {
  if (editionOss()) notFound();
  const user = await requireUser();
  const pods = await getPodService().listPods(user.id);

  const lines: PodLine[] = billingLines(pods, await accountMeta(user.id));
  const monthlyTotal = lines.reduce((s, l) => s + l.usd, 0);

  // Real billing state when Stripe is configured; null falls back to the pre-billing placeholders.
  const billing = await getBillingSummary();
  const enabled = billing !== null;
  const [invoices, card, grants, referral, nextChargeAt] = enabled
    ? await Promise.all([getInvoices(), getPaymentMethod(), getCreditGrants(), getReferralStatus(), getNextChargeDate()])
    : [[], null, [], { joined: 0, pending: 0, earned: 0, earnedCents: 0 }, null];

  return (
    <DashboardPage title="Billing">
      <BillingView
        enabled={enabled}
        hasCard={billing?.hasCard ?? false}
        cardsPaused={billing?.cardsPaused ?? null}
        creditCents={billing?.creditCents ?? 0}
        signupCreditUsd={SIGNUP_CREDIT_USD}
        lines={lines}
        monthlyTotal={monthlyTotal}
        invoices={invoices}
        card={card}
        grants={grants}
        referral={referral}
        nextChargeAt={nextChargeAt}
        referralCode={user.id}
      />
    </DashboardPage>
  );
}
