import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createTestDb, customDomains, eq, podEvents, user, type Database } from "@podway/db";
import { CustomDomainService, type DnsResolver } from "../src/custom-domains.js";

const EDGE = { cnameTarget: "cname.podway.cloud", anycastIp: "76.76.21.9" };
const resolver = (cname: string[], a: string[], txt: string[]): DnsResolver => ({
  resolveCname: async () => cname,
  resolveA: async () => a,
  resolveTxt: async () => txt,
});

describe("CustomDomainService (add-custom-domains)", () => {
  let db: Database;
  let close: () => Promise<void>;
  let svc: CustomDomainService;

  beforeEach(async () => {
    ({ db, close } = await createTestDb());
    svc = new CustomDomainService(db, { cnameTarget: "cname.podway.cloud", anycastIp: "76.76.21.9" });
  });
  afterEach(async () => close && (await close()));

  it("adds a subdomain (pending), lists it, and shows CNAME + TXT records", async () => {
    const r = await svc.add("owner1", "pod1", "  App.ACME.com  ");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.domain.hostname).toBe("app.acme.com"); // normalized
    expect(r.domain.recordType).toBe("cname");
    expect(r.domain.status).toBe("pending");

    expect(await svc.listForPod("pod1")).toHaveLength(1);

    const recs = svc.dnsRecordsFor(r.domain);
    expect(recs.find((x) => x.type === "CNAME")?.value).toBe("cname.podway.cloud");
    expect(recs.find((x) => x.type === "TXT")?.value).toBe(r.domain.verifyToken);
    expect(recs.find((x) => x.type === "A")).toBeUndefined();
  });

  it("checks each record, and finds a TXT the owner put at a wrong name", async () => {
    const r = await svc.add("o", "p", "crm.ogo.co.il");
    if (!r.ok) throw new Error(r.error);
    const tok = r.domain.verifyToken;
    const byName = (m: Record<string, string[]>) => async (n: string) => m[n] ?? [];
    const mk = (txt: Record<string, string[]>) =>
      new CustomDomainService(db, EDGE, {
        resolveCname: byName({ "crm.ogo.co.il": ["cname.podway.cloud."] }),
        resolveA: async () => [],
        resolveTxt: byName(txt),
      });
    // The old hint made owners type "_podway-challenge.crm.ogo"; the provider appends the zone.
    const wrong = await mk({ "_podway-challenge.crm.ogo.ogo.co.il": [tok] }).checkRecords(r.domain, "ogo.co.il");
    expect(wrong).toEqual({ pointer: true, txt: false, aaaaMissing: false, txtAt: "_podway-challenge.crm.ogo.ogo.co.il" });
    const right = await mk({ "_podway-challenge.crm.ogo.co.il": [tok] }).checkRecords(r.domain, "ogo.co.il");
    expect(right).toEqual({ pointer: true, txt: true, aaaaMissing: false, txtAt: null });
  });

  it("every removal leaves a pod_events row and an ops alert (who + when)", async () => {
    const sent: string[] = [];
    const audited = new CustomDomainService(db, EDGE, undefined, undefined, async (t) => void sent.push(t));
    await db.insert(user).values({ id: "o", name: "Olga", email: "o@example.com" });
    const a = await audited.add("o", "p", "school.acme.com");
    const b = await audited.add("o", "p2", "two.acme.com");
    if (!a.ok || !b.ok) throw new Error("add failed");
    await audited.remove("o", a.domain.id);
    await audited.removeForPod("p2", "Two");
    const rows = await db.select().from(podEvents);
    expect(rows.map((r) => [r.podId, r.type, (r.meta as { hostname: string; by: string }).hostname, (r.meta as { by: string }).by])).toEqual([
      ["p", "domain_removed", "school.acme.com", "o"],
      ["p2", "domain_removed", "two.acme.com", "pod_deleted"],
    ]);
    expect(typeof (rows[0].meta as { at: unknown }).at).toBe("string");
    expect(sent).toEqual([
      "Custom domain removed: school.acme.com from pod [p] by Olga\nWhat to do: Nothing — for the record.",
      "Custom domain removed: two.acme.com from pod Two [p2] by pod deleted\nWhat to do: Nothing — for the record.",
    ]);
    // A remove by someone who does not own it deletes nothing, so it records nothing.
    const c = await audited.add("o", "p", "c.acme.com");
    if (!c.ok) throw new Error(c.error);
    await audited.remove("intruder", c.domain.id);
    expect(sent).toHaveLength(2);
  });

  it("classifies an apex domain as an A record", async () => {
    const r = await svc.add("o", "p", "acme.com");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.domain.recordType).toBe("a");
    expect(svc.dnsRecordsFor(r.domain).find((x) => x.type === "A")?.value).toBe("76.76.21.9");
  });

  it("rejects an invalid hostname and a duplicate", async () => {
    expect((await svc.add("o", "p", "not a domain")).ok).toBe(false);
    expect((await svc.add("o", "p", "x.acme.com")).ok).toBe(true);
    expect((await svc.add("o2", "p2", "x.acme.com")).ok).toBe(false); // already claimed
  });

  it("removes a domain (scoped to its owner) and frees the hostname", async () => {
    const r = await svc.add("o", "p", "y.acme.com");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    await svc.remove("o", r.domain.id);
    expect(await svc.listForPod("p")).toHaveLength(0);
    // hostname freed → re-addable
    expect((await svc.add("o", "p", "y.acme.com")).ok).toBe(true);
  });

  it("removeForPod revokes the cert and deletes ONLY that pod's domains (pod deleted)", async () => {
    const revoked: string[] = [];
    const certs = { issue: async () => {}, state: async () => "none" as const, revoke: async (h: string) => void revoked.push(h) };
    const s2 = new CustomDomainService(db, { cnameTarget: "cname.podway.site", anycastIp: "76.76.21.9" }, undefined, certs as never);
    await s2.add("o", "gone", "a.acme.com");
    await s2.add("o", "gone", "b.acme.com");
    await s2.add("o", "kept", "c.acme.com");
    await s2.removeForPod("gone");
    expect(revoked.sort()).toEqual(["a.acme.com", "b.acme.com"]);
    expect(await s2.listForPod("gone")).toHaveLength(0);
    expect(await s2.listForPod("kept")).toHaveLength(1);
    expect((await s2.add("o", "other", "a.acme.com")).ok).toBe(true); // hostname freed
  });
});

describe("CustomDomainService.verify (DNS check)", () => {
  let db2: Database;
  let close2: () => Promise<void>;
  beforeEach(async () => ({ db: db2, close: close2 } = await createTestDb()));
  afterEach(async () => close2 && (await close2()));

  it("waits (pending) while a new domain's records are missing, errors after an hour, verifies when CNAME + TXT match", async () => {
    const add = await new CustomDomainService(db2, EDGE).add("o", "p", "app.acme.com");
    expect(add.ok).toBe(true);
    if (!add.ok) return;
    const { id, verifyToken } = add.domain;

    // Just added, nothing resolves yet → still waiting for DNS, not an error (2026-12-13).
    const fresh = await new CustomDomainService(db2, EDGE, resolver([], [], [])).verify(id);
    expect(fresh?.status).toBe("pending");
    expect(fresh?.error).toBeNull();

    // An hour later and still nothing → error with the reason and the fix.
    await db2.update(customDomains).set({ createdAt: new Date(Date.now() - 61 * 60_000) }).where(eq(customDomains.id, id));
    const missing = await new CustomDomainService(db2, EDGE, resolver([], [], [])).verify(id);
    expect(missing?.status).toBe("error");
    expect(missing?.error).toMatch(/CNAME isn't pointing to us.*exact Name and Target/);

    // CNAME points to us + the ownership TXT is present → verifying (DNS confirmed).
    const ok = await new CustomDomainService(db2, EDGE, resolver(["cname.podway.cloud."], [], [verifyToken])).verify(id);
    expect(ok?.status).toBe("verifying");
    expect(ok?.verifiedAt).not.toBeNull();
  });

  it("verifies an apex domain via its A record", async () => {
    const add = await new CustomDomainService(db2, EDGE).add("o", "p", "acme.com");
    expect(add.ok).toBe(true);
    if (!add.ok) return;
    const ok = await new CustomDomainService(db2, EDGE, resolver([], ["76.76.21.9"], [add.domain.verifyToken])).verify(add.domain.id);
    expect(ok?.status).toBe("verifying");
  });
});

describe("dnsZoneOf", () => {
  it("finds the real zone for a co.il style domain, so the record Name is 'crm', not 'crm.ogo'", async () => {
    const { dnsZoneOf } = await import("../src/custom-domains.js");
    const ns = async (n: string) => (["ogo.co.il", "co.il", "il", "acme.com", "com"].includes(n) ? ["ns1.example"] : []);
    expect(await dnsZoneOf("crm.ogo.co.il", ns)).toBe("ogo.co.il");
    expect(await dnsZoneOf("app.acme.com", ns)).toBe("acme.com");
    expect(await dnsZoneOf("app.nowhere.io", async () => [])).toBe("nowhere.io");
  });
});
