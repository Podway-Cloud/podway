import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Bug c4a1a699 (2026-10-26): the dashboard said "GitHub connected" but a pod launched AFTER the
 * account connect, with no repo picked, had no git/gh credentials, so "Clone to ~/work" failed with
 * "could not read Username". The account token must reach the pod before a clone, and a status read
 * of a token-less pod must install it.
 */
const calls: string[] = [];
let podConnected = false;
const service = {
  setGithubToken: vi.fn(async () => {
    calls.push("setGithubToken");
    podConnected = true;
    return { login: "octo" };
  }),
  cloneRepoIntoPod: vi.fn(async () => {
    calls.push("clone");
    return podConnected ? { ok: true as const, dest: "/home/dev/work" } : (() => { throw new Error("could not read Username"); })();
  }),
  githubStatus: vi.fn(async () => ({ connected: podConnected, login: podConnected ? "octo" : null, workRepo: null })),
};
const getConnectionToken = vi.fn<(id: string) => Promise<string | null>>();

vi.mock("@/lib/session", () => ({
  editionOss: () => false,
  requireUser: async () => ({ id: "u1", email: "u1@example.com" }),
  getCurrentUser: async () => null,
}));
vi.mock("@/lib/pod-service", () => ({
  getPodService: () => service,
  isProvisioningEnabled: () => true,
  localPreviewUrl: () => null,
}));
vi.mock("@/lib/github-connect", () => ({
  getConnectionToken: (id: string) => getConnectionToken(id),
}));
vi.mock("@/lib/github-device", () => ({
  startDeviceFlow: vi.fn(),
  pollDeviceFlow: vi.fn(),
  githubConnectConfigured: () => true,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const { cloneRepoIntoPod, githubConnStatus } = await import("@/lib/actions");

describe("the account GitHub token reaches a pod that never got it", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    calls.length = 0;
    podConnected = false;
    getConnectionToken.mockResolvedValue("gho_test");
  });

  it("installs the token BEFORE cloning into a token-less pod", async () => {
    const r = await cloneRepoIntoPod("pod-1", "octo/repo");
    expect(r).toEqual({ status: "cloned", dest: "/home/dev/work" });
    expect(calls).toEqual(["setGithubToken", "clone"]);
    expect(service.setGithubToken).toHaveBeenCalledWith("u1", "pod-1", "gho_test");
  });

  it("a status read of a token-less pod installs the token and reports connected", async () => {
    const s = await githubConnStatus("pod-1");
    expect(s).toMatchObject({ configured: true, connected: true, login: "octo" });
    expect(service.setGithubToken).toHaveBeenCalledTimes(1);
  });

  it("does nothing when the account is not connected", async () => {
    getConnectionToken.mockResolvedValue(null);
    const s = await githubConnStatus("pod-1");
    expect(s).toMatchObject({ connected: false });
    expect(service.setGithubToken).not.toHaveBeenCalled();
  });
});
