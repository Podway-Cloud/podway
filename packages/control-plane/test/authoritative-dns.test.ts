import { describe, expect, it } from "vitest";
import { authoritativeDnsResolver, type DnsResolver } from "../src/custom-domains.js";

const stale: DnsResolver = {
  // the caching resolver still remembers "not found"
  resolveCname: async () => [],
  resolveA: async () => [],
  resolveTxt: async () => [],
  resolveAAAA: async () => [],
};

function setup(over: { nsFails?: boolean; atFails?: boolean } = {}) {
  const nsAsked: string[] = [];
  const servers: string[][] = [];
  const r = authoritativeDnsResolver({
    resolveNs: async (n) => {
      nsAsked.push(n);
      if (over.nsFails) throw new Error("SERVFAIL");
      return n === "mgorsky.net" ? ["ns1.host.net", "ns2.host.net"] : [];
    },
    resolveIps: async (h) => (h === "ns1.host.net" ? ["192.0.2.1"] : ["192.0.2.2"]),
    at: (ips) => {
      servers.push(ips);
      const fail = async (): Promise<string[]> => { throw new Error("ECONNREFUSED"); };
      if (over.atFails) return { resolveCname: fail, resolveA: fail, resolveTxt: fail, resolveAAAA: fail };
      return {
        resolveCname: async (n) => (n === "observatory.mgorsky.net" ? ["cname.podway.site"] : []),
        resolveA: async () => [],
        resolveAAAA: async () => [],
        resolveTxt: async (n) => (n.startsWith("_podway-challenge.") ? ["pw-1"] : []),
      };
    },
    fallback: { ...stale, resolveTxt: async () => ["from-fallback"] },
  });
  return { r, nsAsked, servers };
}

describe("authoritative DNS lookup (stale negative cache, 2026-10-28)", () => {
  it("finds the zone by walking up, asks its nameservers, and caches the zone", async () => {
    const { r, nsAsked, servers } = setup();
    expect(await r.resolveTxt("_podway-challenge.observatory.mgorsky.net")).toEqual(["pw-1"]);
    expect(nsAsked).toEqual(["_podway-challenge.observatory.mgorsky.net", "observatory.mgorsky.net", "mgorsky.net"]);
    expect(servers[0]).toEqual(["192.0.2.1", "192.0.2.2"]);
    expect(await r.resolveCname("observatory.mgorsky.net")).toEqual(["cname.podway.site"]);
    expect(nsAsked.filter((n) => n === "mgorsky.net")).toHaveLength(1); // the zone came from the cache
  });

  it("an authoritative 'no such record' is the answer, not a reason to ask the stale resolver", async () => {
    const { r } = setup();
    expect(await r.resolveTxt("other.mgorsky.net")).toEqual([]);
  });

  it("falls back to the system resolver when the authoritative path fails", async () => {
    expect(await setup({ atFails: true }).r.resolveTxt("_podway-challenge.observatory.mgorsky.net")).toEqual(["from-fallback"]);
    expect(await setup({ nsFails: true }).r.resolveTxt("_podway-challenge.observatory.mgorsky.net")).toEqual(["from-fallback"]);
  });
});
