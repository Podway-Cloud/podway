import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** One free pod per network (owner, 2026-12-20): a second no-card free pod from the same IP is refused. Real DB. */
const dir = mkdtempSync(join(tmpdir(), "freenet-"));
beforeAll(() => {
  process.env.PODWAY_DB = "pglite";
  process.env.PODWAY_PGLITE_DIR = dir;
  process.env.BETTER_AUTH_SECRET = "test-pepper";
});
beforeAll(async () => (await import("@podway/db")).migratePgliteDir(dir), 60_000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const isAdmin = vi.fn<(email: string) => boolean>(() => false);
const editionOss = vi.fn<() => boolean>(() => false);
const stripeConfigured = vi.fn<() => boolean>(() => true);
const getAccount = vi.fn(async (_id: string) => ({ hasCard: false, creditCents: 0 }));
vi.mock("@/lib/access-rules", () => ({ isAdmin: (e: string) => isAdmin(e) }));
vi.mock("@/lib/session", () => ({ editionOss: () => editionOss() }));
vi.mock("@/lib/pod-service", () => ({ getBillingService: () => ({ getAccount }) }));
vi.mock("@podway/control-plane", () => ({ stripeConfigured: () => stripeConfigured() }));

const IP = "203.0.113.7";

async function setup() {
  const db = await import("@podway/db");
  const app = db.createAppDb();
  await app.delete(db.freePodNetworks);
  await app.delete(db.user);
  await app.insert(db.user).values(
    ["a", "b", "c", "carded", "creator", "restored", "admin"].map((id) => ({ id, name: id, email: `${id}@example.com` })),
  );
  await app.update(db.user).set({ freeOffer: "creator-evan" }).where(db.eq(db.user.id, "creator"));
  await app.update(db.user).set({ freeOffer: "support-restored" }).where(db.eq(db.user.id, "restored"));
  const mod = await import("@/lib/free-pod-network");
  // The launch action's sequence: check, launch, record.
  const launch = async (userId: string, ip = IP) => {
    const net = await mod.freePodNetwork(userId, `${userId}@example.com`, ip);
    if (net.taken) return "refused";
    if (net.hash) await mod.recordFreePodNetwork(net.hash, userId);
    return "ok";
  };
  return { db, app, mod, launch };
}

describe("one free pod per network", () => {
  beforeEach(() => {
    isAdmin.mockImplementation((e) => e === "admin@example.com");
    editionOss.mockReturnValue(false);
    stripeConfigured.mockReturnValue(true);
    getAccount.mockImplementation(async (id) => ({ hasCard: id === "carded", creditCents: 0 }));
  });

  it("refuses a second no-card free pod from the same IP; another IP is fine; a retry by the same account is fine", async () => {
    const { launch } = await setup();
    expect(await launch("a")).toBe("ok");
    expect(await launch("a")).toBe("ok"); // the same account retrying (a failed first pod)
    expect(await launch("b")).toBe("refused");
    expect(await launch("b", "198.51.100.9")).toBe("ok");
  }, 60_000);

  it("an IPv6 visitor is one network across its /64", async () => {
    const { launch } = await setup();
    expect(await launch("a", "2001:db8:1:2::abcd")).toBe("ok");
    expect(await launch("b", "2001:0db8:0001:0002:ffff:1:2:3")).toBe("refused");
    expect(await launch("c", "2001:db8:1:3::abcd")).toBe("ok");
  }, 60_000);

  it("a card, a creator or support-restored offer, admin, self-host and billing-off are exempt", async () => {
    const { launch } = await setup();
    expect(await launch("a")).toBe("ok");
    expect(await launch("carded")).toBe("ok");
    expect(await launch("creator")).toBe("ok");
    expect(await launch("restored")).toBe("ok");
    expect(await launch("admin")).toBe("ok");
    getAccount.mockResolvedValue({ hasCard: false, creditCents: 500 }); // credit counts like a card
    expect(await launch("c")).toBe("ok");
    getAccount.mockResolvedValue({ hasCard: false, creditCents: 0 });
    editionOss.mockReturnValue(true);
    expect(await launch("c")).toBe("ok");
    editionOss.mockReturnValue(false);
    stripeConfigured.mockReturnValue(false);
    expect(await launch("c")).toBe("ok");
    stripeConfigured.mockReturnValue(true);
    expect(await launch("c")).toBe("refused"); // the gate is still live for a plain no-card account
  }, 60_000);

  it("an unknown IP never gates (no shared 'unknown' bucket)", async () => {
    const { launch } = await setup();
    expect(await launch("a", "unknown")).toBe("ok");
    expect(await launch("b", "unknown")).toBe("ok");
  }, 60_000);

  it("only a peppered hash is stored, never the IP", async () => {
    const { db, app, launch } = await setup();
    await launch("a");
    const rows = await app.select().from(db.freePodNetworks);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.ipHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(rows)).not.toContain(IP);
    const { createHash } = await import("node:crypto");
    expect(rows[0]!.ipHash).not.toBe(createHash("sha256").update(IP).digest("hex")); // not an unpeppered hash
  }, 60_000);
});

// Wiring (source check, labelled: launchPod's import graph is too heavy to fake at runtime — see
// action-gate-runtime.test.ts). The gate logic itself is exercised above against a real DB.
describe("the launch action uses the gate", () => {
  it("refuses with the owner's wording, which never mentions a card", async () => {
    const { FREE_POD_NETWORK_TAKEN } = await import("@/lib/pod-copy");
    expect(FREE_POD_NETWORK_TAKEN).toBe("One free pod per person during early access. This network already has one. Contact support if this is a mistake.");
    expect(FREE_POD_NETWORK_TAKEN).not.toMatch(/card/i);
  });

  it("checks the visitor IP before launching and records the hash after", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(join(process.cwd(), "lib/actions.ts"), "utf8");
    const check = src.indexOf("freePodNetwork(user.id, user.email, clientIp(await headers()))");
    const refuse = src.indexOf("if (network.taken) return { error: FREE_POD_NETWORK_TAKEN }");
    const launch = src.indexOf("getPodService().launchPod(");
    const record = src.indexOf("recordFreePodNetwork(network.hash, user.id)");
    expect(check).toBeGreaterThan(0);
    expect(refuse).toBeGreaterThan(check);
    expect(launch).toBeGreaterThan(refuse);
    expect(record).toBeGreaterThan(launch);
  });
});
