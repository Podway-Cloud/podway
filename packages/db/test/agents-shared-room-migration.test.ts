import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { and, eq } from "drizzle-orm";
import { chatChannels, chatMessages, chatResourceClaims, chatTasks, createTestDb, sql, user } from "../src/index.js";

/**
 * 0084 (openspec agents-shared-room): the quiet move of live channels at deploy. Rows are written the way the
 * old plan engine left them, then the migration's statements run again over them (the file is idempotent).
 */
const file = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "drizzle", "0084_agents_shared_room.sql");
const statements = readFileSync(file, "utf8").split("--> statement-breakpoint").map((s) => s.trim()).filter(Boolean);

describe("0084 agents shared room — the live-channel migration", () => {
  it("archives open work, keeps a waiting gate as a gate request, closes removed system cards, seeds the note, deletes nothing", async () => {
    const { db, close } = await createTestDb();
    try {
      await db.insert(user).values({ id: "u", name: "u", email: "u@example.com" });
      const soon = new Date(Date.now() + 3600_000);
      await db.insert(chatChannels).values({ id: "ch", ownerId: "u", kind: "topic", name: "sail-club", goal: "$5k/mo", createdBy: "owner", summary: "$0 of $5k/mo; UMA stage 0", status: "paused", pauseReason: "budget used today (20 turns)" });
      await db.update(chatChannels).set({ note: null }).where(eq(chatChannels.id, "ch"));
      const [plan] = await db.insert(chatTasks).values({ ownerId: "u", channelId: "ch", kind: "plan", title: "Stage 0", status: "open", holder: "sail-1/claude-code", createdBy: "sail-1/claude-code" }).returning();
      const [step] = await db.insert(chatTasks).values({ ownerId: "u", channelId: "ch", parentId: plan!.id, kind: "work", title: "Night 3 dry run", status: "claimed", holder: "lab-2/codex", leaseUntil: soon, createdBy: "sail-1/claude-code" }).returning();
      const [gate] = await db.insert(chatTasks).values({ ownerId: "u", channelId: "ch", parentId: plan!.id, kind: "gate", title: "Fund the wallet", status: "waiting", createdBy: "sail-1/claude-code" }).returning();
      await db.insert(chatTasks).values({ ownerId: "u", channelId: "ch", kind: "task", title: "Price check", status: "open", createdBy: "owner" });
      await db.insert(chatMessages).values([
        { ownerId: "u", id: "d1", channelId: "ch", fromMember: "sail-1/claude-code", type: "decision", text: "Skip props", meta: { pinned: true } },
        { ownerId: "u", id: "old-ask", channelId: "ch", fromMember: "system", type: "owner-ask", text: "Nobody picked up step 3", meta: { done: false } },
        { ownerId: "u", id: "agent-ask", channelId: "ch", fromMember: "lab-2/codex", type: "owner-ask", text: "Kalshi 2FA, please", meta: { done: false } },
      ]);
      await db.insert(chatResourceClaims).values([
        { ownerId: "u", key: "deploy:bot", taskId: step!.id, epoch: 1, leaseUntil: soon },
        { ownerId: "u", key: "task:42", taskId: step!.id, epoch: 1, leaseUntil: soon },
        { ownerId: "u", key: "db:old", taskId: step!.id, epoch: 1, leaseUntil: new Date(Date.now() - 1000) },
      ]);
      const before = (await db.select().from(chatMessages)).length;

      for (const s of statements) await db.execute(sql.raw(s));
      for (const s of statements) await db.execute(sql.raw(s)); // a re-run changes nothing more

      const tasks = await db.select().from(chatTasks).where(eq(chatTasks.channelId, "ch"));
      expect(tasks.filter((t) => t.kind !== "gate").map((t) => t.status)).toEqual(["archived", "archived", "archived"]);
      const g = tasks.find((t) => t.id === gate!.id)!;
      expect([g.status, g.parentId, g.holder]).toEqual(["open", null, "sail-1/claude-code"]);
      const msgs = await db.select().from(chatMessages).where(eq(chatMessages.channelId, "ch"));
      const card = msgs.filter((m) => m.type === "owner-ask" && (m.meta as { gate?: number }).gate === gate!.id);
      expect(card).toHaveLength(1);
      expect(card[0]!.meta).toEqual({ done: false, gate: gate!.id });
      expect((msgs.find((m) => m.id === "old-ask")!.meta as { done: boolean }).done).toBe(true);
      expect((msgs.find((m) => m.id === "agent-ask")!.meta as { done: boolean }).done).toBe(false); // an agent's blocker stays
      expect(msgs.filter((m) => m.id.startsWith("sys-room-"))).toHaveLength(1);
      expect(msgs.length).toBe(before + 2); // nothing deleted: + the gate card + the plumbing line
      expect((await db.select().from(chatResourceClaims)).map((c) => c.key)).toEqual(["deploy:bot"]);
      const ch = (await db.select().from(chatChannels).where(eq(chatChannels.id, "ch")))[0]!;
      expect([ch.status, ch.pauseReason]).toEqual(["open", null]);
      expect(ch.note).toEqual({ where: "$0 of $5k/mo; UMA stage 0", results: "Skip props", working: { plan: "Night 3 dry run\nPrice check" } });
      expect(await db.select().from(chatTasks).where(and(eq(chatTasks.kind, "gate"), eq(chatTasks.status, "waiting")))).toEqual([]);
    } finally {
      await close();
    }
  });
});
