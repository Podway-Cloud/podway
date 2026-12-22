import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createTestDb, customDomains, eq, type Database } from "@podway/db";
import { CustomDomainService, type DnsResolver } from "../src/custom-domains.js";
import { certReason, FlyCertIssuer, noCertIssuer, type CertIssuer, type CertState } from "../src/cert-issuer.js";

const EDGE = { cnameTarget: "cname.podway.cloud", anycastIp: "37.16.21.185" };
const goodDns = (token: string): DnsResolver => ({
  resolveCname: async () => ["cname.podway.cloud"],
  resolveA: async () => ["37.16.21.185"],
  resolveTxt: async () => [token],
});
const badDns: DnsResolver = {
  resolveCname: async () => [],
  resolveA: async () => [],
  resolveTxt: async () => [],
};

/** A CertIssuer that records calls and lets a test drive the edge's answer. */
function fakeIssuer(initial: CertState = "pending") {
  const calls: string[] = [];
  let state = initial;
  const issuer: CertIssuer = {
    async issue(h) {
      calls.push(`issue:${h}`);
    },
    async state() {
      return state;
    },
    async revoke(h) {
      calls.push(`revoke:${h}`);
    },
  };
  return { issuer, calls, set: (s: CertState) => (state = s) };
}

describe("custom domains — a domain is live because HTTPS works, not because DNS is right", () => {
  let db: Database;
  let close: () => Promise<void>;
  beforeEach(async () => ({ db, close } = await createTestDb()));
  afterEach(async () => close && (await close()));

  async function seed(f: ReturnType<typeof fakeIssuer>, dns?: DnsResolver) {
    const probe = new CustomDomainService(db, EDGE);
    const added = await probe.add("o1", "pod1", "app.acme.com");
    if (!added.ok) throw new Error(added.error);
    const svc = new CustomDomainService(db, EDGE, dns ?? goodDns(added.domain.verifyToken), f.issuer);
    return { svc, id: added.domain.id };
  }

  it("asks the edge for a certificate the moment DNS checks out", async () => {
    const f = fakeIssuer();
    const { svc, id } = await seed(f);
    const d = await svc.verify(id);
    expect(d?.status).toBe("verifying");
    expect(f.calls).toContain("issue:app.acme.com");
  });

  it("does NOT ask for a certificate while DNS is still wrong", async () => {
    const f = fakeIssuer();
    const { svc, id } = await seed(f, badDns);
    const d = await svc.verify(id);
    expect(d?.status).toBe("pending"); // fresh domain: waiting for DNS, not an error
    expect(f.calls).toHaveLength(0);
  });

  it("stays `verifying` while the cert is pending — correct DNS is NOT a working site", async () => {
    const f = fakeIssuer("pending");
    const { svc, id } = await seed(f);
    await svc.verify(id);
    const d = await svc.refreshCert(id);
    expect(d?.status).toBe("verifying");
    expect(d?.certStatus).not.toBe("issued");
  });

  it("goes live only once the edge reports the certificate issued", async () => {
    const f = fakeIssuer("pending");
    const { svc, id } = await seed(f);
    await svc.verify(id);
    expect((await svc.refreshCert(id))?.status).toBe("verifying");
    f.set("issued");
    const d = await svc.refreshCert(id);
    expect(d?.status).toBe("active");
    expect(d?.certStatus).toBe("issued");
  });

  it("reports a failed certificate as an error the owner can act on", async () => {
    const f = fakeIssuer("failed");
    const { svc, id } = await seed(f);
    await svc.verify(id);
    const d = await svc.refreshCert(id);
    expect(d?.status).toBe("error");
    expect(d?.certStatus).toBe("failed");
    expect(d?.error).toMatch(/certificate/i);
  });

  it("an unreachable edge changes NOTHING — it must not look like failure", async () => {
    const f = fakeIssuer("pending");
    const { svc, id } = await seed(f);
    await svc.verify(id);
    const broken = new CustomDomainService(db, EDGE, goodDns("x"), {
      issue: async () => {},
      state: async () => {
        throw new Error("fly is down");
      },
      revoke: async () => {},
    });
    const d = await broken.refreshCert(id);
    expect(d?.status).toBe("verifying"); // unchanged, not "error"
  });

  it("revokes the certificate when the owner removes the domain", async () => {
    const f = fakeIssuer("issued");
    const { svc, id } = await seed(f);
    await svc.remove("o1", id);
    expect(f.calls).toContain("revoke:app.acme.com");
    expect(await svc.listForPod("pod1")).toHaveLength(0);
  });

  it("does not revoke on a removal by someone who does not own it", async () => {
    const f = fakeIssuer("issued");
    const { svc, id } = await seed(f);
    await svc.remove("someone-else", id);
    expect(f.calls.filter((c) => c.startsWith("revoke"))).toHaveLength(0);
    expect(await svc.listForPod("pod1")).toHaveLength(1); // still there
  });

  it("with the default no-op issuer a domain can NEVER reach active", async () => {
    const probe = new CustomDomainService(db, EDGE);
    const added = await probe.add("o1", "pod2", "b.acme.com");
    if (!added.ok) throw new Error(added.error);
    const svc = new CustomDomainService(db, EDGE, goodDns(added.domain.verifyToken), noCertIssuer);
    await svc.verify(added.domain.id);
    expect((await svc.refreshCert(added.domain.id))?.status).toBe("verifying");
  });
});

describe("FlyCertIssuer reads Fly's human-facing status honestly", () => {
  const issuerWith = (clientStatus: string | null) =>
    new FlyCertIssuer("app", "tok", "https://fly.test/graphql", (async () =>
      new Response(JSON.stringify({ data: { app: { certificate: clientStatus === null ? null : { clientStatus } } } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch);

  it("maps Fly's real 'Ready' to issued", async () => {
    expect(await issuerWith("Ready").state("a.com")).toBe("issued");
  });

  it("treats an UNRECOGNISED status as pending, never failed", async () => {
    // A domain that is merely slow must not be reported to its owner as broken.
    expect(await issuerWith("Awaiting configuration").state("a.com")).toBe("pending");
    expect(await issuerWith("Some new status Fly invented").state("a.com")).toBe("pending");
  });

  it("maps a failure to failed, and an absent certificate to none", async () => {
    expect(await issuerWith("Verification failed").state("a.com")).toBe("failed");
    expect(await issuerWith(null).state("a.com")).toBe("none");
  });
});

describe("routing lookup — only a LIVE domain serves", () => {
  let db: Database;
  let close: () => Promise<void>;
  beforeEach(async () => ({ db, close } = await createTestDb()));
  afterEach(async () => close && (await close()));

  async function domainInState(f: ReturnType<typeof fakeIssuer>, host = "app.acme.com") {
    const probe = new CustomDomainService(db, EDGE);
    const added = await probe.add("o1", "pod-abc", host);
    if (!added.ok) throw new Error(added.error);
    const svc = new CustomDomainService(db, EDGE, goodDns(added.domain.verifyToken), f.issuer);
    return { svc, id: added.domain.id };
  }

  it("a PENDING domain does not resolve — nothing has been verified", async () => {
    const { svc } = await domainInState(fakeIssuer());
    expect(await svc.activePodFor("app.acme.com")).toBeNull();
  });

  it("a VERIFYING domain does not resolve — the cert isn't issued, so a visitor would get a TLS error", async () => {
    const f = fakeIssuer("pending");
    const { svc, id } = await domainInState(f);
    await svc.verify(id);
    await svc.refreshCert(id);
    expect(await svc.activePodFor("app.acme.com")).toBeNull();
  });

  it("an ACTIVE domain resolves to its pod", async () => {
    const f = fakeIssuer("issued");
    const { svc, id } = await domainInState(f);
    await svc.verify(id);
    await svc.refreshCert(id);
    expect(await svc.activePodFor("app.acme.com")).toBe("pod-abc");
  });

  it("matches case-insensitively and ignores stray whitespace, like a real Host header", async () => {
    const f = fakeIssuer("issued");
    const { svc, id } = await domainInState(f);
    await svc.verify(id);
    await svc.refreshCert(id);
    expect(await svc.activePodFor("  APP.Acme.COM ")).toBe("pod-abc");
  });

  it("an unknown hostname resolves to nothing", async () => {
    const f = fakeIssuer("issued");
    const { svc, id } = await domainInState(f);
    await svc.verify(id);
    await svc.refreshCert(id);
    expect(await svc.activePodFor("someone-elses-site.com")).toBeNull();
    expect(await svc.activePodFor("")).toBeNull();
  });
});

describe("the poller advances domains with nobody watching", () => {
  let db: Database;
  let close: () => Promise<void>;
  beforeEach(async () => ({ db, close } = await createTestDb()));
  afterEach(async () => close && (await close()));

  async function seed(host: string, f: ReturnType<typeof fakeIssuer>) {
    const probe = new CustomDomainService(db, EDGE);
    const added = await probe.add("o1", "pod1", host);
    if (!added.ok) throw new Error(added.error);
    return {
      svc: new CustomDomainService(db, EDGE, goodDns(added.domain.verifyToken), f.issuer),
      id: added.domain.id,
    };
  }

  it("takes a domain all the way from pending to LIVE without any owner action", async () => {
    const f = fakeIssuer("issued");
    const { svc } = await seed("app.acme.com", f);
    const r = await svc.pollPending();
    expect(r.checked).toBe(1);
    expect(r.nowActive).toEqual(["app.acme.com"]);
    // what the gateway needs to email the owner + message the pod
    expect(r.activated).toMatchObject([{ hostname: "app.acme.com", podId: "pod1", ownerId: "o1", status: "active" }]);
    expect(await svc.activePodFor("app.acme.com")).toBe("pod1");
  });

  it("this is the exact bug: the cert lands AFTER the owner closes the tab", async () => {
    const f = fakeIssuer("pending");
    const { svc, id } = await seed("app.acme.com", f);
    await svc.verify(id); // the owner's last look — DNS is fine, cert is not ready
    expect((await svc.get(id))?.status).toBe("verifying");

    await svc.pollPending();
    expect((await svc.get(id))?.status).toBe("verifying"); // still not ready, still honest

    f.set("issued"); // Let's Encrypt finishes; nobody is watching
    const r = await svc.pollPending();
    expect(r.nowActive).toEqual(["app.acme.com"]);
    expect((await svc.get(id))?.status).toBe("active");
  });

  it("NEVER touches an active or disabled domain — a sweep must not un-publish a working site", async () => {
    const f = fakeIssuer("issued");
    const { svc, id } = await seed("app.acme.com", f);
    await svc.pollPending();
    expect((await svc.get(id))?.status).toBe("active");

    // the edge now reports nonsense; an active domain must not be dragged backwards by a sweep
    f.set("none");
    const r = await svc.pollPending();
    expect(r.checked).toBe(0); // active is not even looked at
    expect((await svc.get(id))?.status).toBe("active");
  });

  it("one broken domain does not stop the others — the broken one is the likely one", async () => {
    const good = fakeIssuer("issued");
    await seed("a.acme.com", good);
    await seed("b.acme.com", good);
    const probe = new CustomDomainService(db, EDGE);
    const rows = await probe.listForPod("pod1");
    const svc = new CustomDomainService(db, EDGE, goodDns(rows[0]!.verifyToken), {
      issue: async (h) => {
        if (h === "a.acme.com") throw new Error("fly refused");
      },
      state: async (h) => (h === "a.acme.com" ? (() => { throw new Error("boom"); })() : "issued"),
      revoke: async () => {},
    });
    const r = await svc.pollPending();
    expect(r.checked).toBe(2); // both were attempted despite the first throwing
  });

  it("is bounded, so a large backlog cannot make one sweep run forever", async () => {
    const f = fakeIssuer("pending");
    for (let i = 0; i < 6; i++) await seed(`h${i}.acme.com`, f);
    const { svc } = await seed("last.acme.com", f);
    const r = await svc.pollPending({ limit: 3 });
    expect(r.checked).toBe(3);
  });
});

// 2026-10-18 (Ulpan, ulpan-ivrit.de): every domain sat on "Verifying" because the app's Fly token could not
// see the gateway app, and the error was swallowed. A real failure must be visible; "no cert yet" is not one.
describe("Fly cert state: 'no certificate yet' vs a real failure", () => {
  const issuerAnswering = (errors: string[]) =>
    new FlyCertIssuer("podway-gateway", "tok", "https://fly.test/graphql", (async () =>
      new Response(JSON.stringify({ data: { app: null }, errors: errors.map((message) => ({ message })) }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch);

  it("treats 'Could not find AppCertificate' as none (not issued yet)", async () => {
    expect(await issuerAnswering(["Could not find AppCertificate"]).state("a.com")).toBe("none");
  });

  it("throws on a token that cannot see the app, so the caller logs it", async () => {
    await expect(issuerAnswering(['Could not find App "podway-gateway"']).state("a.com")).rejects.toThrow(/Could not find App/);
  });
});

describe("custom domains — DNS changed back while Verifying", () => {
  let db: Database;
  let close: () => Promise<void>;
  beforeEach(async () => ({ db, close } = await createTestDb()));
  afterEach(async () => close && (await close()));

  it("a verifying domain whose A record now points elsewhere shows an error instead of Verifying forever", async () => {
    const f = fakeIssuer("pending");
    const probe = new CustomDomainService(db, EDGE);
    const added = await probe.add("o1", "pod1", "acme.com");
    if (!added.ok) throw new Error(added.error);
    await new CustomDomainService(db, EDGE, goodDns(added.domain.verifyToken), f.issuer).verify(added.domain.id);
    expect((await probe.get(added.domain.id))?.status).toBe("verifying");

    await new CustomDomainService(db, EDGE, badDns, f.issuer).pollPending(); // pointed back at the old host
    const d = await probe.get(added.domain.id);
    expect(d?.status).toBe("error");
    expect(d?.error).toMatch(/A record isn't pointing to us/);
  });
});

describe("custom domains — bare domain + www on one pod (2026-10-18)", () => {
  let db: Database;
  let close: () => Promise<void>;
  beforeEach(async () => ({ db, close } = await createTestDb()));
  afterEach(async () => close && (await close()));

  it("the main name serves the pod; the second name redirects to it", async () => {
    const probe = new CustomDomainService(db, EDGE);
    const main = await probe.add("o1", "pod1", "www.acme.com");
    const alias = await probe.add("o1", "pod1", "acme.com", { redirectTo: "www.acme.com" });
    if (!main.ok || !alias.ok) throw new Error("add failed");
    expect(alias.domain.redirectTo).toBe("www.acme.com");
    const dns: DnsResolver = {
      resolveCname: async () => ["cname.podway.cloud"],
      resolveA: async () => ["37.16.21.185"],
      resolveTxt: async () => [main.domain.verifyToken, alias.domain.verifyToken],
    };
    const svc = new CustomDomainService(db, EDGE, dns, fakeIssuer("issued").issuer);
    const r = await svc.pollPending();
    expect(r.nowActive.sort()).toEqual(["acme.com", "www.acme.com"]);
    expect(await svc.routeFor("www.acme.com")).toEqual({ podId: "pod1" });
    expect(await svc.routeFor("acme.com")).toEqual({ redirect: "www.acme.com" });
    expect(await svc.routeFor("other.com")).toBeNull();
  });
});

// 2026-10-18: Fly issues a bare domain's certificate only with an AAAA record to the edge too (the A record
// alone left ulpan-ivrit.de "Not verified"). The wizard shows it, and the DNS check asks for it.
describe("custom domains — a bare domain needs the AAAA record", () => {
  let db: Database;
  let close: () => Promise<void>;
  beforeEach(async () => ({ db, close } = await createTestDb()));
  afterEach(async () => close && (await close()));
  const EDGE6 = { ...EDGE, anycastIp6: "2a09:8280:1::182:9d9c:0" };

  it("shows an AAAA record for a bare domain (and none for a subdomain)", async () => {
    const svc = new CustomDomainService(db, EDGE6);
    const apex = await svc.add("o", "p", "acme.com");
    const sub = await svc.add("o", "p", "app.acme.com");
    if (!apex.ok || !sub.ok) throw new Error("add failed");
    expect(svc.dnsRecordsFor(apex.domain).find((r) => r.type === "AAAA")?.value).toBe("2a09:8280:1::182:9d9c:0");
    expect(svc.dnsRecordsFor(sub.domain).find((r) => r.type === "AAAA")).toBeUndefined();
  });

  it("says the AAAA record is missing instead of Verifying forever", async () => {
    const probe = new CustomDomainService(db, EDGE6);
    const added = await probe.add("o", "p", "acme.com");
    if (!added.ok) throw new Error(added.error);
    const noAaaa: DnsResolver = { ...goodDns(added.domain.verifyToken), resolveAAAA: async () => [] };
    // Past the "waiting for DNS" hour — a fresh domain would still be pending.
    await db.update(customDomains).set({ createdAt: new Date(Date.now() - 61 * 60_000) }).where(eq(customDomains.id, added.domain.id));
    const d = await new CustomDomainService(db, EDGE6, noAaaa, fakeIssuer().issuer).verify(added.domain.id);
    expect(d?.status).toBe("error");
    expect(d?.error).toMatch(/AAAA record/);
    const withAaaa: DnsResolver = { ...goodDns(added.domain.verifyToken), resolveAAAA: async () => ["2a09:8280:1::182:9d9c:0"] };
    expect((await new CustomDomainService(db, EDGE6, withAaaa, fakeIssuer().issuer).verify(added.domain.id))?.status).toBe("verifying");
  });
});

// 2026-12-22: a domain sat on "Being issued" while the edge already said its CAA records blocked it.
describe("custom domains — why a certificate is stuck", () => {
  let db: Database;
  let close: () => Promise<void>;
  beforeEach(async () => ({ db, close } = await createTestDb()));
  afterEach(async () => close && (await close()));

  const VALUE = 'issue "letsencrypt.org; accounturi=https://acme-v02.api.letsencrypt.org/acme/acct/123"';
  const CAA = {
    errorCode: "CAA_RECORD_MISSING_FLY",
    message: "CAA records for Let's Encrypt are missing Fly's account URI",
    remediation: `Update your CAA record to include '${VALUE}'`,
  };
  /** The real issuer over a fake edge whose answer the test drives. */
  function edge() {
    const answer = { clientStatus: "Awaiting configuration", validationErrors: [] as object[], down: false };
    const issuer = new FlyCertIssuer("app", "tok", "https://fly.test/graphql", (async (_u: string, init: RequestInit) => {
      const reads = String(init.body).includes("validationErrors");
      if (reads && answer.down) return new Response("", { status: 500 });
      return Response.json({ data: { app: { certificate: answer } } });
    }) as unknown as typeof fetch);
    return { answer, issuer };
  }
  async function seed(issuer: CertIssuer) {
    const added = await new CustomDomainService(db, EDGE).add("o1", "pod1", "app.acme.com");
    if (!added.ok) throw new Error(added.error);
    return { svc: new CustomDomainService(db, EDGE, goodDns(added.domain.verifyToken), issuer), id: added.domain.id };
  }

  it("CAA: says what to delete or add, stays verifying, keeps the reason between polls, clears it when issued", async () => {
    const { answer, issuer } = edge();
    answer.validationErrors = [{ errorCode: "DNS_TIMEOUT", message: "DNS resolution timed out", remediation: null }, CAA];
    const { svc, id } = await seed(issuer);
    await svc.pollPending();
    const d = await svc.get(id);
    expect(d?.status).toBe("verifying");
    const [reason, value] = d!.error!.split("\n");
    expect(reason).toMatch(/Delete the CAA records you added at your DNS provider, or add this one/);
    expect(reason).not.toMatch(/fly/i);
    expect(value).toBe(VALUE);

    expect((await svc.verify(id))?.error).toBe(d!.error); // the DNS half of a poll must not blank it
    answer.down = true; // an unreadable reason keeps the last one
    await svc.pollPending();
    expect((await svc.get(id))?.error).toBe(d!.error);
    answer.down = false;

    answer.clientStatus = "Ready"; // the poller never stopped
    expect((await svc.pollPending()).nowActive).toEqual(["app.acme.com"]);
    expect((await svc.get(id))?.error).toBeNull();
  });

  it("clears the reason when the edge no longer reports one", async () => {
    const { answer, issuer } = edge();
    answer.validationErrors = [CAA];
    const { svc, id } = await seed(issuer);
    await svc.pollPending();
    expect((await svc.get(id))?.error).toBeTruthy();
    answer.validationErrors = [];
    await svc.pollPending();
    expect(await svc.get(id)).toMatchObject({ status: "verifying", error: null });
  });

  it("CAA without a value to copy still says what to delete", () => {
    expect(certReason([{ ...CAA, errorCode: "CAA_RECORD_INVALID", remediation: null }])).toMatch(/Delete the CAA records you added at your DNS provider\.$/);
  });

  it("an unknown code shows the provider's message as plain text, without the provider's name", () => {
    const say = (message: string) => certReason([{ errorCode: "SOMETHING_NEW", message, remediation: "run fly ips" }]);
    expect(say("Let's Encrypt rate limit exceeded.\n Try later")).toBe("Let's Encrypt rate limit exceeded. Try later");
    expect(say("Record is missing Fly's account URI")).toBe("Record is missing the certificate service's account URI");
    expect(say("Point it at x.fly.dev")).toBe("Point it at x.fly.dev"); // a value is left alone
    expect(certReason([])).toBeNull();
  });
});
