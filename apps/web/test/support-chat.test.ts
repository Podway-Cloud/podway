import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createHmac } from "node:crypto";

// Support chat (dashboard spec "Support chat"): the HMAC that proves the widget user to Chatwoot, and the
// gates — no session ⇒ refused, self-host or unconfigured ⇒ no chat at all.
const requireUser = vi.fn<() => Promise<{ id: string; email: string; name: string }>>();
vi.mock("@/lib/session", () => ({ requireUser: () => requireUser() }));
vi.mock("@/lib/pod-service", () => ({ getPodService: () => ({ listPods: async () => [{}, {}] }) }));

const { supportChatSession } = await import("@/lib/support-chat-actions");
const { chatwootConfig, chatwootIdentifierHash } = await import("@/lib/support-identity");

const ENV = { CHATWOOT_URL: "https://support.example/", CHATWOOT_WEBSITE_TOKEN: "tok", CHATWOOT_HMAC_SECRET: "s3cret" };

describe("support chat", () => {
  beforeEach(() => {
    for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
    vi.stubEnv("PODWAY_EDITION", "");
    requireUser.mockResolvedValue({ id: "u1", email: "a@b.c", name: "A" });
  });
  afterEach(() => vi.unstubAllEnvs());

  it("identifier_hash is HMAC-SHA256(user id, secret), hex", () => {
    expect(chatwootIdentifierHash("u1", "s3cret")).toBe(createHmac("sha256", "s3cret").update("u1").digest("hex"));
    expect(chatwootIdentifierHash("u1", "s3cret")).not.toBe(chatwootIdentifierHash("u2", "s3cret"));
  });

  it("gives the signed-in user their own verified identity + pod count", async () => {
    const s = await supportChatSession();
    expect(s).toEqual({
      url: "https://support.example",
      websiteToken: "tok",
      user: { id: "u1", email: "a@b.c", name: "A", identifierHash: chatwootIdentifierHash("u1", "s3cret") },
      pods: 2,
    });
  });

  it("refuses without a session", async () => {
    requireUser.mockRejectedValue(new Error("not signed in"));
    await expect(supportChatSession()).rejects.toThrow("not signed in");
  });

  it("is off on self-host and when any setting is missing", async () => {
    vi.stubEnv("PODWAY_EDITION", "oss");
    expect(chatwootConfig()).toBeNull();
    expect(await supportChatSession()).toBeNull();
    vi.stubEnv("PODWAY_EDITION", "");
    vi.stubEnv("CHATWOOT_HMAC_SECRET", "");
    expect(chatwootConfig()).toBeNull();
  });
});
