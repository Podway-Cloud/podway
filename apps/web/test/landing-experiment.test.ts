import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createTestDb,
  landingExperimentAssignments,
  landingExperimentAudit,
  landingExperimentEvents,
  sql,
  user,
  type Database,
} from "@podway/db";
import {
  getExperimentDetail,
  getExperimentRuntime,
  listExperimentSummaries,
  clearExperimentPin,
  pinExperimentVariant,
  recordAttributedUserEvent,
  recordLandingEvent,
  linkLandingAttribution,
  stopExperiment,
} from "../lib/landing-experiment-store";
import {
  LANDING_EXPERIMENT,
  AGENT_COMPUTER_LANDING_2026_08,
  AGENT_COMPUTER_LANDING,
  COMPUTER_VS_SELFHOST_LANDING,
  BUSINESS_ABC_LANDING,
  AGENT_COMPUTER_LANDING_TAXONOMY_2026_08,
  JULY_LANDING_EXPERIMENT,
  AUGUST_LANDING_EXPERIMENT,
  SELFHOST_HOMEPAGE_CONTROL,
  chooseLandingVariant,
  isCrawler,
  isLandingEvent,
  isLandingVariant,
  isLandingVisitorId,
  landingHeroItem,
} from "../lib/landing-experiment-config";
import { proxy as middleware } from "../proxy";

let close: (() => Promise<void>) | null = null;

afterEach(async () => {
  await close?.();
  close = null;
  vi.restoreAllMocks();
});

async function freshDb(): Promise<Database> {
  const test = await createTestDb();
  close = test.close;
  return test.db;
}

describe("landing experiment configuration", () => {
  it("has stable semantic assignment boundaries and strict allowlists", () => {
    // Active experiment is the A/B/C with agent-computer at 100% by default (owner, 2026-11-10).
    expect(chooseLandingVariant(0)).toBe("agent-computer");
    expect(chooseLandingVariant(0.99)).toBe("agent-computer");
    // The previous measured A/B: 50/50 [agent-computer, selfhost].
    expect(chooseLandingVariant(0.49, COMPUTER_VS_SELFHOST_LANDING)).toBe("agent-computer");
    expect(chooseLandingVariant(0.5, COMPUTER_VS_SELFHOST_LANDING)).toBe("selfhost");
    // A live admin split moves traffic to the other arms.
    expect(chooseLandingVariant(0.5, LANDING_EXPERIMENT, { business: 0, "agent-computer": 50, selfhost: 50 })).toBe("selfhost");
    // agent-home is still a valid variant globally (kept for history), just not in the active split.
    expect(chooseLandingVariant(0.5, AUGUST_LANDING_EXPERIMENT)).toBe("agent-computer");
    expect(AUGUST_LANDING_EXPERIMENT.variants).toEqual([
      "outcomes",
      "agent-computer",
      "agent-home",
    ]);
    expect(isLandingVariant("agent-computer")).toBe(true);
    expect(isLandingVariant("agent-home")).toBe(true);
    expect(isLandingVariant("v2")).toBe(false);
    expect(isLandingEvent("signin_completed")).toBe(true);
    expect(isLandingEvent("anything")).toBe(false);
    expect(isLandingVisitorId("visitor_1234567890abcdef")).toBe(true);
    expect(isLandingVisitorId("../visitor")).toBe(false);
  });

  it("recognizes crawlers without classifying ordinary browsers", () => {
    expect(isCrawler("Mozilla/5.0 Googlebot/2.1")).toBe(true);
    expect(isCrawler("facebookexternalhit/1.1")).toBe(true);
    expect(isCrawler("Mozilla/5.0 Chrome/140 Safari/537.36")).toBe(false);
  });
});

describe("landing experiment request assignment", async () => {
  it("clears acquisition attribution before self-host visitors sign in", async () => {
    const request = new NextRequest("https://podway.cloud/selfhost/signin", {
      headers: {
        cookie: `${LANDING_EXPERIMENT.cookie.variant}=agent-computer; ${LANDING_EXPERIMENT.cookie.visitor}=visitor_1234567890abcdef`,
      },
    });
    const response = await middleware(request);

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("https://podway.cloud/signin");
    expect(response.cookies.get(LANDING_EXPERIMENT.cookie.variant)?.value).toBe("");
    expect(response.cookies.get(LANDING_EXPERIMENT.cookie.visitor)?.value).toBe("");
  });

  it("/selfhost/signin keeps a selfhost-arm visitor's attribution, drops any other arm's", async () => {
    const go = (variant: string) =>
      middleware(new NextRequest("https://podway.io/selfhost/signin", {
        headers: { cookie: `${LANDING_EXPERIMENT.cookie.variant}=${variant}; ${LANDING_EXPERIMENT.cookie.visitor}=visitor_1234567890abcdef` },
      }));
    // Deleting sets an expired cookie on the response; keeping sets nothing.
    expect((await go("selfhost")).cookies.get(LANDING_EXPERIMENT.cookie.variant)).toBeUndefined();
    expect((await go("agent-computer")).cookies.get(LANDING_EXPERIMENT.cookie.variant)?.value).toBe("");
  });

  it("assigns on the first root response and preserves a valid repeat assignment", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.75);
    const first = await middleware(new NextRequest("https://podway.cloud/"));
    const variant = first.cookies.get(LANDING_EXPERIMENT.cookie.variant)?.value;
    const visitor = first.cookies.get(LANDING_EXPERIMENT.cookie.visitor)?.value;
    expect(variant).toBe("agent-computer"); // the coded default: agent-computer 100% (measured: it is SERVED)
    expect(isLandingVisitorId(visitor)).toBe(true);

    const repeat = await middleware(
      new NextRequest("https://podway.cloud/", {
        headers: {
          cookie: `${LANDING_EXPERIMENT.cookie.variant}=${variant}; ${LANDING_EXPERIMENT.cookie.visitor}=${visitor}`,
        },
      }),
    );
    // pw_ft (first-touch referrer) is a separate, first-visit cookie; this checks the landing cookies.
    expect(repeat.cookies.getAll().filter((c) => c.name !== "pw_ft")).toHaveLength(0);
    expect(
      repeat.headers.get(`x-middleware-request-${LANDING_EXPERIMENT.requestHeaders.variant}`),
    ).toBe("agent-computer");
  });

  it("recovers invalid cookies, excludes crawlers, and leaves previews untouched", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.25);
    const recovered = await middleware(
      new NextRequest("https://podway.cloud/", {
        headers: { cookie: `${LANDING_EXPERIMENT.cookie.variant}=v2; pb_landing_visitor=bad` },
      }),
    );
    expect(recovered.cookies.get(LANDING_EXPERIMENT.cookie.variant)?.value).toBe("agent-computer");
    expect(
      isLandingVisitorId(recovered.cookies.get(LANDING_EXPERIMENT.cookie.visitor)?.value),
    ).toBe(true);

    const crawler = await middleware(
      new NextRequest("https://podway.cloud/", {
        headers: { "user-agent": "Mozilla/5.0 Googlebot/2.1" },
      }),
    );
    expect(crawler.cookies.getAll()).toHaveLength(0);
    expect(
      crawler.headers.get(`x-middleware-request-${LANDING_EXPERIMENT.requestHeaders.eligible}`),
    ).toBe("0");

    const preview = await middleware(
      new NextRequest("https://podway.cloud/preview/landing/outcomes"),
    );
    // pw_ft (first-touch referrer) is a separate, first-visit cookie; this checks the landing cookies.
    expect(preview.cookies.getAll().filter((c) => c.name !== "pw_ft")).toHaveLength(0);

    // A DIRECT visit to /agent-computer is counted for that landing even at 0% of the home split.
    const direct = await middleware(new NextRequest("https://podway.io/agent-computer"));
    expect(direct.cookies.get(LANDING_EXPERIMENT.cookie.variant)?.value).toBe("agent-computer");
    expect(direct.cookies.get(LANDING_EXPERIMENT.cookie.visitor)?.value).toBeTruthy();
    const business = await middleware(new NextRequest("https://podway.io/business"));
    expect(business.cookies.get(LANDING_EXPERIMENT.cookie.variant)?.value).toBe("business");
  });
});

describe("landing experiment persistence", () => {
  it("deduplicates funnel events and reports health without exposing visitor ids", async () => {
    const db = await freshDb();
    const input = {
      visitorId: "visitor_1234567890abcdef",
      variant: "selfhost" as const,
      type: "landing_exposure" as const,
      referrer: "https://example.com/post",
      utmSource: "newsletter",
      utmCampaign: "alpha",
    };
    expect(await recordLandingEvent(input, db)).toBe("recorded");
    expect(await recordLandingEvent(input, db)).toBe("duplicate");

    const detail = await getExperimentDetail(undefined, db);
    expect(detail?.exposures).toBe(1);
    expect(detail?.health.duplicateEvents).toBe(1);
    expect(detail?.acquisition[0]).toMatchObject({
      source: "newsletter",
      campaign: "alpha",
      visitors: 1,
    });
    expect(detail?.recentEvents[0]).not.toHaveProperty("visitorId");
    expect(await db.select().from(landingExperimentEvents)).toHaveLength(1);
  });

  it("keeps ineligible assignments out of the measured funnel", async () => {
    const db = await freshDb();
    const result = await recordLandingEvent(
      {
        visitorId: "visitor_0000000000000000",
        variant: "agent-computer",
        type: "landing_exposure",
        eligible: false,
      },
      db,
    );
    expect(result).toBe("excluded");
    expect(await db.select().from(landingExperimentAssignments)).toHaveLength(1);
    expect(await db.select().from(landingExperimentEvents)).toHaveLength(0);
    const detail = await getExperimentDetail(undefined, db);
    expect(detail?.eligibleVisitors).toBe(0);
    expect(detail?.health.ineligibleAssignments).toBe(1);
  });

  it("links authenticated activation to the original assignment", async () => {
    const db = await freshDb();
    await db.insert(user).values({ id: "u_1", name: "Builder", email: "builder@example.com" });
    await recordLandingEvent(
      {
        visitorId: "visitor_1111111111111111",
        variant: "agent-computer",
        type: "landing_exposure",
      },
      db,
    );
    await recordLandingEvent(
      {
        visitorId: "visitor_1111111111111111",
        variant: "agent-computer",
        type: "signin_completed",
        userId: "u_1",
      },
      db,
    );
    await recordAttributedUserEvent("u_1", "pod_created", "pod-1", db);
    await recordAttributedUserEvent("u_1", "agent_connected", "pod-1", db);

    const detail = await getExperimentDetail(undefined, db);
    const funnel = detail?.variants["agent-computer"]?.funnel;
    expect(funnel?.signin_completed).toBe(1);
    expect(funnel?.pod_created).toBe(1);
    expect(funnel?.agent_connected).toBe(1);
    expect(detail?.recentEvents.every((event) => !("visitorId" in event))).toBe(true);
  });

  it("stops and pins only declared variants with an immutable audit trail", async () => {
    const db = await freshDb();
    await db.insert(user).values({ id: "admin", name: "Admin", email: "admin@example.com" });

    const stopped = await stopExperiment("admin", LANDING_EXPERIMENT.id, db);
    expect(stopped.status).toBe("stopped");
    expect(stopped.pinnedVariant).toBe("agent-computer"); // the active fallback

    const pinned = await pinExperimentVariant("admin", LANDING_EXPERIMENT.id, "selfhost", db);
    expect(pinned.pinnedVariant).toBe("selfhost");
    await expect(pinExperimentVariant("admin", LANDING_EXPERIMENT.id, "unknown", db)).rejects.toThrow(
      /Unknown landing variant/,
    );
    await expect(stopExperiment("admin", JULY_LANDING_EXPERIMENT.id, db)).rejects.toThrow(
      /read-only/,
    );

    const audit = await db.select().from(landingExperimentAudit);
    expect(audit.map((entry) => entry.action)).toEqual(["stop", "pin"]);
  });

  it("promotes and removes the self-host homepage without changing the acquisition experiment", async () => {
    const db = await freshDb();
    await db.insert(user).values({ id: "admin", name: "Admin", email: "admin@example.com" });

    const promoted = await pinExperimentVariant(
      "admin",
      SELFHOST_HOMEPAGE_CONTROL.id,
      "selfhost",
      db,
    );
    expect(promoted.status).toBe("stopped");
    expect(promoted.pinnedVariant).toBe("selfhost");

    const removed = await clearExperimentPin("admin", SELFHOST_HOMEPAGE_CONTROL.id, db);
    expect(removed.status).toBe("active");
    expect(removed.pinnedVariant).toBeNull();

    const acquisition = await getExperimentDetail(LANDING_EXPERIMENT.id, db);
    expect(acquisition?.status).toBe("active");
    expect(acquisition?.pinnedVariant).toBeNull();

    const audit = await db.select().from(landingExperimentAudit);
    expect(audit.map((entry) => entry.action)).toEqual(["pin", "unpin"]);
  });

  it("rolls back homepage promotion when its audit insert fails", async () => {
    const db = await freshDb();
    await db.insert(user).values({ id: "admin", name: "Admin", email: "admin@example.com" });
    await db.execute(sql`DROP TABLE landing_experiment_audit`);

    await expect(
      pinExperimentVariant("admin", SELFHOST_HOMEPAGE_CONTROL.id, "selfhost", db),
    ).rejects.toThrow();
    const runtime = await getExperimentRuntime(db, SELFHOST_HOMEPAGE_CONTROL.id);
    expect(runtime.status).toBe("active");
    expect(runtime.pinnedVariant).toBeNull();
  });

  it("rolls back homepage removal when its audit insert fails", async () => {
    const db = await freshDb();
    await db.insert(user).values({ id: "admin", name: "Admin", email: "admin@example.com" });
    await pinExperimentVariant("admin", SELFHOST_HOMEPAGE_CONTROL.id, "selfhost", db);
    await db.execute(sql`DROP TABLE landing_experiment_audit`);

    await expect(
      clearExperimentPin("admin", SELFHOST_HOMEPAGE_CONTROL.id, db),
    ).rejects.toThrow();
    const runtime = await getExperimentRuntime(db, SELFHOST_HOMEPAGE_CONTROL.id);
    expect(runtime.status).toBe("stopped");
    expect(runtime.pinnedVariant).toBe("selfhost");
  });

  it("keeps July history queryable while new activation attaches only to August", async () => {
    const db = await freshDb();
    await db.insert(user).values({ id: "u_history", name: "History", email: "history@example.com" });
    await recordLandingEvent(
      {
        experimentId: JULY_LANDING_EXPERIMENT.id,
        visitorId: "visitor_july_1234567890",
        variant: "outcomes",
        type: "landing_exposure",
        userId: "u_history",
      },
      db,
    );
    await recordLandingEvent(
      {
        experimentId: AGENT_COMPUTER_LANDING_TAXONOMY_2026_08.id,
        visitorId: "visitor_taxonomy_123456",
        variant: "agent-computer",
        type: "landing_exposure",
      },
      db,
    );
    await recordLandingEvent(
      {
        visitorId: "visitor_active_12345678",
        variant: "agent-computer",
        type: "landing_exposure",
        userId: "u_history",
      },
      db,
    );
    await recordAttributedUserEvent("u_history", "pod_created", "pod-history", db);

    const july = await getExperimentDetail(JULY_LANDING_EXPERIMENT.id, db);
    const taxonomy = await getExperimentDetail(AGENT_COMPUTER_LANDING_TAXONOMY_2026_08.id, db);
    const active = await getExperimentDetail(LANDING_EXPERIMENT.id, db);
    expect(july?.variants.outcomes?.funnel.landing_exposure).toBe(1);
    expect(july?.variants.outcomes?.funnel.pod_created).toBe(0);
    expect(taxonomy?.variants["agent-computer"]?.funnel.landing_exposure).toBe(1);
    expect(taxonomy?.variants["agent-computer"]?.funnel.pod_created).toBe(0);
    expect(active?.variants["agent-computer"]?.funnel.landing_exposure).toBe(1);
    expect(active?.variants["agent-computer"]?.funnel.pod_created).toBe(1);
    // The independent homepage promotion is listed first, followed by acquisition definitions
    // newest-first. Both preceding agent-computer runs remain queryable.
    expect((await listExperimentSummaries(db)).map((entry) => entry.id)).toEqual([
      SELFHOST_HOMEPAGE_CONTROL.id,
      LANDING_EXPERIMENT.id,
      BUSINESS_ABC_LANDING.id,
      COMPUTER_VS_SELFHOST_LANDING.id,
      AGENT_COMPUTER_LANDING.id,
      AGENT_COMPUTER_LANDING_TAXONOMY_2026_08.id,
      AGENT_COMPUTER_LANDING_2026_08.id,
      AUGUST_LANDING_EXPERIMENT.id,
      JULY_LANDING_EXPERIMENT.id,
    ]);
  });

  it("reports per-variant acquisition and warns on a materially imbalanced assignment", async () => {
    const db = await freshDb();
    await db.insert(landingExperimentAssignments).values(
      Array.from({ length: 30 }, (_, index) => ({
        experimentId: COMPUTER_VS_SELFHOST_LANDING.id,
        visitorId: `visitor_balance_${String(index).padStart(4, "0")}`,
        variant: "selfhost" as const,
        eligible: true,
        utmSource: "launch",
        utmCampaign: "abc",
      })),
    );

    const detail = await getExperimentDetail(COMPUTER_VS_SELFHOST_LANDING.id, db);
    expect(detail?.assignmentBalance.status).toBe("warning");
    expect(detail?.acquisition[0]).toMatchObject({
      variant: "selfhost",
      source: "launch",
      campaign: "abc",
      visitors: 30,
    });
  });
});

describe("crawlers see the landing most people see (SEO, 2026-10-08)", async () => {
  const { crawlerLandingVariant, ACTIVE_LANDING_EXPERIMENT: def } = await import("../lib/landing-experiment-config");
  it("follows one-landing mode, the biggest share of a split, and falls back only with no live data", () => {
    expect(crawlerLandingVariant({ mode: "one", one: "selfhost", weights: {} }, def)).toBe("selfhost");
    expect(crawlerLandingVariant({ mode: "split", one: null, weights: { selfhost: 100, "agent-computer": 0 } }, def)).toBe("selfhost");
    expect(crawlerLandingVariant({ mode: "split", one: null, weights: { selfhost: 30, "agent-computer": 70 } }, def)).toBe("agent-computer");
    expect(crawlerLandingVariant(null, def)).toBe(def.crawlerVariant);
  });
});

describe("first-touch ref cookie", () => {
  it("any page with ?ref= stores it once; an existing ref cookie is never replaced", async () => {
    const { REF_COOKIE } = await import("@podway/shared");
    const first = await middleware(new NextRequest("https://podway.io/selfhost?ref=creator-evan"));
    expect(first.cookies.get(REF_COOKIE)?.value).toBe("creator-evan");
    const later = await middleware(
      new NextRequest("https://podway.io/?ref=other", { headers: { cookie: `${REF_COOKIE}=creator-evan` } }),
    );
    expect(later.cookies.get(REF_COOKIE)).toBeUndefined();
    const junk = await middleware(new NextRequest("https://podway.io/?ref=%3Cscript%3E"));
    expect(junk.cookies.get(REF_COOKIE)).toBeUndefined();
  });
  it("a link PREFETCH of a ?ref= URL does not store the ref (only a real visit does)", async () => {
    const { REF_COOKIE } = await import("@podway/shared");
    const prefetch = await middleware(
      // What reaches middleware in production: Next has already stripped next-router-prefetch/rsc.
      new NextRequest("https://podway.io/start?ref=selfhost-landing", { headers: { "sec-fetch-dest": "empty" } }),
    );
    expect(prefetch.cookies.get(REF_COOKIE)).toBeUndefined();
    const page = await middleware(
      new NextRequest("https://podway.io/start?ref=selfhost-landing", { headers: { "sec-fetch-dest": "document" } }),
    );
    expect(page.cookies.get(REF_COOKIE)?.value).toBe("selfhost-landing");
  });
});

describe("first-touch referrer + landing path cookie (pw_ft)", () => {
  it("the first page load stores referrer (no query) + path; a later visit never replaces it", async () => {
    const { FIRST_TOUCH_COOKIE, parseFirstTouch } = await import("@podway/shared");
    const first = await middleware(
      new NextRequest("https://podway.io/blog/dispatch?utm_source=x", {
        headers: { referer: "https://www.reddit.com/r/ClaudeAI/comments/abc?share=1", host: "podway.io", "sec-fetch-dest": "document" },
      }),
    );
    expect(parseFirstTouch(first.cookies.get(FIRST_TOUCH_COOKIE)?.value)).toEqual({
      referrer: "https://www.reddit.com/r/ClaudeAI/comments/abc",
      landingPath: "/blog/dispatch",
    });
    const later = await middleware(
      new NextRequest("https://podway.io/pricing", {
        headers: { referer: "https://google.com/", host: "podway.io", cookie: `${FIRST_TOUCH_COOKIE}=p=%2Fblog%2Fdispatch&r=` },
      }),
    );
    expect(later.cookies.get(FIRST_TOUCH_COOKIE)).toBeUndefined();
  });
  it("same-site referrer is empty; a fetch/prefetch or a redirect stores nothing", async () => {
    const { FIRST_TOUCH_COOKIE, parseFirstTouch } = await import("@podway/shared");
    const same = await middleware(
      new NextRequest("https://podway.io/selfhost", { headers: { referer: "https://podway.io/", host: "podway.io" } }),
    );
    expect(parseFirstTouch(same.cookies.get(FIRST_TOUCH_COOKIE)?.value)).toEqual({ referrer: null, landingPath: "/selfhost" });
    const fetched = await middleware(new NextRequest("https://podway.io/start", { headers: { "sec-fetch-dest": "empty" } }));
    expect(fetched.cookies.get(FIRST_TOUCH_COOKIE)).toBeUndefined();
    const redirected = await middleware(new NextRequest("https://podway.io/blog/"));
    expect(redirected.cookies.get(FIRST_TOUCH_COOKIE)).toBeUndefined();
  });
});

// Hero A/B inside the agent-computer arm (owner, 2026-12-17): 50/50, sticky per visitor, server-rendered on the
// first visit, and recorded on the sign-up event as well as the exposure.
describe("agent-computer hero A/B", () => {
  it("splits new visitors ~50/50 and keeps each visitor on one hero", () => {
    const ids = Array.from({ length: 4000 }, () => crypto.randomUUID());
    const b = ids.filter((id) => landingHeroItem("agent-computer", id) === "hero-close-laptop").length;
    expect(b / ids.length).toBeGreaterThan(0.46);
    expect(b / ids.length).toBeLessThan(0.54);
    for (const id of ids.slice(0, 50)) {
      expect(landingHeroItem("agent-computer", id)).toBe(landingHeroItem("agent-computer", id));
    }
    expect(landingHeroItem("agent-computer", null)).toBe("hero-current"); // crawler → A
    // The selfhost arm's existing split is unchanged.
    expect(landingHeroItem("selfhost", "visitor_1234567890abcdef")).toBe("hero-upkeep");
    expect(landingHeroItem("business", "visitor_1234567890abcdef")).toBeUndefined();
  });

  it("a FIRST visit to /agent-computer hands the page the same visitor id it stores", async () => {
    const res = await middleware(new NextRequest("https://podway.io/agent-computer"));
    const cookie = res.cookies.get(LANDING_EXPERIMENT.cookie.visitor)?.value;
    expect(isLandingVisitorId(cookie)).toBe(true);
    expect(res.headers.get(`x-middleware-request-${LANDING_EXPERIMENT.requestHeaders.visitor}`)).toBe(cookie);
    // A returning visitor keeps their id (so their hero).
    const again = await middleware(new NextRequest("https://podway.io/agent-computer", {
      headers: { cookie: `${LANDING_EXPERIMENT.cookie.visitor}=visitor_1234567890abcde1` },
    }));
    expect(again.headers.get(`x-middleware-request-${LANDING_EXPERIMENT.requestHeaders.visitor}`)).toBe("visitor_1234567890abcde1");
    expect(again.cookies.get(LANDING_EXPERIMENT.cookie.visitor)).toBeUndefined();
  });

  it("records the visitor's hero on the sign-up event", async () => {
    const db = await freshDb();
    await db.insert(user).values({ id: "u_b", name: "B", email: "b@example.com" });
    await db.insert(user).values({ id: "u_a", name: "A", email: "a@example.com" });
    await linkLandingAttribution("u_b", "visitor_1234567890abcde1", "agent-computer", db);
    await linkLandingAttribution("u_a", "visitor_1234567890abcde2", "agent-computer", db);
    const rows = await db.select().from(landingExperimentEvents);
    expect(Object.fromEntries(rows.map((r) => [r.userId, [r.type, r.item]]))).toEqual({
      u_b: ["signin_completed", "hero-close-laptop"],
      u_a: ["signin_completed", "hero-current"],
    });
  });
});
