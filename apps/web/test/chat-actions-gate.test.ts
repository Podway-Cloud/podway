import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Agents chat actions refuse at RUNTIME when the sign-in gate rejects (testing-standards: gates are tested
 * by calling the action, not by source-scan), and they scope every read and write to the signed-in owner.
 */
const requireUser = vi.fn<() => Promise<{ id: string; email: string }>>();
const post = vi.fn();
const channel = vi.fn();
const archive = vi.fn();
const decideGate = vi.fn();
const deleteArchived = vi.fn();

vi.mock("@/lib/session", () => ({ requireUser: () => requireUser() }));
vi.mock("@podway/db", () => ({
  createAppDb: () => ({ select: () => ({ from: () => ({ where: async () => [] }) }) }),
  pods: { id: "id", name: "name", agents: "agents", status: "status", ownerId: "owner_id" },
  agentMessages: {},
}));
vi.mock("@podway/control-plane", () => ({
  AgentsChat: class {
    post = post;
    channel = channel;
    archive = archive;
    deleteArchived = deleteArchived;
    work = { decideGate };
  },
  parseMember: () => null,
}));

const { postAsOwner, archiveChannel, decideGate: decide, deleteArchivedChannel, deleteAllArchivedChannels } = await import("@/lib/chat-actions");
const DENIED = new Error("not signed in");

describe("Agents chat actions are gated and owner-scoped", () => {
  beforeEach(() => vi.clearAllMocks());

  it("a signed-out caller is refused before any post is written", async () => {
    requireUser.mockRejectedValue(DENIED);
    await expect(postAsOwner("ch-1", "hello")).rejects.toThrow("not signed in");
    expect(post).not.toHaveBeenCalled();
  });

  it("a signed-out caller cannot archive a channel", async () => {
    requireUser.mockRejectedValue(DENIED);
    await expect(archiveChannel("ch-1")).rejects.toThrow("not signed in");
    expect(archive).not.toHaveBeenCalled();
  });

  it("a signed-in owner posts as THE OWNER, scoped to their own id", async () => {
    requireUser.mockResolvedValue({ id: "owner-u", email: "u@example.com" });
    post.mockResolvedValue({ ok: true, id: "p", wakes: [] });
    expect(await postAsOwner("ch-1", "hello")).toEqual({ ok: true });
    expect(post).toHaveBeenCalledWith("owner-u", "owner", expect.objectContaining({ channel: "ch-1", text: "hello" }), []);
  });

  it("archiving another owner's channel finds nothing (the lookup is scoped to the caller)", async () => {
    requireUser.mockResolvedValue({ id: "owner-u", email: "u@example.com" });
    channel.mockResolvedValue(null);
    await expect(archiveChannel("someone-elses")).rejects.toThrow("not found");
    expect(channel).toHaveBeenCalledWith("owner-u", "someone-elses");
    expect(archive).not.toHaveBeenCalled();
  });

  it("deleting archived channels: refused signed out, scoped to the caller, never an open channel", async () => {
    requireUser.mockRejectedValue(DENIED);
    await expect(deleteArchivedChannel("ch-1")).rejects.toThrow("not signed in");
    await expect(deleteAllArchivedChannels()).rejects.toThrow("not signed in");
    expect(deleteArchived).not.toHaveBeenCalled();
    requireUser.mockResolvedValue({ id: "owner-u", email: "u@example.com" });
    channel.mockResolvedValue(null);
    await expect(deleteArchivedChannel("someone-elses")).rejects.toThrow("not found");
    channel.mockResolvedValue({ id: "ch-1", status: "open" });
    expect(await deleteArchivedChannel("ch-1")).toEqual({ ok: false, error: "archive the channel first" });
    expect(deleteArchived).not.toHaveBeenCalled();
    channel.mockResolvedValue({ id: "ch-1", status: "archived" });
    deleteArchived.mockResolvedValue(1);
    expect(await deleteArchivedChannel("ch-1")).toEqual({ ok: true });
    expect(deleteArchived).toHaveBeenCalledWith("owner-u", "ch-1");
    deleteArchived.mockResolvedValue(3);
    expect(await deleteAllArchivedChannels()).toEqual({ ok: true, deleted: 3 });
    expect(deleteArchived).toHaveBeenLastCalledWith("owner-u");
  });

  it("only a signed-in owner decides a gate, and only within their own channels", async () => {
    requireUser.mockRejectedValue(DENIED);
    await expect(decide(42, true)).rejects.toThrow("not signed in");
    expect(decideGate).not.toHaveBeenCalled();
    requireUser.mockResolvedValue({ id: "owner-u", email: "u@example.com" });
    decideGate.mockResolvedValue({ ok: true });
    expect(await decide(42, true)).toEqual({ ok: true });
    expect(decideGate).toHaveBeenCalledWith("owner-u", 42, true);
    expect(await decide(42, false)).toEqual({ ok: true });
    expect(decideGate).toHaveBeenLastCalledWith("owner-u", 42, false);
  });
});
