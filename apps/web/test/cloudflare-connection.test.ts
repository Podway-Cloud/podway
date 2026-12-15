import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, cloudflareConnections, user, eq, type Database } from "@podway/db";

vi.mock("server-only", () => ({}));
let db: Database;
vi.mock("@podway/db", async (orig) => ({ ...(await orig<typeof import("@podway/db")>()), createAppDb: () => db }));
const refresh = vi.fn();
vi.mock("@/lib/cloudflare-oauth", () => ({ refreshAccessToken: (t: string) => refresh(t) }));

import {
  storeCloudflareConnection,
  cloudflareStatus,
  cloudflareAccessToken,
  disconnectCloudflare,
} from "@/lib/cloudflare-connection";

/**
 * cloudflare-stay-connected: the owner's Cloudflare tokens are stored ENCRYPTED, an expired access token is
 * refreshed (and the rotated refresh token kept), a connection without a refresh token ends at expiry, and a
 * refused refresh drops the row so the wizard offers Connect again.
 */
let close: () => Promise<void>;
beforeEach(async () => {
  process.env.PODWAY_CRED_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
  ({ db, close } = await createTestDb());
  await db.insert(user).values({ id: "u1", name: "Owner", email: "o@example.com", emailVerified: true });
  refresh.mockReset();
});
afterEach(async () => close());

const rowFor = async () => (await db.select().from(cloudflareConnections).where(eq(cloudflareConnections.userId, "u1")))[0];

describe("cloudflare connection", () => {
  it("stores the tokens encrypted, never in plain text", async () => {
    await storeCloudflareConnection("u1", { accessToken: "cf-access-SECRET", refreshToken: "cf-refresh-SECRET", expiresIn: 3600 });
    const r = await rowFor();
    expect(r.accessEnc).not.toContain("cf-access-SECRET");
    expect(r.refreshEnc).not.toContain("cf-refresh-SECRET");
    expect(await cloudflareStatus("u1")).toBe("connected");
    expect(await cloudflareAccessToken("u1")).toBe("cf-access-SECRET");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("refreshes an expired access token and keeps the rotated refresh token", async () => {
    await storeCloudflareConnection("u1", { accessToken: "old-access", refreshToken: "old-refresh", expiresIn: 1 });
    await db.update(cloudflareConnections).set({ accessExpiresAt: new Date(Date.now() - 1000) });
    refresh.mockResolvedValue({ accessToken: "new-access", refreshToken: "new-refresh", expiresIn: 3600 });
    expect(await cloudflareAccessToken("u1")).toBe("new-access");
    expect(refresh).toHaveBeenCalledWith("old-refresh");
    // The next read uses the stored new token without another refresh.
    expect(await cloudflareAccessToken("u1")).toBe("new-access");
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("without a refresh token, the connection ends at expiry", async () => {
    await storeCloudflareConnection("u1", { accessToken: "a", refreshToken: null, expiresIn: 1 });
    await db.update(cloudflareConnections).set({ accessExpiresAt: new Date(Date.now() - 1000) });
    expect(await cloudflareStatus("u1")).toBe("expired");
    expect(await cloudflareAccessToken("u1")).toBeNull();
  });

  it("a refused refresh drops the connection (the owner must Connect again)", async () => {
    await storeCloudflareConnection("u1", { accessToken: "a", refreshToken: "revoked", expiresIn: 1 });
    await db.update(cloudflareConnections).set({ accessExpiresAt: new Date(Date.now() - 1000) });
    refresh.mockRejectedValue(new Error("invalid_grant"));
    expect(await cloudflareAccessToken("u1")).toBeNull();
    expect(await rowFor()).toBeUndefined();
    expect(await cloudflareStatus("u1")).toBe("none");
  });

  it("disconnect forgets it", async () => {
    await storeCloudflareConnection("u1", { accessToken: "a", refreshToken: null, expiresIn: null });
    await disconnectCloudflare("u1");
    expect(await cloudflareStatus("u1")).toBe("none");
  });
});
