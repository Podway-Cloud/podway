import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const getCurrentUser = vi.fn();
const connectAgent = vi.fn();
vi.mock("@/lib/session", () => ({ getCurrentUser: () => getCurrentUser() }));
vi.mock("@/lib/pod-service", () => ({ getPodService: () => ({ connectAgent }) }));
const { POST } = await import("@/app/api/pods/[slug]/connect/route");

const post = (body: string, type = "application/json") =>
  POST(new Request("http://x/api/pods/p/connect", { method: "POST", headers: { "content-type": type }, body }), { params: Promise.resolve({ slug: "p" }) });

beforeEach(() => {
  vi.clearAllMocks();
  getCurrentUser.mockResolvedValue({ id: "u" });
  connectAgent.mockResolvedValue("https://claude.ai/oauth/x");
});

describe("POST /api/pods/[slug]/connect", () => {
  it("starts the login as the signed-in owner and answers with the link", async () => {
    const r = await post(JSON.stringify({ agent: "claude-code" }));
    expect(await r.json()).toEqual({ authUrl: "https://claude.ai/oauth/x" });
    expect(connectAgent).toHaveBeenCalledWith("u", "p", "claude-code", "browser");
  });
  it("refuses a visitor, a cross-site form and an unknown agent, and starts nothing", async () => {
    expect((await post("agent=claude-code", "application/x-www-form-urlencoded")).status).toBe(415);
    expect((await post(JSON.stringify({ agent: "rm -rf" }))).status).toBe(400);
    getCurrentUser.mockResolvedValue(null);
    expect((await post(JSON.stringify({ agent: "claude-code" }))).status).toBe(401);
    expect(connectAgent).not.toHaveBeenCalled();
  });
  it("someone else's pod: the service's refusal is passed on", async () => {
    connectAgent.mockRejectedValue(new Error("pod not found"));
    const r = await post(JSON.stringify({ agent: "codex" }));
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ error: "pod not found" });
  });
});
