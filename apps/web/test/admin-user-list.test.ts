import { describe, expect, it } from "vitest";
import { listUsers, parseUserQuery } from "../lib/admin-user-list";
import type { AdminUserDetail } from "../lib/access";

const u = (o: Partial<AdminUserDetail>): AdminUserDetail =>
  ({ id: o.email!, email: "x@y", name: "", emailVerified: true, createdAt: "2026-11-01T00:00:00Z", lastLoginAt: null, loginCount: 0, lastIp: null, lastSessionMs: null, podCount: 0, claudeConnected: false, ref: null, freeOffer: null, freeOfferSince: null, hasCard: false, providers: ["google"], github: null, ...o }) as AdminUserDetail;

const users = [
  u({ email: "a@x", name: "Ann", createdAt: "2026-10-28T00:00:00Z", podCount: 1, claudeConnected: false }),
  u({ email: "b@x", name: "Bob", createdAt: "2026-11-03T00:00:00Z", podCount: 2, claudeConnected: true, hasCard: true }),
  u({ email: "c@x", name: "Cat", createdAt: "2026-11-02T00:00:00Z" }),
];

describe("admin users list", () => {
  it("defaults to newest registered first", () => {
    expect(listUsers(users, parseUserQuery({})).rows.map((r) => r.name)).toEqual(["Bob", "Cat", "Ann"]);
  });
  it("sorts by a column in both directions", () => {
    expect(listUsers(users, parseUserQuery({ sort: "pods", dir: "desc" })).rows.map((r) => r.name)).toEqual(["Bob", "Ann", "Cat"]);
    expect(listUsers(users, parseUserQuery({ sort: "user", dir: "asc" })).rows.map((r) => r.name)).toEqual(["Ann", "Bob", "Cat"]);
  });
  it("'No Claude yet' = has a pod but no signed-in agent; chip counts follow the search", () => {
    const r = listUsers(users, parseUserQuery({ f: "noClaude" }));
    expect(r.rows.map((x) => x.name)).toEqual(["Ann"]);
    expect(r.counts).toMatchObject({ all: 3, pod: 2, noClaude: 1, card: 1 });
    expect(listUsers(users, parseUserQuery({ q: "bo" })).counts.all).toBe(1);
  });
  it("ignores an unknown sort/filter instead of failing", () => {
    expect(parseUserQuery({ sort: "drop table", f: "?" })).toMatchObject({ sort: "registered", filter: "all" });
  });
});
