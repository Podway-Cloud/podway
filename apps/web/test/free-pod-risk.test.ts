import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Free-pod risk hold (owner, 2026-12-20): a farm-like free launch is held for an admin; approve creates the pod. Real DB. */
const dir = mkdtempSync(join(tmpdir(), "freerisk-"));
beforeAll(() => {
  process.env.PODWAY_DB = "pglite";
  process.env.PODWAY_PGLITE_DIR = dir;
  process.env.BETTER_AUTH_SECRET = "test-pepper";
});
beforeAll(async () => (await import("@podway/db")).migratePgliteDir(dir), 60_000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const notifyOps = vi.fn(async (_t: string, _d?: unknown) => undefined);
const requireAdmin = vi.fn(async () => ({ id: "admin", email: "admin@example.com" }));
const launchPod = vi.fn(async (_u: string, _e: string, _o: Record<string, unknown>) => ({ id: "pod-1" }));
const turnstileSiteKey = vi.fn((): string | null => "site");
vi.mock("@podway/auth", () => ({ notifyOps: (t: string, d?: unknown) => notifyOps(t, d), turnstileSiteKey: () => turnstileSiteKey() }));
vi.mock("@/lib/access", () => ({ requireAdmin: () => requireAdmin() }));
vi.mock("@/lib/pod-service", () => ({ getPodService: () => ({ launchPod }), getBillingService: () => ({}) }));
vi.mock("@/lib/account-limits", () => ({ accountRamCapGb: async () => 2 }));
vi.mock("@/lib/billing-sync", () => ({ syncOwnerBilling: async () => undefined }));
vi.mock("@/lib/attribution", () => ({ accountMeta: async () => ({}) }));
vi.mock("@/lib/access-rules", () => ({ isAdmin: () => false }));
vi.mock("@/lib/session", () => ({ editionOss: () => false }));
vi.mock("@podway/control-plane", () => ({ stripeConfigured: () => true }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();
// The farm's shape (emmawhite998, 20 Dec): generated name, proton.me, a GitHub login weeks old with no followers, Open WebUI.
const FARM = { name: "emmawhite998", email: "emma.white998@proton.me", githubCreatedAt: new Date(NOW - 41 * DAY), githubFollowers: 0 };
const REAL = { name: "Jane Doe", email: "jane@gmail.com", githubCreatedAt: new Date(NOW - 5 * 365 * DAY), githubFollowers: 12 };

describe("riskScore", () => {
  it("holds a farm-like account and passes a real-like one, on the same app", async () => {
    const { riskScore } = await import("@/lib/free-pod-risk");
    const farm = riskScore({ ...FARM, environmentName: "open-webui", networkSignups: 1, recentSignups: 1, now: NOW });
    expect(farm.held).toBe(true);
    expect(farm.signals).toMatchObject({ generatedName: 2, privateMail: 2, youngGithub: 2, noFollowers: 1, favoriteApp: 1 });
    expect(riskScore({ ...REAL, environmentName: "open-webui", networkSignups: 1, recentSignups: 1, now: NOW }).held).toBe(false);
    // A real person with a numbered handle on Gmail during a busy hour still passes (score 3).
    expect(riskScore({ ...REAL, name: "bitcoin0420", environmentName: "n8n", networkSignups: 1, recentSignups: 9, now: NOW }).score).toBe(3);
  });

  it("network repeats and a sign-up burst add up", async () => {
    const { riskScore, RISK_THRESHOLD } = await import("@/lib/free-pod-risk");
    const r = riskScore({ ...REAL, name: "tovivi687", githubFollowers: 0, environmentName: "n8n", networkSignups: 2, recentSignups: 5, now: NOW });
    expect(r.signals).toMatchObject({ generatedName: 2, noFollowers: 1, sameNetwork: 2, signupBurst: 1 });
    expect(r.score).toBeGreaterThanOrEqual(RISK_THRESHOLD);
  });

  // The bot check is a hint (owner, 2026-12-23): alone it never holds; with one more 2-point signal it does.
  const quiet = { ...REAL, environmentName: "n8n", networkSignups: 1, recentSignups: 1, now: NOW };
  const TWO_POINT = {
    generatedName: { name: "tovivi687" },
    privateMail: { email: "jane@proton.me" },
    youngGithub: { githubCreatedAt: new Date(NOW - 41 * DAY) },
    sameNetwork: { networkSignups: 2 },
  };
  const ONE_POINT = { noFollowers: { githubFollowers: 0 }, signupBurst: { recentSignups: 9 }, favoriteApp: { environmentName: "open-webui" } };

  it.each(["failed", "missing"])("bot check %s: not held alone, held with one 2-point or two 1-point signals", async (botCheck) => {
    const { riskScore } = await import("@/lib/free-pod-risk");
    expect(riskScore({ ...quiet, botCheck })).toMatchObject({ score: 3, held: false });
    for (const [k, v] of Object.entries(TWO_POINT)) {
      expect(riskScore({ ...quiet, ...v }).held, k).toBe(false);
      expect(riskScore({ ...quiet, ...v, botCheck }).held, `${k} + ${botCheck}`).toBe(true);
    }
    for (const [k, v] of Object.entries(ONE_POINT)) expect(riskScore({ ...quiet, ...v, botCheck }).held, `${k} + ${botCheck}`).toBe(false);
    expect(riskScore({ ...quiet, ...ONE_POINT.noFollowers, ...ONE_POINT.favoriteApp, botCheck }).held).toBe(true);
  });

  it.each(["passed", "unknown", null, undefined])("bot check %s adds nothing", async (botCheck) => {
    const { riskScore } = await import("@/lib/free-pod-risk");
    expect(riskScore({ ...quiet, botCheck })).toMatchObject({ score: 0, signals: {} });
  });
});

describe("freePodHold + admin decision", () => {
  async function setup() {
    const db = await import("@podway/db");
    const app = db.createAppDb();
    await app.delete(db.freePodHolds);
    await app.delete(db.podEvents);
    await app.delete(db.user);
    await app.insert(db.user).values([
      { id: "farm", ...FARM },
      { id: "real", ...REAL },
    ]);
    const risk = await import("@/lib/free-pod-risk");
    const admin = await import("@/lib/admin-free-pod-actions");
    return { db, app, risk, admin };
  }
  beforeEach(() => {
    vi.clearAllMocks();
    requireAdmin.mockResolvedValue({ id: "admin", email: "admin@example.com" });
  });

  it("holds the farm-like launch once (one alert), lets the real-like one through", async () => {
    const { db, app, risk } = await setup();
    const cfg = { name: "My chat", size: "small", agents: ["claude"] };
    expect(await risk.freePodHold({ id: "farm", email: FARM.email }, "open-webui", cfg, "203.0.113.7")).toBe("held");
    expect(await risk.freePodHold({ id: "farm", email: FARM.email }, "open-webui", cfg, "203.0.113.7")).toBe("held");
    expect(notifyOps).toHaveBeenCalledTimes(1);
    expect(notifyOps.mock.calls[0]![0]).toContain("/admin/users/farm");
    expect(await risk.freePodHold({ id: "real", email: REAL.email }, "open-webui", cfg, "198.51.100.9")).toBeNull();
    const rows = await app.select().from(db.freePodHolds);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId: "farm", environmentName: "open-webui", status: "held", config: cfg });
    expect(JSON.stringify(rows)).not.toContain("203.0.113.7");
  }, 60_000);

  it("a missing bot check tips one weak signal into a hold, in plain words; switched off, it does not count", async () => {
    const { db, app, risk } = await setup();
    await app.insert(db.user).values([
      { id: "tipped", ...REAL, name: "tovivi687", email: "tovivi@gmail.com", signupBotCheck: "missing" },
      { id: "alone", ...REAL, email: "jane2@gmail.com", signupBotCheck: "missing" },
    ]);
    // Count-only launch: the outcome is stored, but holds nothing until the switch is set.
    expect(await risk.freePodHold({ id: "tipped", email: "tovivi@gmail.com" }, "n8n", {}, "203.0.113.8")).toBeNull();
    vi.stubEnv("PODWAY_BOT_CHECK_SCORES", "1");
    turnstileSiteKey.mockReturnValueOnce(null);
    expect(await risk.freePodHold({ id: "tipped", email: "tovivi@gmail.com" }, "n8n", {}, "203.0.113.8")).toBeNull();
    expect(await risk.freePodHold({ id: "alone", email: "jane2@gmail.com" }, "n8n", {}, "203.0.113.9")).toBeNull();
    expect(await risk.freePodHold({ id: "tipped", email: "tovivi@gmail.com" }, "n8n", {}, "203.0.113.8")).toBe("held");
    expect(notifyOps.mock.calls[0]![0]).toContain("name looks generated +2, bot check did not finish at sign-up +3");
    const hold = await risk.openFreePodHold("tipped");
    expect(risk.explainSignals(hold!.signals)).toContain("bot check did not finish at sign-up +3");
    vi.unstubAllEnvs();
  }, 60_000);

  it("counts sign-ups from the same network (sessions, hashed) and the last hour's no-card sign-ups", async () => {
    const { db, app, risk } = await setup();
    const ids = ["s1", "s2", "s3", "s4"];
    await app.insert(db.user).values([...ids.map((id) => ({ id, name: "Some One", email: `${id}@gmail.com` })), { id: "tovivi", name: "tovivi", email: "tovivi687@gmail.com", githubFollowers: 0 }]);
    // s1 shares tovivi's IPv6 /64; the rest come from elsewhere.
    const ips = { s1: "2001:db8:1:2::1", s2: "198.51.100.1", s3: "198.51.100.2", s4: "198.51.100.3" } as Record<string, string>;
    await app.insert(db.session).values(ids.map((id) => ({ id, userId: id, token: id, expiresAt: new Date(NOW + DAY), ipAddress: ips[id] })));
    expect(await risk.freePodHold({ id: "tovivi", email: "tovivi687@gmail.com" }, "n8n", {}, "2001:db8:1:2::abcd")).toBe("held");
    const [row] = await app.select().from(db.freePodHolds);
    // 7 sign-ups in the last hour (farm, real, s1-s4, tovivi): the burst fires too.
    expect(row!.signals).toEqual({ generatedName: 2, noFollowers: 1, sameNetwork: 2, signupBurst: 1 });
  }, 60_000);

  it("holds the 4th new account on one app within 2 hours, and keeps holding while the wave goes on", async () => {
    const { db, app, risk } = await setup();
    const add = async (id: string, env: string, minsAgo: number, extra: Record<string, unknown> = {}) => {
      await app.insert(db.user).values({ id, ...REAL, email: `${id}@gmail.com`, createdAt: new Date(NOW - (minsAgo + 1) * 60_000), ...extra });
      await app.insert(db.podEvents).values({ id, podId: `pod-${id}`, ownerId: id, type: "created", at: new Date(NOW - minsAgo * 60_000), meta: { environmentName: env } });
    };
    const launch = (id: string, env: string) => risk.freePodHold({ id, email: `${id}@gmail.com` }, env, {}, "198.51.100.77");
    await app.insert(db.user).values(["w4", "w5"].map((id) => ({ id, ...REAL, email: `${id}@gmail.com` })));
    await add("w1", "stirling-pdf", 100);
    await add("w2", "stirling-pdf", 50);
    // None of these count: another app, too long ago, an old account, a creator's viewer.
    await add("n1", "n8n", 10);
    await add("n2", "stirling-pdf", 130);
    await add("n3", "stirling-pdf", 10, { createdAt: new Date(NOW - 3 * DAY) });
    await add("n4", "stirling-pdf", 10, { freeOffer: "creator-x" });
    expect(await launch("w4", "stirling-pdf")).toBeNull();
    await add("w3", "stirling-pdf", 5);
    expect(await launch("w4", "n8n")).toBeNull();
    expect(await launch("w4", "stirling-pdf")).toBe("held");
    expect((await risk.openFreePodHold("w4"))!.signals).toMatchObject({ sameAppWave: 5 });
    expect(notifyOps.mock.calls[0]![0]).toContain("many new accounts made this app in the last 2 hours +5");
    await app.delete(db.podEvents).where(db.eq(db.podEvents.id, "w1")); // the first one left the window: the hold counts
    expect(await launch("w5", "stirling-pdf")).toBe("held");
  }, 60_000);

  it("many new accounts on a plain workspace are no wave", async () => {
    const { riskScore } = await import("@/lib/free-pod-risk");
    expect(riskScore({ ...REAL, environmentName: "byo-project", networkSignups: 1, recentSignups: 1, sameAppAccounts: 9, now: NOW }).held).toBe(false);
  });

  it("admin approve creates the held pod once; afterwards the account is not scored again", async () => {
    const { db, app, risk, admin } = await setup();
    await risk.freePodHold({ id: "farm", email: FARM.email }, "open-webui", { name: "My chat", size: "small" }, "203.0.113.7");
    const hold = await risk.openFreePodHold("farm");
    expect(await admin.decideFreePodHold(hold!.id, true)).toEqual({ ok: true });
    expect(launchPod).toHaveBeenCalledTimes(1);
    expect(launchPod.mock.calls[0]![0]).toBe("farm");
    expect(launchPod.mock.calls[0]![1]).toBe("open-webui");
    expect(launchPod.mock.calls[0]![2]).toMatchObject({ name: "My chat", size: "small", ramCap: 2 });
    expect(await admin.decideFreePodHold(hold!.id, true)).toMatchObject({ ok: false }); // a double click
    expect(launchPod).toHaveBeenCalledTimes(1);
    const [row] = await app.select().from(db.freePodHolds);
    expect(row).toMatchObject({ status: "approved", podId: "pod-1" });
    expect(await app.select().from(db.freePodNetworks).where(db.eq(db.freePodNetworks.userId, "farm"))).toHaveLength(1);
    expect(await risk.freePodHold({ id: "farm", email: FARM.email }, "open-webui", {}, "203.0.113.7")).toBeNull();
  }, 60_000);

  it("deny keeps the account refused; a non-admin can't decide and nothing launches", async () => {
    const { risk, admin } = await setup();
    await risk.freePodHold({ id: "farm", email: FARM.email }, "open-webui", {}, "203.0.113.7");
    const hold = await risk.openFreePodHold("farm");
    requireAdmin.mockRejectedValueOnce(new Error("not admin"));
    await expect(admin.decideFreePodHold(hold!.id, true)).rejects.toThrow("not admin");
    expect(launchPod).not.toHaveBeenCalled();
    expect(await risk.openFreePodHold("farm")).not.toBeNull();
    expect(await admin.decideFreePodHold(hold!.id, false)).toEqual({ ok: true });
    expect(launchPod).not.toHaveBeenCalled();
    expect(await risk.freePodHold({ id: "farm", email: FARM.email }, "open-webui", {}, "203.0.113.7")).toBe("denied");
  }, 60_000);
});
