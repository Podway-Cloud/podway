import { describe, it, expect, afterEach, vi } from "vitest";

// Match prod: the no-card free budget is ONE Mini (Fly secret PODWAY_ACCOUNT_RAM_GB=1).
vi.hoisted(() => {
  process.env.PODWAY_ACCOUNT_RAM_GB = "1";
});
import { createTestDb, user, billingDelinquencies, eq, type Database } from "@podway/db";
import { DunningService, DUNNING_GRACE_DAYS, type DunningEmailInfo } from "../src/dunning.js";
import type { BillingService } from "../src/billing.js";
import type { PodService } from "../src/service.js";
import type { PodRecord } from "../src/types.js";

/**
 * The non-payment safety net's rule + clock. Real test DB for the delinquency rows; fakes for
 * BillingService (getAccount / hasOpenInvoice) and PodService (list / suspend / resume), so these
 * exercise the eligibility rule and the grace-day transitions in isolation. The hard constraint —
 * only a delinquent account's OWN pods are suspended — is checked directly.
 */

let close: (() => Promise<void>) | null = null;
afterEach(async () => {
  if (close) await close();
  close = null;
});

async function freshDb(): Promise<Database> {
  const { db, close: c } = await createTestDb();
  close = c;
  return db;
}

async function seedUser(db: Database, id: string) {
  await db.insert(user).values({ id, name: id, email: `${id}@example.com` });
}

/** A minimal pod record — only the fields the dunning code reads. */
function pod(id: string, ownerId: string, size: string, status = "running"): PodRecord {
  return { id, ownerId, size, status, nonpaymentSuspendedAt: null } as unknown as PodRecord;
}

/** A fake BillingService: fixed account + open-invoice flag per owner. */
function fakeBilling(accounts: Record<string, { creditCents: number; hasCard: boolean; openInvoice?: boolean }>): BillingService {
  return {
    getAccount: async (ownerId: string) => ({
      ownerId,
      stripeCustomerId: null,
      creditCents: accounts[ownerId]?.creditCents ?? 0,
      hasCard: accounts[ownerId]?.hasCard ?? false,
    }),
    hasOpenInvoice: async (ownerId: string) => accounts[ownerId]?.openInvoice ?? false,
  } as unknown as BillingService;
}

/** A fake PodService backed by an in-memory pod list that suspend/resume mutate. */
function fakePods(pods: PodRecord[]) {
  const svc = {
    listAllPods: async () => pods,
    suspendForNonpayment: async (id: string) => {
      const p = pods.find((x) => x.id === id);
      if (!p || p.nonpaymentSuspendedAt || p.status === "suspended") return false;
      p.status = "suspended";
      p.nonpaymentSuspendedAt = new Date().toISOString();
      return true;
    },
    resumeFromNonpayment: async (id: string) => {
      const p = pods.find((x) => x.id === id);
      if (!p || !p.nonpaymentSuspendedAt) return false;
      p.status = "waking";
      p.nonpaymentSuspendedAt = null;
      return true;
    },
  };
  return svc as unknown as PodService;
}

const DAY = 24 * 60 * 60 * 1000;

describe("DunningService.evaluateOwner (the rule)", () => {
  it("a carded account with no open invoice is never delinquent, even with low credit", async () => {
    const db = await freshDb();
    const svc = new DunningService(db, fakeBilling({ u1: { creditCents: 0, hasCard: true } }), fakePods([]));
    const r = await svc.evaluateOwner("u1", [pod("p1", "u1", "l")]); // $22 bill, $0 credit
    expect(r.delinquent).toBe(false);
    expect(r.amountDueCents).toBe(2200);
  });

  it("no card + credit below the bill → delinquent", async () => {
    const db = await freshDb();
    const svc = new DunningService(db, fakeBilling({ u1: { creditCents: 1000, hasCard: false } }), fakePods([]));
    const r = await svc.evaluateOwner("u1", [pod("p1", "u1", "l")]); // $22 bill, $10 credit
    expect(r.delinquent).toBe(true);
  });

  it("free alpha Mini: no card, pods within the free RAM budget → never delinquent (owner, 2026-10-08)", async () => {
    const db = await freshDb();
    const svc = new DunningService(db, fakeBilling({ u1: { creditCents: 0, hasCard: false } }), fakePods([]));
    expect((await svc.evaluateOwner("u1", [pod("p1", "u1", "mini")])).delinquent).toBe(false);
    // Above the free budget (a Small, or a second pod) is billed as before.
    expect((await svc.evaluateOwner("u1", [pod("p1", "u1", "s")])).delinquent).toBe(true);
    expect((await svc.evaluateOwner("u1", [pod("p1", "u1", "mini"), pod("p2", "u1", "mini")])).delinquent).toBe(true);
  });

  it("an email-* lead's one Small is free too (they were emailed 'free while in alpha')", async () => {
    const db = await freshDb();
    await db.insert(user).values({ id: "lead", name: "lead", email: "lead@example.com", ref: "email-batch-a" });
    const svc = new DunningService(db, fakeBilling({ lead: { creditCents: 0, hasCard: false } }), fakePods([]));
    expect((await svc.evaluateOwner("lead", [pod("p1", "lead", "s")])).delinquent).toBe(false);
    expect((await svc.evaluateOwner("lead", [pod("p1", "lead", "m")])).delinquent).toBe(true);
  });

  it("selfh.st insider: one Small free for life; only the rest is owed (card or not)", async () => {
    const db = await freshDb();
    await db.insert(user).values({ id: "ins", name: "ins", email: "ins@example.com", freeOffer: "selfhst-insider" });
    const noCard = new DunningService(db, fakeBilling({ ins: { creditCents: 0, hasCard: false } }), fakePods([]));
    expect(await noCard.evaluateOwner("ins", [pod("p1", "ins", "s")])).toMatchObject({ delinquent: false, amountDueCents: 0 });
    // Small + Medium, no card: owes only the Medium ($12), not the Small.
    expect(await noCard.evaluateOwner("ins", [pod("p1", "ins", "s"), pod("p2", "ins", "m")])).toMatchObject({
      delinquent: true,
      amountDueCents: 1200,
    });
    // A selfh.st tile visitor's Small is free in alpha (like the email leads).
    await db.insert(user).values({ id: "tile", name: "t", email: "t@example.com", ref: "selfhst-tile-memos" });
    const tile = new DunningService(db, fakeBilling({ tile: { creditCents: 0, hasCard: false } }), fakePods([]));
    expect((await tile.evaluateOwner("tile", [pod("p1", "tile", "s")])).delinquent).toBe(false);
  });

  it("grandfathered early access: the first Small stays free for life, even with a card; ending early access only affects NEW accounts", async () => {
    const db = await freshDb();
    await db.insert(user).values({ id: "ea", name: "ea", email: "ea@example.com", createdAt: new Date("2026-10-01T00:00:00Z") });
    await db.insert(user).values({ id: "late", name: "late", email: "late@example.com", createdAt: new Date("2027-02-01T00:00:00Z") });
    // Carded, a payment failed, no credit: the free Small is not on the bill — only the Mini ($4) is owed.
    const billing = fakeBilling({ ea: { creditCents: 0, hasCard: true, openInvoice: true }, late: { creditCents: 0, hasCard: true, openInvoice: true } });
    const svc = new DunningService(db, billing, fakePods([]));
    expect(await svc.evaluateOwner("ea", [pod("p1", "ea", "mini"), pod("p2", "ea", "s")])).toMatchObject({ delinquent: true, amountDueCents: 400 });
    vi.stubEnv("PODWAY_EARLY_ACCESS_ENDED_AT", "2027-01-01T00:00:00Z");
    try {
      // Early access ended: the early account keeps its free Small; an account created after pays for both.
      expect((await svc.evaluateOwner("ea", [pod("p1", "ea", "mini"), pod("p2", "ea", "s")])).amountDueCents).toBe(400);
      expect((await svc.evaluateOwner("late", [pod("p1", "late", "mini"), pod("p2", "late", "s")])).amountDueCents).toBe(1100);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("free pod needs a card (PODWAY_FREE_POD_NEEDS_CARD_FROM): a new no-card account has no free budget; with a card its Small is still free", async () => {
    const db = await freshDb();
    await db.insert(user).values({ id: "old", name: "old", email: "old@example.com", createdAt: new Date("2026-12-01T00:00:00Z") });
    await db.insert(user).values({ id: "new", name: "new", email: "new@example.com", createdAt: new Date("2026-12-20T00:00:00Z") });
    vi.stubEnv("PODWAY_FREE_POD_NEEDS_CARD_FROM", "2026-12-13T00:00:00Z");
    try {
      const noCard = new DunningService(db, fakeBilling({ old: { creditCents: 0, hasCard: false }, new: { creditCents: 0, hasCard: false } }), fakePods([]));
      // The no-card budget alone (no early-access pod in play): before the cutoff it covers a Mini…
      vi.stubEnv("PODWAY_EARLY_ACCESS_ENDED_AT", "2026-11-01T00:00:00Z");
      expect((await noCard.evaluateOwner("old", [pod("p1", "old", "mini")])).delinquent).toBe(false);
      // …after it, no card means no budget: the Mini is owed.
      expect((await noCard.evaluateOwner("new", [pod("p1", "new", "mini")])).delinquent).toBe(true);
      vi.stubEnv("PODWAY_EARLY_ACCESS_ENDED_AT", "");
      // With a card on file the free Small is not on the bill.
      const carded = new DunningService(db, fakeBilling({ new: { creditCents: 0, hasCard: true, openInvoice: true } }), fakePods([]));
      expect(await carded.evaluateOwner("new", [pod("p1", "new", "s")])).toMatchObject({ delinquent: false, amountDueCents: 0 });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("no card but credit covers the bill → not delinquent", async () => {
    const db = await freshDb();
    const svc = new DunningService(db, fakeBilling({ u1: { creditCents: 5000, hasCard: false } }), fakePods([]));
    const r = await svc.evaluateOwner("u1", [pod("p1", "u1", "l")]); // $22 bill, $50 credit
    expect(r.delinquent).toBe(false);
  });

  it("carded but a payment failed (open invoice) + credit below the bill → delinquent", async () => {
    const db = await freshDb();
    const svc = new DunningService(db, fakeBilling({ u1: { creditCents: 0, hasCard: true, openInvoice: true } }), fakePods([]));
    const r = await svc.evaluateOwner("u1", [pod("p1", "u1", "m")]);
    expect(r.delinquent).toBe(true);
  });

  it("no billable pods → never delinquent (nothing owed)", async () => {
    const db = await freshDb();
    const svc = new DunningService(db, fakeBilling({ u1: { creditCents: 0, hasCard: false } }), fakePods([]));
    const r = await svc.evaluateOwner("u1", []);
    expect(r.delinquent).toBe(false);
    expect(r.amountDueCents).toBe(0);
  });

  it("amountDueCents sums the per-size monthly price across pods", async () => {
    const db = await freshDb();
    const svc = new DunningService(db, fakeBilling({}), fakePods([]));
    // mini $4 + m $12 + xl $42 = $58
    expect(svc.amountDueCents([pod("a", "u", "mini"), pod("b", "u", "m"), pod("c", "u", "xl")])).toBe(5800);
  });
});

describe("PODWAY_BILLING_MOCK_CHARGES — no account is penalized (owner, 2026-12-14)", () => {
  afterEach(() => {
    delete process.env.PODWAY_BILLING_MOCK_CHARGES;
  });

  it("mock ON: a delinquent-by-rule account opens no grace clock, gets no email, is never suspended", async () => {
    process.env.PODWAY_BILLING_MOCK_CHARGES = "1";
    const db = await freshDb();
    await seedUser(db, "u1");
    const pods = [pod("p1", "u1", "m")];
    const emails: DunningEmailInfo[] = [];
    let t = Date.UTC(2026, 0, 1);
    const svc = new DunningService(db, fakeBilling({ u1: { creditCents: 0, hasCard: true, openInvoice: true } }), fakePods(pods), {
      now: () => t,
      sendEmail: async (i) => void emails.push(i),
    });
    await svc.sweep();
    t += (DUNNING_GRACE_DAYS + 1) * DAY;
    await svc.sweep();
    expect(emails).toHaveLength(0);
    expect(pods[0].status).toBe("running");
    expect(await db.select().from(billingDelinquencies)).toHaveLength(0);
  });

  it("mock ON: an account already suspended for non-payment is restored to good standing", async () => {
    const db = await freshDb();
    await seedUser(db, "u1");
    const pods = [pod("p1", "u1", "m")];
    let t = Date.UTC(2026, 0, 1);
    const svc = new DunningService(db, fakeBilling({ u1: { creditCents: 0, hasCard: false } }), fakePods(pods), { now: () => t });
    await svc.sweep();
    t += (DUNNING_GRACE_DAYS + 1) * DAY;
    await svc.sweep();
    expect(pods[0].status).toBe("suspended"); // mock off: the safety net works as before
    process.env.PODWAY_BILLING_MOCK_CHARGES = "1";
    const res = await svc.sweep();
    expect(res.resolved).toBe(1);
    expect(pods[0].nonpaymentSuspendedAt).toBeNull();
    expect(await db.select().from(billingDelinquencies)).toHaveLength(0);
  });
});

describe("DunningService.sweep (the clock)", () => {
  it("opens a row and emails day 1 for a newly-delinquent account", async () => {
    const db = await freshDb();
    await seedUser(db, "u1");
    const emails: DunningEmailInfo[] = [];
    const t0 = Date.UTC(2026, 0, 1);
    const svc = new DunningService(
      db,
      fakeBilling({ u1: { creditCents: 0, hasCard: false } }),
      fakePods([pod("p1", "u1", "m")]),
      { now: () => t0, sendEmail: async (i) => void emails.push(i) },
    );
    const res = await svc.sweep();
    expect(res.opened).toBe(1);
    expect(res.emailed).toBe(1);
    expect(emails[0]).toMatchObject({ ownerId: "u1", graceDay: 1, amountDueCents: 1200, suspended: false });
    const rows = await db.select().from(billingDelinquencies).where(eq(billingDelinquencies.ownerId, "u1"));
    expect(rows[0]?.lastNotifiedDay).toBe(1);
  });

  it("emails at most once per grace-day", async () => {
    const db = await freshDb();
    await seedUser(db, "u1");
    const emails: DunningEmailInfo[] = [];
    let t = Date.UTC(2026, 0, 1);
    const svc = new DunningService(
      db,
      fakeBilling({ u1: { creditCents: 0, hasCard: false } }),
      fakePods([pod("p1", "u1", "m")]),
      { now: () => t, sendEmail: async (i) => void emails.push(i) },
    );
    await svc.sweep(); // day 1
    await svc.sweep(); // same day → no new email
    expect(emails.length).toBe(1);
    t += DAY; // next day
    await svc.sweep(); // day 2
    expect(emails.length).toBe(2);
    expect(emails[1].graceDay).toBe(2);
  });

  it("suspends the account's pods only after the full grace period — never its free pod", async () => {
    const db = await freshDb();
    await seedUser(db, "u1");
    const pods = [pod("p1", "u1", "m"), pod("p2", "u1", "s")];
    let t = Date.UTC(2026, 0, 1);
    const svc = new DunningService(
      db,
      fakeBilling({ u1: { creditCents: 0, hasCard: false } }),
      fakePods(pods),
      { now: () => t },
    );
    await svc.sweep(); // opens at day 1
    t += DUNNING_GRACE_DAYS * DAY; // now day 8 (> 7)
    const res = await svc.sweep();
    expect(res.suspended).toBe(1);
    // The Medium is owed and suspended; the early-access free Small is not on the bill, so it keeps running.
    expect(pods.map((p) => p.status)).toEqual(["suspended", "running"]);
    const rows = await db.select().from(billingDelinquencies).where(eq(billingDelinquencies.ownerId, "u1"));
    expect(rows[0]?.suspendedAt).not.toBeNull();
  });

  it("the whole grace period under the HOURLY sweep: 7 reminders counting 7→1 days, then one suspension (2026-09-29)", async () => {
    const db = await freshDb();
    await seedUser(db, "u1");
    const pods = [pod("p1", "u1", "m")];
    const emails: DunningEmailInfo[] = [];
    const t0 = Date.UTC(2026, 8, 29, 6, 22);
    let t = t0;
    const svc = new DunningService(db, fakeBilling({ u1: { creditCents: 0, hasCard: false } }), fakePods(pods), {
      now: () => t,
      sendEmail: async (i) => void emails.push(i),
    });
    let suspendedAt: number | null = null;
    for (let h = 0; h <= 8 * 24; h++) {
      t = t0 + h * 60 * 60_000;
      await svc.sweep();
      if (suspendedAt === null && pods[0].status === "suspended") suspendedAt = t;
    }
    const reminders = emails.filter((e) => !e.suspended);
    expect(reminders.map((e) => e.graceDay)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(reminders.map((e) => e.daysLeft)).toEqual([7, 6, 5, 4, 3, 2, 1]); // was 6..0
    expect(emails.filter((e) => e.suspended)).toHaveLength(1);
    expect(suspendedAt).toBe(t0 + DUNNING_GRACE_DAYS * DAY); // never before 7 full days
  });

  it("does not suspend before the grace period elapses", async () => {
    const db = await freshDb();
    await seedUser(db, "u1");
    const pods = [pod("p1", "u1", "m")];
    let t = Date.UTC(2026, 0, 1);
    const svc = new DunningService(db, fakeBilling({ u1: { creditCents: 0, hasCard: false } }), fakePods(pods), { now: () => t });
    await svc.sweep();
    t += 3 * DAY; // day 4, still within grace
    const res = await svc.sweep();
    expect(res.suspended).toBe(0);
    expect(pods[0].status).toBe("running");
  });

  it("resolves and resumes when the account gains enough credit", async () => {
    const db = await freshDb();
    await seedUser(db, "u1");
    const pods = [pod("p1", "u1", "m")];
    let t = Date.UTC(2026, 0, 1);
    const accounts = { u1: { creditCents: 0, hasCard: false } };
    const svc = new DunningService(db, fakeBilling(accounts), fakePods(pods), { now: () => t });
    await svc.sweep();
    t += (DUNNING_GRACE_DAYS + 1) * DAY;
    await svc.sweep(); // suspends
    expect(pods[0].status).toBe("suspended");
    // Owner gets credit that now covers the bill.
    accounts.u1.creditCents = 5000;
    const res = await svc.sweep();
    expect(res.resolved).toBe(1);
    expect(pods[0].status).toBe("waking");
    expect(pods[0].nonpaymentSuspendedAt).toBeNull();
    const rows = await db.select().from(billingDelinquencies).where(eq(billingDelinquencies.ownerId, "u1"));
    expect(rows.length).toBe(0);
  });

  it("never touches a paid account's pods while a delinquent one is suspended", async () => {
    const db = await freshDb();
    await seedUser(db, "u1"); // delinquent (no card, no credit)
    await seedUser(db, "u2"); // paid (carded, no open invoice)
    const podsU1 = pod("p1", "u1", "m");
    const podsU2 = pod("p2", "u2", "l");
    let t = Date.UTC(2026, 0, 1);
    const svc = new DunningService(
      db,
      fakeBilling({ u1: { creditCents: 0, hasCard: false }, u2: { creditCents: 0, hasCard: true } }),
      fakePods([podsU1, podsU2]),
      { now: () => t },
    );
    await svc.sweep();
    t += (DUNNING_GRACE_DAYS + 1) * DAY;
    await svc.sweep();
    expect(podsU1.status).toBe("suspended");
    expect(podsU2.status).toBe("running"); // the paying account is untouched
    const u2rows = await db.select().from(billingDelinquencies).where(eq(billingDelinquencies.ownerId, "u2"));
    expect(u2rows.length).toBe(0);
  });
});
