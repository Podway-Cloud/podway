/**
 * Billing — Stripe integration (Phase 2, size-based-pod-pricing). Slice 2a: the per-owner Stripe
 * customer + card-on-file (SetupIntent). Subscriptions (2b), credit/referral (2c), and webhooks (2d)
 * build on this. Cloud only; every entry point no-ops when Stripe isn't configured.
 *
 * The Stripe SECRET key never leaves the server. The PUBLISHABLE key (STRIPE_PUB_KEY) is safe for the
 * browser and is handed to the client by a server component, so the card form can talk to Stripe
 * directly (the card number never touches our servers).
 */
import Stripe from "stripe";
import { randomUUID } from "node:crypto";
import { billingAccounts, creditGrants, user, podEvents, eq, and, isNull, desc, sql, type Database } from "@podway/db";
import { POD_TIERS, SUSPENDED_USD, SIGNUP_CREDIT_CENTS, freePodGb, ramGbForSize, type PodSize } from "@podway/shared";

/**
 * The signup credit granted once a card is on file (cents). Advertised as ~$15. The value now lives
 * in `@podway/shared` so the customer-facing `SIGNUP_CREDIT_USD` (web pricing catalog) derives from
 * the SAME number — re-exported here so existing `@podway/control-plane` consumers are unchanged.
 */
export { SIGNUP_CREDIT_CENTS };

/** Referral credit each side gets ($10). Referred: on card-add. Referrer: on the referred account's
 * first real payment, once that account is ~30 days old. */
export const REFERRAL_CENTS = 1000;
/** removeCard refuses the only card while the account has pods (owner, 2026-12-14). */
export const ONLY_CARD_ERROR = "This is your only card. Add another card first, or delete your pods.";
const REFERRAL_MATURITY_MS = 30 * 24 * 60 * 60 * 1000;

let _stripe: Stripe | null = null;

/**
 * Live mode is EXPLICIT and off by default: the LIVE keys are used ONLY when `STRIPE_LIVE_MODE=1`
 * (set on prod). Otherwise the TEST keys are used. This guarantees a dev/test box NEVER charges real
 * cards by accident, even if the live keys are present in its environment.
 */
export function stripeLiveMode(): boolean {
  return process.env.STRIPE_LIVE_MODE === "1";
}

/**
 * Mock-charges mode (owner, 2026-12-14: Stripe account disabled pending verification). ONE switch,
 * `PODWAY_BILLING_MOCK_CHARGES=1`, default OFF. While on, nothing that would take money reaches Stripe
 * (syncSubscription logs + records the would-be monthly charge instead) and the non-payment safety net
 * treats every account as paid (no grace clock, no reminder email, no suspend). Saving a card
 * (SetupIntent) and credit grants are unaffected. Turn off once Stripe is verified.
 */
export function billingMockCharges(): boolean {
  return process.env.PODWAY_BILLING_MOCK_CHARGES === "1";
}

/** The active secret key (server-only): live in live mode, else test. */
function stripeSecretKey(): string | undefined {
  return stripeLiveMode() ? process.env.STRIPE_LIVE_SECRET_KEY : process.env.STRIPE_SECRET_KEY;
}

/** The active PUBLISHABLE key (safe for the browser): live in live mode, else test. */
export function stripePublishableKey(): string | undefined {
  return stripeLiveMode() ? process.env.STRIPE_LIVE_PUB_KEY : process.env.STRIPE_PUB_KEY;
}

/** True when a Stripe secret key is present for the active mode — gate every billing surface on this. */
export function stripeConfigured(): boolean {
  return Boolean(stripeSecretKey());
}

/** The shared Stripe client (lazy). Throws if unconfigured — callers gate on `stripeConfigured()`. */
export function getStripe(): Stripe {
  const key = stripeSecretKey();
  if (!key) throw new Error("Stripe secret key is not set for the active mode");
  if (!_stripe) _stripe = new Stripe(key);
  return _stripe;
}

export interface BillingAccount {
  ownerId: string;
  stripeCustomerId: string | null;
  creditCents: number;
  hasCard: boolean;
  /** When the owner pressed "Tell me when cards work", else null/absent. */
  cardWaitAt?: Date | null;
}

const EMPTY = (ownerId: string): BillingAccount => ({
  ownerId,
  stripeCustomerId: null,
  creditCents: 0,
  hasCard: false,
});

/** A Stripe error meaning the referenced object doesn't exist in the CURRENT mode — most commonly a
 * customer/subscription id created in TEST mode used after the LIVE flip (`No such customer`). */
function isResourceMissing(e: unknown): boolean {
  const err = e as { code?: string; message?: string };
  if (err?.code === "resource_missing") return true;
  return /no such (customer|subscription|payment_method|invoice)/i.test(String(err?.message ?? ""));
}

export class BillingService {
  /**
   * `stripeClient` is an OPTIONAL injected Stripe client — production leaves it undefined and uses
   * the shared lazy `getStripe()` (unchanged behavior). Tests inject a fake so the Stripe-facing
   * methods can be exercised without real keys or network. Never used to reach LIVE Stripe.
   */
  constructor(
    private readonly db: Database,
    private readonly stripeClient?: Stripe,
  ) {}

  /**
   * Optional hook, wired by the gateway to the non-payment safety net: called with the ownerId when
   * an invoice payment fails, so the dunning grace clock can start immediately rather than waiting
   * for the next daily sweep. Best-effort — a throw here must not fail the webhook.
   */
  onPaymentFailed?: (ownerId: string) => Promise<void>;

  /** The Stripe client for this instance: the injected one (tests) or the shared lazy singleton. */
  private stripe(): Stripe {
    return this.stripeClient ?? getStripe();
  }

  /** The owner's billing row, or an empty default (never null) — the UI reads it directly. */
  async getAccount(ownerId: string): Promise<BillingAccount> {
    const rows = await this.db.select().from(billingAccounts).where(eq(billingAccounts.ownerId, ownerId));
    const r = rows[0];
    if (!r) return EMPTY(ownerId);
    return {
      ownerId: r.ownerId,
      stripeCustomerId: r.stripeCustomerId ?? null,
      creditCents: r.creditCents,
      hasCard: r.hasCard,
      cardWaitAt: r.cardWaitAt,
    };
  }

  /**
   * The owner's Stripe customer id, creating the customer (and the billing row) on first need.
   * Idempotent: a second call returns the same id. `email` seeds the Stripe customer for receipts.
   */
  async ensureCustomer(ownerId: string, email?: string): Promise<string> {
    const existing = await this.getAccount(ownerId);
    let recreated = false;
    if (existing.stripeCustomerId) {
      // Verify it still exists in the CURRENT Stripe mode. A customer created in TEST mode is
      // `No such customer` after the LIVE flip — forget it and create a fresh one in this mode.
      try {
        const c = await this.stripe().customers.retrieve(existing.stripeCustomerId);
        if (!("deleted" in c && c.deleted)) return existing.stripeCustomerId;
      } catch (e) {
        // Only a genuinely-missing customer (resource_missing) should churn the id. Any other error
        // (a transient Stripe hiccup) → keep using the stored id rather than orphan a live customer.
        if (!isResourceMissing(e)) return existing.stripeCustomerId;
      }
      await this.forgetStaleCustomer(ownerId);
      recreated = true;
    }

    const customer = await this.stripe().customers.create({
      email: email ?? (await this.emailFor(ownerId)),
      metadata: { ownerId },
    });
    const now = new Date();
    await this.db
      .insert(billingAccounts)
      .values({ ownerId, stripeCustomerId: customer.id, createdAt: now, updatedAt: now })
      .onConflictDoUpdate({
        target: billingAccounts.ownerId,
        set: { stripeCustomerId: customer.id, updatedAt: now },
      });
    // If this REPLACED a stale customer (test→live cutover), the ledger credit was pushed to the OLD
    // customer, so the fresh one starts at $0 — re-apply the account's granted credit onto it. Guarded
    // to the re-creation path so a first-time grant (grantCredit pushes the balance itself) is never
    // doubled.
    if (recreated) await this.reapplyLedgerCredit(ownerId, customer.id).catch(() => undefined);
    return customer.id;
  }

  /** Push the account's total granted ledger credit onto `customerId`'s Stripe balance. Used only
   * when a customer was RE-CREATED (test→live), so a fresh customer inherits the credit the owner
   * already earned rather than starting at $0. */
  private async reapplyLedgerCredit(ownerId: string, customerId: string): Promise<void> {
    const rows = await this.db
      .select({ cents: creditGrants.cents })
      .from(creditGrants)
      .where(eq(creditGrants.ownerId, ownerId));
    const total = rows.reduce((s, r) => s + r.cents, 0);
    if (total > 0) {
      await this.stripe().customers.createBalanceTransaction(customerId, {
        amount: -total, // negative = credit toward future invoices
        currency: "usd",
        description: "Podway credit re-applied after customer re-creation",
      });
    }
  }

  /** Drop a stale Stripe customer link (e.g. a TEST-mode id after the LIVE flip): null the stored id
   * and clear the has-card mirror, so the account reads as "no customer" and the next add-card
   * creates a fresh customer in the current mode. */
  private async forgetStaleCustomer(ownerId: string): Promise<void> {
    await this.db
      .update(billingAccounts)
      .set({ stripeCustomerId: null, hasCard: false, updatedAt: new Date() })
      .where(eq(billingAccounts.ownerId, ownerId));
  }

  /**
   * A SetupIntent so the browser's Stripe Elements can save a card WITHOUT the number touching our
   * servers. Returns the client secret (for Elements) and the customer id. Ensures the customer first.
   */
  private async emailFor(ownerId: string): Promise<string | undefined> {
    const rows = await this.db.select({ email: user.email }).from(user).where(eq(user.id, ownerId));
    return rows[0]?.email;
  }

  async createSetupIntent(ownerId: string, email?: string): Promise<{ clientSecret: string; customerId: string }> {
    const customerId = await this.ensureCustomer(ownerId, email);
    const intent = await this.stripe().setupIntents.create({
      customer: customerId,
      payment_method_types: ["card"],
      usage: "off_session", // we charge the saved card later, unattended (monthly)
    });
    if (!intent.client_secret) throw new Error("Stripe returned no client secret for the SetupIntent");
    return { clientSecret: intent.client_secret, customerId };
  }

  /**
   * Mark whether the owner has a usable default card, mirrored from Stripe for quick UI reads. Called
   * after a card is saved (2a) and, later, from the webhook that confirms it (2d).
   */
  async setHasCard(ownerId: string, hasCard: boolean): Promise<void> {
    const now = new Date();
    await this.db
      .insert(billingAccounts)
      .values({ ownerId, hasCard, createdAt: now, updatedAt: now })
      .onConflictDoUpdate({ target: billingAccounts.ownerId, set: { hasCard, updatedAt: now } });
  }

  /** "Tell me when cards work": the first ask keeps its time and what it wanted; a repeat changes nothing. */
  async askCardsWork(ownerId: string, wanted: string): Promise<void> {
    const now = new Date();
    await this.db
      .insert(billingAccounts)
      .values({ ownerId, cardWaitAt: now, cardWaitFor: wanted, createdAt: now, updatedAt: now })
      .onConflictDoUpdate({
        target: billingAccounts.ownerId,
        set: { cardWaitAt: now, cardWaitFor: wanted, updatedAt: now },
        setWhere: isNull(billingAccounts.cardWaitAt),
      });
  }

  // ---- 2c: credit ledger ------------------------------------------------------------------------

  /**
   * Grant credit ONCE per (owner, reason): record it in our ledger, bump the mirror balance, and push
   * it to Stripe's customer balance (negative = credit, auto-applied to the owner's invoices). The
   * unique (owner, reason) index makes this idempotent — a repeat call is a no-op. Returns whether a
   * NEW grant happened. Requires a Stripe customer (created here if missing).
   */
  async grantCredit(ownerId: string, cents: number, reason: string): Promise<boolean> {
    if (!stripeConfigured() || cents <= 0) return false;
    // Claim the grant first; the unique index rejects a duplicate reason → already granted.
    const inserted = await this.db
      .insert(creditGrants)
      .values({ id: randomUUID(), ownerId, cents, reason })
      .onConflictDoNothing()
      .returning({ id: creditGrants.id });
    if (inserted.length === 0) return false; // already granted for this reason

    const customerId = await this.ensureCustomer(ownerId);
    await this.stripe().customers.createBalanceTransaction(customerId, {
      amount: -cents, // negative = credit toward future invoices
      currency: "usd",
      description: `Podway credit: ${reason}`,
    });
    await this.db
      .update(billingAccounts)
      .set({ creditCents: sql`${billingAccounts.creditCents} + ${cents}`, updatedAt: new Date() })
      .where(eq(billingAccounts.ownerId, ownerId));
    return true;
  }

  /** The one-time signup credit — granted when the owner first puts a card on file. */
  async grantSignupCredit(ownerId: string): Promise<boolean> {
    return this.grantCredit(ownerId, SIGNUP_CREDIT_CENTS, "signup");
  }

  // ---- referral --------------------------------------------------------------------------------
  // A referral link is `…/start?ref=<referrerUserId>`; the existing first-touch `user.ref` captures it
  // at signup. So the referrer is derived: this account's `ref`, when it names a DIFFERENT real user.

  private async userMeta(ownerId: string): Promise<{ ref: string | null; createdAt: Date } | null> {
    const rows = await this.db
      .select({ ref: user.ref, createdAt: user.createdAt })
      .from(user)
      .where(eq(user.id, ownerId));
    return rows[0] ?? null;
  }

  /** The account that referred `ownerId`, if their `?ref` names a different real user — else null. */
  async referrerOf(ownerId: string): Promise<string | null> {
    const me = await this.userMeta(ownerId);
    const ref = me?.ref?.trim();
    if (!ref || ref === ownerId) return null;
    const rows = await this.db.select({ id: user.id }).from(user).where(eq(user.id, ref));
    return rows[0]?.id ?? null;
  }

  /** On card-add: if this account was referred, grant the REFERRED side its $10 (idempotent). The
   * referrer's $10 waits for the referred account's first real payment at maturity (see handleEvent). */
  async grantReferralReferred(ownerId: string): Promise<boolean> {
    const referrer = await this.referrerOf(ownerId);
    if (!referrer) return false;
    return this.grantCredit(ownerId, REFERRAL_CENTS, "referral_referred");
  }

  /** Pay the referrer $10 once the referred account has actually paid AND is ~30 days old. Idempotent
   * per (referrer, referred). Called from the invoice.paid webhook. */
  private async maybePayReferrer(referredOwnerId: string): Promise<void> {
    const referrer = await this.referrerOf(referredOwnerId);
    if (!referrer) return;
    const me = await this.userMeta(referredOwnerId);
    if (!me) return;
    if (Date.now() - me.createdAt.getTime() < REFERRAL_MATURITY_MS) return; // not mature yet
    await this.grantCredit(referrer, REFERRAL_CENTS, `referral_referrer:${referredOwnerId}`);
  }

  // ---- 2d: webhooks + invoices ------------------------------------------------------------------

  /** Which owner a Stripe customer belongs to (via our billing row), or null. */
  private async ownerByCustomer(customerId: string): Promise<string | null> {
    const rows = await this.db
      .select({ ownerId: billingAccounts.ownerId })
      .from(billingAccounts)
      .where(eq(billingAccounts.stripeCustomerId, customerId));
    return rows[0]?.ownerId ?? null;
  }

  /** Verify a raw webhook body against its `stripe-signature` header. Throws on a bad/forged signature.
   * `secret` is the endpoint's signing secret (STRIPE_WEBHOOK_SECRET; passed so tests can inject one). */
  verifyEvent(rawBody: string | Buffer, signature: string, secret = process.env.STRIPE_WEBHOOK_SECRET): Stripe.Event {
    if (!secret) throw new Error("STRIPE_WEBHOOK_SECRET is not set");
    return this.stripe().webhooks.constructEvent(rawBody, signature, secret);
  }

  /**
   * Apply a VERIFIED Stripe event to our state. Idempotent + tolerant of unknown types (Stripe sends
   * many). Today it makes card-on-file authoritative (backing 2a's optimistic flag) and clears it if a
   * card detaches. Subscription/invoice events are acknowledged; the referral payout will hook
   * `invoice.paid` here in the referral slice.
   */
  async handleEvent(event: Stripe.Event): Promise<{ handled: string }> {
    const customerIdOf = (obj: unknown): string | null => {
      const c = (obj as { customer?: unknown }).customer;
      return typeof c === "string" ? c : null;
    };
    switch (event.type) {
      case "payment_method.attached":
      case "setup_intent.succeeded": {
        const cust = customerIdOf(event.data.object);
        const owner = cust ? await this.ownerByCustomer(cust) : null;
        if (owner) await this.setHasCard(owner, true);
        return { handled: event.type };
      }
      case "payment_method.detached": {
        // The object here carries no customer; best-effort — a later attach re-sets it. No-op for now.
        return { handled: "payment_method.detached (noop)" };
      }
      case "invoice.paid": {
        // A referred account actually paid → pay their referrer $10 once mature (~30 days). Idempotent.
        const cust = customerIdOf(event.data.object);
        const amountPaid = (event.data.object as { amount_paid?: number }).amount_paid ?? 0;
        const owner = cust ? await this.ownerByCustomer(cust) : null;
        if (owner && amountPaid > 0) await this.maybePayReferrer(owner);
        return { handled: "invoice.paid" };
      }
      case "invoice.payment_failed": {
        // The saved card was charged and declined. Kick the non-payment safety net so the dunning
        // grace clock starts now (the daily sweep would otherwise catch it within a day). Best-effort.
        const cust = customerIdOf(event.data.object);
        const owner = cust ? await this.ownerByCustomer(cust) : null;
        if (owner && this.onPaymentFailed) await this.onPaymentFailed(owner).catch(() => undefined);
        return { handled: "invoice.payment_failed" };
      }
      default:
        return { handled: `ignored:${event.type}` };
    }
  }

  /** The owner's recent invoices for the billing page. Empty when there's no Stripe customer yet.
   * Exposes BOTH `amountDueCents` and `amountPaidCents` — the UI shows what was actually PAID (the
   * amount after any credit was applied), not the pre-credit amount due. */
  async listInvoices(
    ownerId: string,
    limit = 12,
  ): Promise<
    {
      id: string;
      number: string | null;
      amountCents: number;
      amountDueCents: number;
      amountPaidCents: number;
      status: string;
      created: number;
      url: string | null;
    }[]
  > {
    if (!stripeConfigured()) return [];
    const acct = await this.getAccount(ownerId);
    if (!acct.stripeCustomerId) return [];
    try {
      const list = await this.stripe().invoices.list({ customer: acct.stripeCustomerId, limit });
      return list.data.map((inv) => ({
        id: inv.id ?? "",
        number: inv.number ?? null,
        // `amountCents` kept for back-compat (== amount_due); prefer amountPaidCents for display.
        amountCents: inv.amount_due,
        amountDueCents: inv.amount_due,
        amountPaidCents: inv.amount_paid,
        status: inv.status ?? "unknown",
        created: inv.created,
        url: inv.hosted_invoice_url ?? null,
      }));
    } catch (e) {
      // A stale customer (e.g. a TEST id after the LIVE flip) must not crash the billing page. Forget
      // it so the account reads fresh and the next add-card creates a live customer; show no invoices.
      if (isResourceMissing(e)) await this.forgetStaleCustomer(ownerId).catch(() => undefined);
      return [];
    }
  }

  /**
   * True when the owner has a Stripe invoice Stripe could not collect — `open`, `past_due`, or
   * `uncollectible`. This is the "card payment failed" signal for the non-payment safety net. No
   * customer / Stripe not configured → false (nothing owed there). Guarded: a Stripe hiccup → false.
   */
  async hasOpenInvoice(ownerId: string): Promise<boolean> {
    if (!stripeConfigured()) return false;
    const acct = await this.getAccount(ownerId);
    if (!acct.stripeCustomerId) return false;
    try {
      const open = await this.stripe().invoices.list({
        customer: acct.stripeCustomerId,
        status: "open",
        limit: 1,
      });
      if (open.data.length > 0) return true;
      const overdue = await this.stripe().invoices.list({
        customer: acct.stripeCustomerId,
        status: "uncollectible",
        limit: 1,
      });
      return overdue.data.length > 0;
    } catch {
      return false;
    }
  }

  // ---- billing page reads (card, credit history, referral status, next charge) -----------------

  /** The card brand/last4/expiry for the owner's DEFAULT payment method, or null when there's no
   * Stripe customer or no card on file. Reads Stripe (never creates a customer). Guarded — a Stripe
   * hiccup returns null (the UI shows the "no card" state) rather than throwing. */
  async getPaymentMethod(
    ownerId: string,
  ): Promise<{ brand: string; last4: string; expMonth: number; expYear: number } | null> {
    if (!stripeConfigured()) return null;
    const acct = await this.getAccount(ownerId);
    if (!acct.stripeCustomerId) return null;
    try {
      const stripe = this.stripe();
      // Prefer the customer's invoice-settings default PM; fall back to the first saved card.
      const customer = await stripe.customers.retrieve(acct.stripeCustomerId);
      let pmId: string | null = null;
      if (customer && !("deleted" in customer && customer.deleted)) {
        const dflt = (customer as Stripe.Customer).invoice_settings?.default_payment_method;
        pmId = typeof dflt === "string" ? dflt : (dflt?.id ?? null);
      }
      if (!pmId) {
        const list = await stripe.paymentMethods.list({ customer: acct.stripeCustomerId, type: "card", limit: 1 });
        pmId = list.data[0]?.id ?? null;
      }
      if (!pmId) return null;
      const pm = await stripe.paymentMethods.retrieve(pmId);
      const card = pm.card;
      if (!card) return null;
      return { brand: card.brand, last4: card.last4, expMonth: card.exp_month, expYear: card.exp_year };
    } catch {
      return null;
    }
  }

  /** Detach the owner's card. With no pods (`opts.hasPods` false) every saved card goes and the has-card
   * mirror clears. With pods (owner, 2026-12-14) the account must keep a card: the only card is refused
   * (ONLY_CARD_ERROR), and with several only the shown one (the default, else the first) is removed and the
   * next becomes the default. No-op when Stripe is off or there's no customer. */
  async detachPaymentMethod(ownerId: string, opts: { hasPods?: boolean } = {}): Promise<void> {
    if (!stripeConfigured()) return;
    const acct = await this.getAccount(ownerId);
    if (!acct.stripeCustomerId) return;
    const stripe = this.stripe();
    const list = await stripe.paymentMethods.list({ customer: acct.stripeCustomerId, type: "card", limit: 100 });
    if (opts.hasPods) {
      if (list.data.length <= 1) throw new Error(ONLY_CARD_ERROR);
      const customer = await stripe.customers.retrieve(acct.stripeCustomerId);
      const dflt = (customer as Stripe.Customer).invoice_settings?.default_payment_method;
      const dfltId = typeof dflt === "string" ? dflt : (dflt?.id ?? null);
      const gone = list.data.find((pm) => pm.id === dfltId) ?? list.data[0];
      await stripe.paymentMethods.detach(gone.id);
      const next = list.data.find((pm) => pm.id !== gone.id)!;
      if (gone.id === dfltId) {
        await stripe.customers.update(acct.stripeCustomerId, { invoice_settings: { default_payment_method: next.id } });
      }
      return;
    }
    for (const pm of list.data) {
      await stripe.paymentMethods.detach(pm.id).catch(() => undefined);
    }
    await this.setHasCard(ownerId, false);
  }

  /** The owner's credit-grant history (signup + referral), newest first — read straight from our
   * ledger table (no Stripe call). Always safe to call. */
  async listCreditGrants(
    ownerId: string,
  ): Promise<{ id: string; cents: number; reason: string; created: number }[]> {
    const rows = await this.db
      .select({ id: creditGrants.id, cents: creditGrants.cents, reason: creditGrants.reason, createdAt: creditGrants.createdAt })
      .from(creditGrants)
      .where(eq(creditGrants.ownerId, ownerId))
      .orderBy(desc(creditGrants.createdAt));
    return rows.map((r) => ({ id: r.id, cents: r.cents, reason: r.reason, created: Math.floor(r.createdAt.getTime() / 1000) }));
  }

  /** Referral status for the owner's Referral tab: how many accounts they've referred (`joined`),
   * how many referrer payouts have matured/paid (`earned`, with the summed cents), and the rest still
   * pending (`pending`). Pure DB reads — the referred count comes from `user.ref`, the earned payouts
   * from our own `credit_grants` ledger (reason `referral_referrer:<id>`). */
  async getReferralStatus(
    ownerId: string,
  ): Promise<{ joined: number; pending: number; earned: number; earnedCents: number }> {
    // Accounts this owner referred: their `user.ref` names this owner (excluding a self-ref).
    const referred = await this.db
      .select({ id: user.id })
      .from(user)
      .where(and(eq(user.ref, ownerId), sql`${user.id} <> ${ownerId}`));
    const joined = referred.length;
    // Matured referrer payouts we actually received (idempotent per referred account).
    const grants = await this.db
      .select({ cents: creditGrants.cents, reason: creditGrants.reason })
      .from(creditGrants)
      .where(eq(creditGrants.ownerId, ownerId));
    const payouts = grants.filter((g) => g.reason.startsWith("referral_referrer:"));
    const earned = payouts.length;
    const earnedCents = payouts.reduce((s, g) => s + g.cents, 0);
    const pending = Math.max(0, joined - earned);
    return { joined, pending, earned, earnedCents };
  }

  /** When the owner's next charge lands (unix seconds), read from their live Stripe subscription's
   * current period end — or null when there's no customer/subscription or Stripe is off. Best-effort
   * and defensive about where Stripe keeps `current_period_end` across API versions (subscription
   * top-level vs. subscription item); returns null rather than throwing. */
  async getNextChargeDate(ownerId: string): Promise<number | null> {
    if (!stripeConfigured()) return null;
    const acct = await this.getAccount(ownerId);
    if (!acct.stripeCustomerId) return null;
    try {
      const subs = await this.stripe().subscriptions.list({ customer: acct.stripeCustomerId, status: "all", limit: 1 });
      const sub = subs.data.find((s) => s.status !== "canceled" && s.status !== "incomplete_expired");
      if (!sub) return null;
      const topLevel = (sub as unknown as { current_period_end?: number }).current_period_end;
      if (typeof topLevel === "number") return topLevel;
      const itemEnd = (sub.items?.data?.[0] as unknown as { current_period_end?: number } | undefined)?.current_period_end;
      return typeof itemEnd === "number" ? itemEnd : null;
    } catch {
      return null;
    }
  }

  // ---- 2b: subscriptions (reconcile pod lifecycle → Stripe) --------------------------------------

  /**
   * Reconcile the owner's Stripe subscription to their CURRENT pods (idempotent). Each billable pod is
   * one subscription item at its price (running → size price, suspended → the flat $1 price), tagged
   * with the podId in metadata so we can diff Stripe items ↔ pods with no extra DB columns. Called
   * best-effort after any lifecycle change; a missed call self-heals on the next. Skips entirely when
   * Stripe is off or the owner has no card (can't charge) — so nothing is billed prematurely.
   */
  async syncSubscription(
    ownerId: string,
    pods: { podId: string; size: PodSize; status: string }[],
  ): Promise<{ skipped?: string; subscriptionId?: string; items?: number }> {
    if (!stripeConfigured()) return { skipped: "stripe-off" };
    const acct = await this.getAccount(ownerId);
    if (!acct.hasCard) return { skipped: "no-card" }; // never create a charge before a card is on file

    // Desired: podId → price key. error/gone/destroyed pods are not billable.
    const desiredKeys = new Map<string, PodSize | "suspended">();
    const [meta] = await this.db
      .select({ offer: user.freeOffer, ref: user.ref, createdAt: user.createdAt })
      .from(user)
      .where(eq(user.id, ownerId));
    const freePod = accountFreePodId(pods, meta ?? {});
    for (const p of pods) {
      if (!billablePodStatus(p.status) || p.podId === freePod) continue;
      desiredKeys.set(p.podId, p.status === "suspended" ? "suspended" : p.size);
    }

    if (billingMockCharges()) {
      // No Stripe call at all: log what WOULD be billed monthly. Deliberately not a pod event — this runs
      // on every lifecycle change and pod events are the owner's visible activity feed.
      const cents = [...desiredKeys.values()].reduce((n, k) => n + (k === "suspended" ? SUSPENDED_USD : POD_TIERS[k].monthlyUsd) * 100, 0);
      console.log("billing_mock_charge", JSON.stringify({ ownerId, monthlyCents: cents, pods: Object.fromEntries(desiredKeys) }));
      return { skipped: "mock-charges", items: desiredKeys.size };
    }

    const stripe = this.stripe();
    const customerId = await this.ensureCustomer(ownerId);
    const prices = await this.ensurePrices();
    const desired = new Map([...desiredKeys].map(([podId, k]) => [podId, prices.get(k)!]));

    // Current subscription for this customer (we keep at most one).
    const subs = await stripe.subscriptions.list({ customer: customerId, status: "all", limit: 1 });
    let sub = subs.data.find((s) => s.status !== "canceled" && s.status !== "incomplete_expired");

    if (desired.size === 0) {
      if (sub) await stripe.subscriptions.cancel(sub.id);
      return { subscriptionId: sub?.id, items: 0 };
    }

    if (!sub) {
      const created = await stripe.subscriptions.create({
        customer: customerId,
        items: [...desired].map(([podId, price]) => ({ price, quantity: 1, metadata: { podId } })),
        payment_behavior: "allow_incomplete",
        proration_behavior: "create_prorations",
      });
      for (const it of created.items?.data ?? []) {
        if (it.metadata?.podId) await this.recordBillingItem(ownerId, it.metadata.podId, it.id);
      }
      return { subscriptionId: created.id, items: desired.size };
    }

    // Diff existing items (keyed by metadata.podId) against desired.
    const byPod = new Map<string, Stripe.SubscriptionItem>();
    for (const it of sub.items.data) {
      const pid = it.metadata?.podId;
      if (pid) byPod.set(pid, it);
    }
    for (const [podId, price] of desired) {
      const existing = byPod.get(podId);
      if (!existing) {
        const item = await stripe.subscriptionItems.create({ subscription: sub.id, price, quantity: 1, metadata: { podId } });
        await this.recordBillingItem(ownerId, podId, item.id);
      } else if (existing.price.id !== price) {
        await stripe.subscriptionItems.update(existing.id, { price, proration_behavior: "create_prorations" });
      }
    }
    for (const [podId, it] of byPod) {
      if (!desired.has(podId)) {
        // Removing the last item would error — cancel the whole subscription instead.
        if (sub.items.data.length === 1) await stripe.subscriptions.cancel(sub.id);
        else await stripe.subscriptionItems.del(it.id, { proration_behavior: "create_prorations" });
      }
    }
    return { subscriptionId: sub.id, items: desired.size };
  }

  /** Remember which Stripe subscription item bills which pod (a pod event, kept after the pod is
   * deleted). Stripe invoice lines carry only the item id, and a removed item can no longer be fetched,
   * so this is how revenue is attributed per app. Best-effort: never fails billing. */
  private async recordBillingItem(ownerId: string, podId: string, itemId: string): Promise<void> {
    await this.db
      .insert(podEvents)
      .values({ id: randomUUID(), podId, ownerId, type: "billing_item", meta: { subscriptionItem: itemId } })
      .catch(() => undefined);
  }

  /**
   * Paid invoice lines in [from, to), for the per-app revenue report: each subscription-item line with the
   * CASH it brought in — the line's share of what the invoice actually collected (credit balance applied
   * to an invoice is not cash). Also returns item→pod from the live subscriptions (for items created before
   * billing_item events existed). Stripe off → empty.
   */
  async paidLinesBetween(from: Date, to: Date): Promise<{ lines: { item: string; cashCents: number }[]; itemPods: Map<string, string> }> {
    if (!stripeConfigured()) return { lines: [], itemPods: new Map() };
    const stripe = this.stripe();
    const created = { gte: Math.floor(from.getTime() / 1000), lt: Math.floor(to.getTime() / 1000) };
    const invoices = await stripe.invoices.list({ status: "paid", created, limit: 100 }).autoPagingToArray({ limit: 10_000 });
    const lines: { item: string; cashCents: number }[] = [];
    for (const inv of invoices) {
      const ratio = inv.total > 0 ? inv.amount_paid / inv.total : 0;
      for (const l of inv.lines.data) {
        const item = l.parent?.subscription_item_details?.subscription_item;
        if (item) lines.push({ item, cashCents: Math.round(l.amount * ratio) });
      }
    }
    const itemPods = new Map<string, string>();
    const subs = await stripe.subscriptions.list({ status: "all", limit: 100 }).autoPagingToArray({ limit: 10_000 });
    for (const s of subs) for (const it of s.items.data) if (it.metadata?.podId) itemPods.set(it.id, it.metadata.podId);
    return { lines, itemPods };
  }

  /** Stable lookup key for a size's monthly price. */
  private priceKey(size: PodSize | "suspended"): string {
    return `podway_${size}_monthly_v1`;
  }

  private _prices: Map<string, string> | null = null;

  /**
   * Ensure a recurring monthly Stripe Price exists for every size + the suspended rate, keyed by a
   * stable lookup_key so this is idempotent (fetch-or-create). Amounts come from POD_TIERS. Cached
   * per process. Returns key ("mini"|"s"|…|"suspended") → priceId.
   */
  async ensurePrices(): Promise<Map<string, string>> {
    if (this._prices) return this._prices;
    const stripe = this.stripe();
    const wanted: { key: string; lookup: string; label: string; cents: number }[] = [];
    for (const size of Object.keys(POD_TIERS) as PodSize[]) {
      wanted.push({
        key: size,
        lookup: this.priceKey(size),
        label: `Podway pod — ${POD_TIERS[size].label}`,
        cents: POD_TIERS[size].monthlyUsd * 100,
      });
    }
    wanted.push({ key: "suspended", lookup: this.priceKey("suspended"), label: "Podway pod — suspended", cents: SUSPENDED_USD * 100 });

    const out = new Map<string, string>();
    const existing = await stripe.prices.list({ lookup_keys: wanted.map((w) => w.lookup), limit: 100 });
    const byLookup = new Map(existing.data.map((p) => [p.lookup_key ?? "", p.id]));
    for (const w of wanted) {
      const have = byLookup.get(w.lookup);
      if (have) {
        out.set(w.key, have);
        continue;
      }
      const price = await stripe.prices.create({
        currency: "usd",
        unit_amount: w.cents,
        recurring: { interval: "month" },
        lookup_key: w.lookup,
        product_data: { name: w.label },
      });
      out.set(w.key, price.id);
    }
    this._prices = out;
    return out;
  }
}

/** A free-pod offer's free pod: the biggest pod that fits `maxGb` (a Small beats a Mini), first one on a
 * tie. Null when none fits (or maxGb is 0 — no offer). */
/** Pod statuses Stripe bills: error/gone/destroyed pods are not billable. */
export const billablePodStatus = (s: string) => s !== "error" && s !== "gone" && s !== "destroyed" && s !== "destroying";

/** The account's one free pod — what syncSubscription leaves off the bill and the billing page shows as Free.
 * Free-pod offer (selfh.st insider, partners): one pod up to the offer's size; and the grandfathered
 * early-access pod (shared/tiers.ts freePodGb): free for life, card or not. */
export function accountFreePodId(
  pods: { podId: string; size: PodSize; status: string }[],
  meta: { ref?: string | null; offer?: string | null; createdAt?: Date | null },
): string | null {
  return freePodId(pods.filter((p) => billablePodStatus(p.status)), freePodGb(meta));
}

export function freePodId(pods: { podId: string; size: PodSize }[], maxGb: number): string | null {
  let best: { podId: string; gb: number } | null = null;
  for (const p of pods) {
    const gb = ramGbForSize(p.size);
    if (gb <= maxGb && (!best || gb > best.gb)) best = { podId: p.podId, gb };
  }
  return best?.podId ?? null;
}
