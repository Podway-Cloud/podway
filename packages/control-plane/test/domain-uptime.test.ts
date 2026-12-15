import { describe, expect, it } from "vitest";
import { createTestDb, user, customDomains } from "@podway/db";
import { FakeProvider } from "@podway/provider";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DomainUptimeWatch,
  isPlatformProblem,
  uptimePct,
  uptimeProblem,
  type UptimeDomain,
  type UptimeProbe,
  type UptimeState,
} from "../src/domain-uptime.js";
import { PodService } from "../src/service.js";
import { DrizzlePodStore } from "../src/drizzle-store.js";
import { CustomDomainService } from "../src/custom-domains.js";

const envRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "environments");
const T0 = Date.UTC(2026, 11, 3, 5, 0);
const MIN = 60_000;
const ok: UptimeProbe = { status: 200, ms: 300, error: null };
const slow: UptimeProbe = { status: 200, ms: 7100, error: null };
const timeout: UptimeProbe = { status: null, ms: 10_000, error: "timeout" };

describe("uptime rules", () => {
  it("unhealthy = no answer, a non-2xx/3xx status (or not the expected one), or over 5 s", () => {
    expect(uptimeProblem(ok, null)).toBeNull();
    expect(uptimeProblem({ status: 301, ms: 100, error: null }, null)).toBeNull();
    expect(uptimeProblem({ status: 502, ms: 100, error: null }, null)).toBe("it answered with error 502");
    expect(uptimeProblem({ status: 404, ms: 100, error: null }, null)).toBe("it answered with error 404");
    expect(uptimeProblem({ status: 302, ms: 100, error: null }, 200)).toBe("it answered with status 302, not 200");
    expect(uptimeProblem({ status: 401, ms: 100, error: null }, 401)).toBeNull();
    expect(uptimeProblem(slow, null)).toBe("it took 7.1 seconds to answer");
    expect(uptimeProblem({ status: 200, ms: 5000, error: null }, null)).toBeNull();
    expect(uptimeProblem(timeout, null)).toBe("it did not answer in 10 seconds");
    expect(uptimeProblem({ status: null, ms: 40, error: "ECONNREFUSED" }, null)).toBe("it did not answer (ECONNREFUSED)");
  });

  it("a platform problem = 3+ failing, or 2+ failing that are at least half of those checked", () => {
    expect(isPlatformProblem(1, 1)).toBe(false); // one site down alone is that site's problem
    expect(isPlatformProblem(1, 2)).toBe(false);
    expect(isPlatformProblem(2, 2)).toBe(true);
    expect(isPlatformProblem(2, 4)).toBe(true);
    expect(isPlatformProblem(2, 5)).toBe(false);
    expect(isPlatformProblem(3, 40)).toBe(true);
  });

  it("24 h uptime % counts only the last day of checks", () => {
    const now = T0;
    const s = { h: [[Math.floor((now - 2 * 86_400_000) / MIN), 0], [Math.floor(now / MIN) - 10, 1], [Math.floor(now / MIN) - 5, 0], [Math.floor(now / MIN), 1], [Math.floor(now / MIN), 1]] } as UptimeState;
    expect(uptimePct(s, now)).toBe(75);
    expect(uptimePct(null, now)).toBeNull();
  });
});

/** A watch over in-memory rows; `events` stands in for PodService.uptimeEvent with its 24 h email gate. */
function harness(domains: Omit<UptimeDomain, "state" | "podName" | "path" | "expectStatus">[]) {
  let t = T0;
  const probes = new Map<string, UptimeProbe>();
  const states = new Map<string, UptimeState>();
  const urls: string[] = [];
  const emails: string[] = [];
  const ops: string[] = [];
  const events: { pod: string; type: string; emailed?: boolean; at: number }[] = [];
  let path: string | null = null;
  const w = new DomainUptimeWatch({
    listDomains: async () => domains.map((d) => ({ ...d, podName: "Dedistock", path, expectStatus: null, state: states.get(d.id) ?? null })),
    probe: async (url) => (urls.push(url), probes.get(new URL(url).hostname) ?? ok),
    save: async (id, s) => void states.set(id, s),
    event: async (pod, type) => {
      if (type === "uptime_up") return void events.push({ pod, type, at: t }), false;
      const emailed = !events.some((e) => e.pod === pod && e.emailed && t - e.at < 86_400_000);
      events.push({ pod, type, emailed, at: t });
      return emailed;
    },
    owner: async () => ({ name: "Ada", email: "ada@x.com", tz: "UTC" }),
    sendEmail: async (_to, subject, c) => void emails.push(`${subject} | ${c.paragraphs.join(" ")}`),
    notifyOps: async (text) => void ops.push(text),
    appUrl: "https://podway.io",
    now: () => t,
  });
  const round = async (minutes = 5) => {
    const r = await w.sweep();
    t += minutes * MIN;
    return r!;
  };
  return { w, probes, states, urls, emails, ops, events, round, setPath: (p: string | null) => (path = p), advance: (ms: number) => (t += ms) };
}

const one = [{ id: "d1", hostname: "dedistock.com", podId: "p1", ownerId: "u1" }];
const many = Array.from({ length: 6 }, (_, i) => ({ id: `d${i}`, hostname: `site${i}.com`, podId: `p${i}`, ownerId: "u1" }));

describe("custom-domain uptime watch", () => {
  it("2 unhealthy checks in a row → one incident, one email; recovery after > 10 min → one back-up email", async () => {
    const h = harness(one);
    h.probes.set("dedistock.com", slow);
    await h.round();
    expect(h.emails).toEqual([]); // one bad check is not an incident
    await h.round();
    expect(h.emails).toHaveLength(1);
    expect(h.emails[0]).toBe(
      "dedistock.com is down | Podway cannot open dedistock.com/: it took 7.1 seconds to answer. This started at 05:00 UTC. Podway checked it 2 times, 5 minutes apart. Open your pod and ask your AI agent to find the cause. Pod: Dedistock.",
    );
    await h.round();
    await h.round(); // still down: no repeat
    expect(h.emails).toHaveLength(1);
    expect(h.states.get("d1")!.downSince).toBe(new Date(T0).toISOString());
    h.probes.set("dedistock.com", ok);
    await h.round();
    expect(h.emails[1]).toBe(
      "dedistock.com is back up | Podway can open dedistock.com again. It answered in 0.3 seconds. It was down for 20 minutes, from 05:00 UTC to 05:20 UTC. You do not have to do anything. Pod: Dedistock.",
    );
    expect(h.events.map((e) => e.type)).toEqual(["uptime_down", "uptime_up"]);
    expect(h.states.get("d1")!.downSince).toBeNull();
  });

  it("a short incident (<= 10 min) closes on the timeline without a back-up email", async () => {
    const h = harness(one);
    h.probes.set("dedistock.com", timeout);
    await h.round();
    await h.round();
    h.probes.set("dedistock.com", ok);
    await h.round();
    expect(h.emails.map((e) => e.split(" | ")[0])).toEqual(["dedistock.com is down"]);
    expect(h.events.map((e) => e.type)).toEqual(["uptime_down", "uptime_up"]);
  });

  it("at most one down email per pod per 24 h, even across gateway restarts (state + events are durable)", async () => {
    const h = harness(one);
    const flap = async () => {
      h.probes.set("dedistock.com", timeout);
      await h.round();
      await h.round();
      h.probes.set("dedistock.com", ok);
      await h.round();
    };
    await flap();
    await flap(); // a second incident 15 min later: on the timeline, no email
    expect(h.events.filter((e) => e.type === "uptime_down")).toHaveLength(2);
    expect(h.emails.filter((e) => e.startsWith("dedistock.com is down"))).toHaveLength(1);
    h.advance(86_400_000);
    await flap();
    expect(h.emails.filter((e) => e.startsWith("dedistock.com is down"))).toHaveLength(2);
  });

  it("an incident the owner was not emailed about gets no back-up email", async () => {
    const h = harness(one);
    h.probes.set("dedistock.com", timeout);
    await h.round(); await h.round();
    h.probes.set("dedistock.com", ok);
    await h.round();
    h.probes.set("dedistock.com", timeout);
    await h.round(); await h.round(); await h.round(); await h.round(); // second, long incident — down email deduped
    h.probes.set("dedistock.com", ok);
    await h.round();
    expect(h.emails.map((e) => e.split(" | ")[0])).toEqual(["dedistock.com is down"]);
  });

  it("many sites failing in one round = a platform problem: no owner email, no incident, one ops alert (and a resolved line)", async () => {
    const h = harness(many);
    for (const d of many.slice(0, 4)) h.probes.set(d.hostname, slow);
    for (let i = 0; i < 10; i++) await h.round(); // 50 min of a throttled gateway
    expect(h.emails).toEqual([]);
    expect(h.events).toEqual([]);
    expect(h.ops).toHaveLength(1);
    expect(h.ops[0]).toContain("4 of 6 custom domains failed the same uptime check");
    expect(h.ops[0]).toMatch(/\nWhat to do: Check podway-gateway on Fly/);
    expect(h.states.get("d0")!.last!.problem).toBe("it took 7.1 seconds to answer"); // the cockpit still shows it
    h.probes.clear();
    await h.round();
    expect(h.ops).toHaveLength(2);
    expect(h.ops[1]).toContain("answer again after 50 min");
    expect(h.emails).toEqual([]);
  });

  it("one site failing among healthy ones is that site's incident", async () => {
    const h = harness(many);
    h.probes.set("site3.com", { status: 500, ms: 80, error: null });
    await h.round();
    await h.round();
    expect(h.ops).toEqual([]);
    expect(h.emails).toHaveLength(1);
    expect(h.emails[0]).toContain("site3.com is down");
  });

  it("checks the owner's path", async () => {
    const h = harness(one);
    h.setPath("/api/v1/offers?limit=1");
    await h.round();
    expect(h.urls).toEqual(["https://dedistock.com/api/v1/offers?limit=1"]);
  });

  it("runs checks in parallel up to the limit, and never two rounds at once", async () => {
    let inFlight = 0;
    let peak = 0;
    const release: (() => void)[] = [];
    const w = new DomainUptimeWatch({
      listDomains: async () => many.map((d) => ({ ...d, podName: null, path: null, expectStatus: null, state: null })),
      probe: async () => {
        peak = Math.max(peak, ++inFlight);
        await new Promise<void>((r) => release.push(r));
        inFlight--;
        return ok;
      },
      save: async () => undefined,
      event: async () => false,
      owner: async () => null,
      sendEmail: async () => undefined,
      notifyOps: async () => undefined,
      appUrl: "",
      concurrency: 3,
    });
    const first = w.sweep();
    await new Promise((r) => setTimeout(r, 0));
    expect(await w.sweep()).toBeNull(); // the round still running → skipped
    while (release.length || inFlight) {
      release.splice(0).forEach((r) => r());
      await new Promise((r) => setTimeout(r, 0));
    }
    expect((await first)!.checked).toBe(6);
    expect(peak).toBe(3);
  });
});

describe("durable pieces (real DB)", () => {
  it("PodService.uptimeEvent: emails on the first down in 24 h only; records every down/up", async () => {
    const t = await createTestDb();
    await t.db.insert(user).values({ id: "u", name: "u", email: "u@example.com" });
    const store = new DrizzlePodStore(t.db);
    const svc = new PodService(new FakeProvider(), store, { environmentsRoot: envRoot });
    const pod = await svc.launchPod("u", "nextjs-starter");
    expect(await svc.uptimeEvent(pod.id, "uptime_down", { hostname: "a.com" })).toBe(true);
    expect(await svc.uptimeEvent(pod.id, "uptime_up", { hostname: "a.com" })).toBe(false);
    expect(await svc.uptimeEvent(pod.id, "uptime_down", { hostname: "a.com" })).toBe(false);
    expect(await svc.uptimeEvent(pod.id, "uptime_down", { hostname: "a.com" }, Date.now() + 25 * 3600_000)).toBe(true);
    const ev = (await store.listEvents(pod.id)).filter((e) => e.type.startsWith("uptime_"));
    expect(ev.map((e) => [e.type, e.meta?.emailed])).toEqual([["uptime_down", true], ["uptime_up", undefined], ["uptime_down", false], ["uptime_down", true]]);
    expect(await svc.uptimeEvent("no-such-pod", "uptime_down", {})).toBe(false);
    await t.close();
  }, 30_000);

  it("the cockpit path setting: saved on the main domain, validated, '/' means default", async () => {
    const t = await createTestDb();
    const svc = new CustomDomainService(t.db, { cnameTarget: "edge.podway.io", anycastIp: "1.2.3.4" });
    const base = { podId: "p1", ownerId: "u1", verifyToken: "x", status: "active" };
    await t.db.insert(customDomains).values([
      { ...base, id: "d1", hostname: "dedistock.com" },
      { ...base, id: "d2", hostname: "www.dedistock.com", redirectTo: "dedistock.com" },
    ]);
    await svc.setUptimeCheck("p1", "/api/v1/offers?limit=1", 200);
    const [main, alias] = await Promise.all([svc.get("d1"), svc.get("d2")]);
    expect([main!.uptimePath, main!.uptimeExpectStatus]).toEqual(["/api/v1/offers?limit=1", 200]);
    expect(alias!.uptimePath).toBeNull();
    await expect(svc.setUptimeCheck("p1", "api/x", null)).rejects.toThrow("must start with /");
    await expect(svc.setUptimeCheck("p1", "/a b", null)).rejects.toThrow();
    await expect(svc.setUptimeCheck("p1", "/", 700)).rejects.toThrow("100 to 599");
    await svc.setUptimeCheck("p1", "/", null);
    expect((await svc.get("d1"))!.uptimePath).toBeNull();
    expect((await svc.get("d1"))!.uptime).toBeNull();
    await t.close();
  }, 30_000);
});

describe("cockpit issue", () => {
  it("uptime_down is a banner-worthy incident until a later uptime_up supersedes it", async () => {
    const { classifyEvent, updateFailureSuperseded } = await import("../src/incidents.js");
    const down = classifyEvent("uptime_down", { hostname: "dedistock.com", problem: "it took 7.1 seconds to answer" });
    expect(down).toMatchObject({ severity: "warn", unplanned: true, title: "dedistock.com is down — it took 7.1 seconds to answer" });
    expect(classifyEvent("uptime_up", { hostname: "dedistock.com", minutes: 20 })).toMatchObject({ severity: "info", unplanned: false, title: "dedistock.com is back up after 20 min" });
    const e = { type: "uptime_down", at: "2026-12-03T05:05:00Z" };
    expect(updateFailureSuperseded(e, [e])).toBe(false);
    expect(updateFailureSuperseded(e, [e, { type: "uptime_up", at: "2026-12-03T05:20:00Z" }])).toBe(true);
  });
});
