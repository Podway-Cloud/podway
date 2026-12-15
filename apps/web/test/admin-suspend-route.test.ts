import { describe, it, expect, vi, beforeEach } from "vitest";

// The machine-callable admin suspend/resume: refuses without or with a wrong token and never acts, refuses an
// unknown pod or a bad action, is absent on self-host, and with the token runs adminSleep / adminWake.
vi.mock("server-only", () => ({}));
const calls: string[] = [];
const pods = new Set(["icy-hare-19dc"]);
const act = (verb: string) => async (id: string) => {
  if (!pods.has(id)) throw Object.assign(new Error(`pod ${id} not found`), { code: "not_found" });
  calls.push(`${verb}:${id}`);
};
vi.mock("@/lib/pod-service", () => ({ getPodService: () => ({ adminSleep: act("sleep"), adminWake: act("wake") }) }));
let oss = false;
vi.mock("@/lib/session", () => ({ editionOss: () => oss }));
const { POST } = await import("../app/api/admin/pods/suspend/route");

const call = (body: unknown, auth: string | null = "Bearer t") =>
  POST(new Request("http://x/api/admin/pods/suspend", { method: "POST", headers: auth ? { authorization: auth } : {}, body: JSON.stringify(body) }));

describe("POST /api/admin/pods/suspend", () => {
  beforeEach(() => {
    calls.length = 0;
    oss = false;
    process.env.ADMIN_API_TOKEN = "t";
  });

  it("refuses with no token, a wrong token or a bare token, and never acts", async () => {
    expect((await call({ id: "icy-hare-19dc", action: "suspend" }, null)).status).toBe(401);
    expect((await call({ id: "icy-hare-19dc", action: "suspend" }, "Bearer nope")).status).toBe(401);
    expect((await call({ id: "icy-hare-19dc", action: "suspend" }, "t")).status).toBe(401);
    expect(calls).toEqual([]);
  });

  it("refuses when ADMIN_API_TOKEN is not configured", async () => {
    delete process.env.ADMIN_API_TOKEN;
    expect((await call({ id: "icy-hare-19dc", action: "suspend" }, "Bearer ")).status).toBe(503);
    expect(calls).toEqual([]);
  });

  it("with the token, suspends through adminSleep and resumes through adminWake", async () => {
    const r = await call({ id: "icy-hare-19dc", action: "suspend" });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ id: "icy-hare-19dc", action: "suspend" });
    expect((await call({ id: "icy-hare-19dc", action: "resume" })).status).toBe(200);
    expect(calls).toEqual(["sleep:icy-hare-19dc", "wake:icy-hare-19dc"]);
  });

  it("refuses an unknown pod with 404, and a missing id or bad action with 400", async () => {
    expect((await call({ id: "no-such-pod", action: "suspend" })).status).toBe(404);
    expect((await call({ action: "suspend" })).status).toBe(400);
    expect((await call({ id: "icy-hare-19dc", action: "delete" })).status).toBe(400);
    expect((await call({ id: "icy-hare-19dc" })).status).toBe(400);
    expect(calls).toEqual([]);
  });

  it("does not exist on self-host, even with the token", async () => {
    oss = true;
    expect((await call({ id: "icy-hare-19dc", action: "suspend" })).status).toBe(404);
    expect(calls).toEqual([]);
  });
});
