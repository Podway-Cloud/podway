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

const capture = vi.fn();
vi.mock("@/lib/posthog-server", () => ({ getPostHogClient: () => ({ capture, flush: async () => undefined }) }));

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
  const launch = async (userId: string, ip = IP, device?: string) => {
    const net = await mod.freePodNetwork(userId, `${userId}@example.com`, ip, device);
    if (net.blocked) return "blocked";
    if (net.taken) return "refused";
    await mod.recordFreePodNetwork(net.hashes, userId);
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

  it("one device gets one free pod, whatever its address (one phone made 5 accounts, 2026-12-24)", async () => {
    const { launch, app, db } = await setup();
    const phone = "0b8f2a54-1111-4222-8333-444455556666";
    expect(await launch("a", "198.51.100.1", phone)).toBe("ok");
    expect(await launch("a", "198.51.100.2", phone)).toBe("ok"); // the same account retrying
    expect(await launch("b", "198.51.100.3", phone)).toBe("refused");
    expect(await launch("carded", "198.51.100.3", phone)).toBe("ok");
    expect(await launch("b", "198.51.100.3", "0b8f2a54-9999-4222-8333-444455556666")).toBe("ok");
    expect(JSON.stringify(await app.select().from(db.freePodNetworks))).not.toContain(phone); // only the hash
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

  it("exempt accounts are off the free path, so the risk score never runs for them (free: false)", async () => {
    const { mod } = await setup();
    const free = async (id: string) => (await mod.freePodNetwork(id, `${id}@example.com`, IP)).free;
    for (const id of ["carded", "creator", "restored", "admin"]) expect(await free(id), id).toBe(false);
    expect(await free("a")).toBe(true);
    getAccount.mockResolvedValue({ hasCard: false, creditCents: 500 });
    expect(await free("b")).toBe(false);
    getAccount.mockResolvedValue({ hasCard: false, creditCents: 0 });
    editionOss.mockReturnValue(true);
    expect(await free("b")).toBe(false);
    editionOss.mockReturnValue(false);
    stripeConfigured.mockReturnValue(false);
    expect(await free("b")).toBe(false);
  }, 60_000);

  it("two accounts that signed in from one network are one network, whatever IP each launch came from (2026-12-21)", async () => {
    const { db, app, launch } = await setup();
    const signIn = (userId: string, ip: string) =>
      app.insert(db.session).values({ id: `s-${userId}`, token: `t-${userId}`, userId, ipAddress: ip, expiresAt: new Date(Date.now() + 86_400_000) });
    await signIn("a", "2a01:db8:aa:bb::1");
    await signIn("b", "2a01:db8:aa:bb::1");
    expect(await launch("a", "2a01:db8:aa:bb::1")).toBe("ok");
    expect(await launch("b", "198.51.100.9")).toBe("refused"); // b's launch came over v4; its sign-in shares a's /64
    await signIn("c", "192.0.2.50");
    expect(await launch("c", "2a01:db8:aa:bb::9")).toBe("refused"); // the launch IP still counts on its own
  }, 60_000);

  it("a network more than 2 accounts signed in from (a shared VPN exit) does not count (2026-12-21)", async () => {
    const { db, app, launch } = await setup();
    const signIn = (id: string, userId: string, ip: string) =>
      app.insert(db.session).values({ id, token: `t-${id}`, userId, ipAddress: ip, expiresAt: new Date(Date.now() + 86_400_000) });
    const VPN = "43.0.2.25";
    await signIn("s-a", "a", VPN);
    expect(await launch("a", VPN)).toBe("ok"); // a's free pod records the VPN exit
    await signIn("s-b", "b", VPN);
    await signIn("s-c", "c", VPN);
    await signIn("s-c2", "c", "198.51.100.40");
    expect(await launch("c", "198.51.100.40")).toBe("ok"); // 3 accounts on the VPN exit: it no longer blocks c at home
    expect(await launch("b", VPN)).toBe("ok"); // nor a launch through the shared exit itself
  }, 60_000);

  it("v4-mapped v6 and a plain v4 are one network", async () => {
    const { launch } = await setup();
    expect(await launch("a", "::ffff:203.0.113.7")).toBe("ok");
    expect(await launch("b", "203.0.113.7")).toBe("refused");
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

describe("no free pod for a relay/disposable email or a new GitHub login (bot farm, 2026-12-20)", () => {
  beforeEach(() => {
    isAdmin.mockReturnValue(false);
    editionOss.mockReturnValue(false);
    stripeConfigured.mockReturnValue(true);
    getAccount.mockResolvedValue({ hasCard: false, creditCents: 0 });
  });

  it("matches relay and disposable domains case-insensitively, subdomains included, and nothing else", async () => {
    const { isRelayEmail } = await import("@/lib/free-pod-network");
    for (const e of ["noahbrown3492@duck.com", "x@DUCK.COM", "a@mozmail.com", "a@relay.firefox.com", "a@privaterelay.appleid.com",
      "a@simplelogin.io", "a@aleeas.com", "a@slmail.me", "a@bob.anonaddy.com", "a@addy.io", "a@yopmail.com", "a@mailinator.com", "a@tinkmail.me", "clara6984@freenet.de", "a@Freenet-Mail.de", "1@park.edu"])
      expect(isRelayEmail(e), e).toBe(true);
    for (const e of ["a@gmail.com", "a@notfreenet.de", "a@duckduck.com", "a@notduck.com", "duck.com@gmail.com", "a@example.com", "a@spark.edu", "a@my.ccri.edu"]) expect(isRelayEmail(e), e).toBe(false);
  });

  /** A no-card launch for a fresh account with this email and GitHub created_at. */
  async function launchAs(
    email: string,
    githubCreatedAt: Date | null,
    freeOffer: string | null = null,
    ip = IP,
    activity: { githubPublicRepos?: number | null; githubFollowers?: number | null } = {},
  ) {
    const { app, db, mod } = await setup();
    await app.insert(db.user).values({ id: "x", name: "x", email, githubCreatedAt, freeOffer, ...activity });
    const net = await mod.freePodNetwork("x", email, ip);
    return net.blocked ? "blocked" : net.taken ? "refused" : "ok";
  }
  const DAY = 24 * 60 * 60 * 1000;

  it("blocks a relay email, even from an unknown IP; a normal email is fine", async () => {
    expect(await launchAs("noahbrown3492@duck.com", null)).toBe("blocked");
    expect(await launchAs("ethan@Mozmail.com", null, null, "unknown")).toBe("blocked");
    expect(await launchAs("real@gmail.com", null)).toBe("ok");
  }, 60_000);

  it("blocks a GitHub login younger than 7 days; older or unknown is fine", async () => {
    expect(await launchAs("new@gmail.com", new Date(Date.now() - 2 * DAY))).toBe("blocked");
    expect(await launchAs("old@gmail.com", new Date(Date.now() - 8 * DAY))).toBe("ok");
    expect(await launchAs("unknown@gmail.com", null)).toBe("ok");
  }, 60_000);

  it("blocks an aged GitHub login with 0 public repos AND 0 followers; any activity or unknown is fine", async () => {
    const aged = new Date(Date.now() - 60 * DAY);
    capture.mockClear();
    expect(await launchAs("q@gmail.com", aged, null, IP, { githubPublicRepos: 0, githubFollowers: 0 })).toBe("blocked");
    expect(capture.mock.calls.map(([e]) => e.properties.reason)).toEqual(["quiet-github"]);
    expect(await launchAs("q@gmail.com", aged, null, IP, { githubPublicRepos: 1, githubFollowers: 0 })).toBe("ok");
    expect(await launchAs("q@gmail.com", aged, null, IP, { githubPublicRepos: 0, githubFollowers: 3 })).toBe("ok");
    expect(await launchAs("q@gmail.com", aged, null, IP, { githubPublicRepos: null, githubFollowers: null })).toBe("ok");
    getAccount.mockResolvedValue({ hasCard: true, creditCents: 0 }); // same exemptions
    expect(await launchAs("q@gmail.com", aged, null, IP, { githubPublicRepos: 0, githubFollowers: 0 })).toBe("ok");
  }, 60_000);

  it("exempt: card, credit, creator/support-restored offer, admin, self-host, billing off", async () => {
    const fresh = new Date(Date.now() - DAY);
    expect(await launchAs("a@duck.com", fresh, "creator-evan")).toBe("ok");
    expect(await launchAs("a@duck.com", fresh, "support-restored")).toBe("ok");
    getAccount.mockResolvedValue({ hasCard: true, creditCents: 0 });
    expect(await launchAs("a@duck.com", fresh)).toBe("ok");
    getAccount.mockResolvedValue({ hasCard: false, creditCents: 500 });
    expect(await launchAs("a@duck.com", fresh)).toBe("ok");
    getAccount.mockResolvedValue({ hasCard: false, creditCents: 0 });
    isAdmin.mockReturnValue(true);
    expect(await launchAs("a@duck.com", fresh)).toBe("ok");
    isAdmin.mockReturnValue(false);
    editionOss.mockReturnValue(true);
    expect(await launchAs("a@duck.com", fresh)).toBe("ok");
    editionOss.mockReturnValue(false);
    stripeConfigured.mockReturnValue(false);
    expect(await launchAs("a@duck.com", fresh)).toBe("ok");
    stripeConfigured.mockReturnValue(true);
    expect(await launchAs("a@duck.com", fresh)).toBe("blocked"); // still live for a plain no-card account
  }, 60_000);
});

// Wiring (source check, labelled: launchPod's import graph is too heavy to fake at runtime — see
// action-gate-runtime.test.ts). The gate logic itself is exercised above against a real DB.
describe("the launch action uses the gate", () => {
  it("refuses with the owner's wording, which never mentions a card", async () => {
    const { FREE_POD_NETWORK_TAKEN } = await import("@/lib/pod-copy");
    expect(FREE_POD_NETWORK_TAKEN).toBe("One free pod per person during early access. This device or network already has one. Contact support if this is a mistake.");
    expect(FREE_POD_NETWORK_TAKEN).not.toMatch(/card/i);
  });

  it("the account refusal has the owner's wording and comes before the launch", async () => {
    const { FREE_POD_ACCOUNT_BLOCKED } = await import("@/lib/pod-copy");
    expect(FREE_POD_ACCOUNT_BLOCKED).toBe("Free pods aren't available for this account yet. Contact support and we'll help.");
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(join(process.cwd(), "lib/actions.ts"), "utf8");
    const refuse = src.indexOf("if (network.blocked) return { error: FREE_POD_ACCOUNT_BLOCKED }");
    expect(refuse).toBeGreaterThan(0);
    expect(src.indexOf("getPodService().launchPod(")).toBeGreaterThan(refuse);
  });

  it("the held message has the owner's wording and never mentions a card", async () => {
    const { FREE_POD_HELD } = await import("@/lib/pod-copy");
    expect(FREE_POD_HELD).toBe("We're checking new accounts by hand right now. Your pod will start once we've had a look — usually within a few hours.");
    expect(FREE_POD_HELD).not.toMatch(/card/i);
  });

  it("counts a refusal once per account, with the reason only", async () => {
    capture.mockClear();
    const { countFreePodRefusal } = await import("@/lib/free-pod-network");
    countFreePodRefusal("someone-1", "quiet-github");
    countFreePodRefusal("someone-1", "quiet-github"); // "Try again"
    countFreePodRefusal("someone-2", "network");
    expect(capture.mock.calls.map(([e]) => [e.event, e.properties.reason])).toEqual([["free_pod_refused", "quiet-github"], ["free_pod_refused", "network"]]);
    expect(JSON.stringify(capture.mock.calls)).not.toContain("someone");
    capture.mockImplementationOnce(() => { throw new Error("down"); });
    expect(() => countFreePodRefusal("someone-3", "denied")).not.toThrow();
  });

  it("checks the visitor IP before launching and records the hash after", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(join(process.cwd(), "lib/actions.ts"), "utf8");
    const ip = src.indexOf("const ip = clientIp(await headers())");
    const check = src.indexOf("freePodNetwork(user.id, user.email, ip, device)");
    const refuse = src.indexOf("if (network.taken) return { error: FREE_POD_NETWORK_TAKEN }");
    // The risk hold (free-pod-risk.ts) runs on the free path only, after the hard refusals, before the launch.
    const hold = src.indexOf("if (network.free) {");
    const held = src.indexOf('if (held === "held") return { error: FREE_POD_HELD }');
    const launch = src.indexOf("getPodService().launchPod(");
    expect(ip).toBeGreaterThan(0);
    expect(check).toBeGreaterThan(ip);
    expect(hold).toBeGreaterThan(refuse);
    expect(held).toBeGreaterThan(hold);
    expect(launch).toBeGreaterThan(held);
    const record = src.indexOf("recordFreePodNetwork(network.hashes, user.id)");
    expect(check).toBeGreaterThan(0);
    expect(refuse).toBeGreaterThan(check);
    expect(launch).toBeGreaterThan(refuse);
    expect(record).toBeGreaterThan(launch);
  });
});
