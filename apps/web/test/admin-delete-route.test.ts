import { describe, it, expect, vi, beforeEach } from "vitest";

// The machine-callable admin delete: refuses without/with a wrong token (and never deletes), refuses an
// unknown pod, is absent on self-host, and with the token runs the backoffice's own adminDestroy.
vi.mock("server-only", () => ({}));
const destroyed: string[] = [];
const pods = new Set(["icy-hare-19dc"]);
vi.mock("@/lib/pod-service", () => ({
  getPodService: () => ({
    adminDestroy: async (id: string) => {
      if (!pods.has(id)) throw Object.assign(new Error(`pod ${id} not found`), { code: "not_found" });
      destroyed.push(id);
    },
  }),
}));
let oss = false;
vi.mock("@/lib/session", () => ({ editionOss: () => oss }));
const { POST } = await import("../app/api/admin/pods/delete/route");

const call = (body: unknown, auth: string | null = "Bearer t") =>
  POST(new Request("http://x/api/admin/pods/delete", { method: "POST", headers: auth ? { authorization: auth } : {}, body: JSON.stringify(body) }));

describe("POST /api/admin/pods/delete", () => {
  beforeEach(() => {
    destroyed.length = 0;
    oss = false;
    process.env.ADMIN_API_TOKEN = "t";
  });

  it("refuses with no token and with a wrong token, and never deletes", async () => {
    expect((await call({ id: "icy-hare-19dc" }, null)).status).toBe(401);
    expect((await call({ id: "icy-hare-19dc" }, "Bearer nope")).status).toBe(401);
    expect((await call({ id: "icy-hare-19dc" }, "t")).status).toBe(401); // the bare token, no Bearer
    expect(destroyed).toEqual([]);
  });

  it("refuses when ADMIN_API_TOKEN is not configured (no empty-token match)", async () => {
    delete process.env.ADMIN_API_TOKEN;
    expect((await call({ id: "icy-hare-19dc" }, "Bearer ")).status).toBe(503);
    expect(destroyed).toEqual([]);
  });

  it("with the token, deletes the pod through adminDestroy", async () => {
    const r = await call({ id: "icy-hare-19dc" });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ deleted: "icy-hare-19dc" });
    expect(destroyed).toEqual(["icy-hare-19dc"]);
  });

  it("refuses an unknown pod with 404 and a missing id with 400", async () => {
    expect((await call({ id: "no-such-pod" })).status).toBe(404);
    expect((await call({})).status).toBe(400);
    expect((await call({ id: ["icy-hare-19dc"] })).status).toBe(400);
    expect(destroyed).toEqual([]);
  });

  it("does not exist on self-host, even with the token", async () => {
    oss = true;
    expect((await call({ id: "icy-hare-19dc" })).status).toBe(404);
    expect(destroyed).toEqual([]);
  });
});
