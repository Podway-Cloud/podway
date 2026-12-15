import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { flushSignup, isSignupSession, sendGaEvent, signupMethod } from "@/lib/ga-events";

const T0 = Date.parse("2026-11-01T10:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();

describe("isSignupSession — new account vs returning sign-in", () => {
  it("the session that created the account is a sign-up", () => {
    expect(isSignupSession(iso(T0), iso(T0 + 2_000), T0 + 5_000)).toBe(true);
  });
  it("a later sign-in of the same account is not (even minutes after sign-up)", () => {
    expect(isSignupSession(iso(T0), iso(T0 + 10 * 60_000), T0 + 10 * 60_000)).toBe(false);
  });
  it("an old account is never a sign-up", () => {
    expect(isSignupSession(iso(T0 - 30 * 86_400_000), iso(T0), T0)).toBe(false);
  });
  it("the sign-up session stops qualifying after a day", () => {
    expect(isSignupSession(iso(T0), iso(T0 + 1_000), T0 + 25 * 3_600_000)).toBe(false);
  });
  it("missing timestamps → no sign-up", () => {
    expect(isSignupSession(undefined, iso(T0), T0)).toBe(false);
  });
});

describe("signupMethod", () => {
  it("maps better-auth providers to a GA method", () => {
    expect(signupMethod(["github"])).toBe("github");
    expect(signupMethod(["google"])).toBe("google");
    expect(signupMethod(["credential"])).toBe("email");
  });
});

describe("GA event queue (consent-gated, survives reloads)", () => {
  let calls: unknown[][];
  let store: Map<string, string>;
  const g = globalThis as Record<string, unknown>;
  const setConsent = (v: string | null) => {
    g.document = { cookie: v ? `pb-cookie-consent=${v}` : "" };
  };
  const loadGtag = () => {
    (g.window as { gtag?: unknown }).gtag = (...a: unknown[]) => void calls.push(a);
  };
  const named = (n: string) => calls.filter((c) => c[1] === n);

  beforeEach(() => {
    calls = [];
    store = new Map();
    g.window = {};
    g.localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
    setConsent("granted");
  });
  afterEach(() => {
    delete g.window;
    delete g.document;
    delete g.localStorage;
  });

  it("waits for gtag (OAuth landing: effect runs before the tag loads), then sends sign_up once", () => {
    expect(flushSignup("u1", "github")).toBe(false);
    expect(calls).toHaveLength(0);
    loadGtag();
    expect(flushSignup("u1", "github")).toBe(true);
    expect(named("sign_up")).toEqual([["event", "sign_up", { method: "github" }]]);
    // Next page load / poll tick: nothing re-sent.
    expect(flushSignup("u1", "github")).toBe(true);
    expect(named("sign_up")).toHaveLength(1);
    expect(named("conversion")).toHaveLength(1);
  });

  it("without consent: no sign_up (Ads conversion only), queued until Accept", () => {
    setConsent(null);
    loadGtag();
    expect(flushSignup("u1", "google")).toBe(false);
    expect(named("sign_up")).toHaveLength(0);
    expect(named("conversion")).toHaveLength(1);
    setConsent("denied");
    expect(flushSignup("u1", "google")).toBe(false);
    expect(named("sign_up")).toHaveLength(0);
    setConsent("granted");
    expect(flushSignup("u1", "google")).toBe(true);
    expect(named("sign_up")).toHaveLength(1);
    expect(named("conversion")).toHaveLength(1);
  });

  it("sendGaEvent (pod_created) sends only with consent and a loaded tag", () => {
    expect(sendGaEvent("pod_created", { environment: "x" })).toBe(false);
    loadGtag();
    setConsent("denied");
    expect(sendGaEvent("pod_created", { environment: "x" })).toBe(false);
    setConsent("granted");
    expect(sendGaEvent("pod_created", { environment: "x" })).toBe(true);
    expect(calls).toEqual([["event", "pod_created", { environment: "x" }]]);
  });
});
