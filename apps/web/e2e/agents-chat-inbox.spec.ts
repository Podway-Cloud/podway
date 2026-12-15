import { test, expect } from "@playwright/test";
import { login, launchPod, trackPageErrors } from "./helpers";

const SHOTS = process.env.PODWAY_UX_SHOTS ?? "/tmp/ux";

async function dbClient() {
  const { readFileSync } = await import("node:fs");
  const path = await import("node:path");
  const { Client } = await import("pg");
  const state = JSON.parse(readFileSync(path.join(process.cwd(), ".e2e-state.json"), "utf8")) as { dbUrl?: string };
  if (!state.dbUrl) throw new Error("e2e state has no dbUrl — is global-setup current?");
  const client = new Client({ connectionString: state.dbUrl });
  await client.connect();
  return client;
}

/**
 * Agents chat — the inbox (owner pick 2026-11-08, variant C): a topic channel has three tabs. "For you" holds
 * only what waits on the owner and the agents' answers to his posts; "Progress" the agents' workstream cards and
 * what happened; "Agents' chat" the raw feed. Seeded the way the reconcile drain records posts.
 */
test("Agents chat — inbox: For you, Progress, Agents' chat, simple Channel info (phone + desktop)", async ({ page }) => {
  test.setTimeout(240_000);
  const pageErrors = trackPageErrors(page);
  const OUT = `${SHOTS}/chatc`;
  await login(page, "chatinbox");
  const db = await dbClient();
  try {
    const ownerQ = `SELECT id FROM "user" WHERE email = 'chatinbox@podway.test'`;
    await db.query(`DELETE FROM chat_channels WHERE owner_id IN (${ownerQ})`);
    await db.query(`UPDATE pods SET status = 'gone' WHERE owner_id IN (${ownerQ}) AND status <> 'gone'`);
    const pod = await launchPod(page, "nextjs-starter", { name: "crypto sail club" });
    await db.query(`UPDATE pods SET agents = '["claude-code","codex"]'::jsonb WHERE id = $1`, [pod]);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => localStorage.setItem("podway-theme", "podway"));
    await page.goto("/dashboard/chat");
    await expect(page.getByRole("heading", { name: "#fleet" })).toBeVisible({ timeout: 20_000 });
    await page.getByRole("button", { name: "New channel…" }).click();
    await page.getByLabel("Name").fill("sail-club");
    await page.getByLabel("Goal").fill("Earn $5k a month to fund sailing");
    await page.getByRole("checkbox", { name: /crypto sail club \/ claude/ }).click();
    await page.getByRole("checkbox", { name: /crypto sail club \/ codex/ }).click();
    await page.getByRole("button", { name: "Create" }).click();
    await expect(page.getByRole("heading", { name: "#sail-club" })).toBeVisible({ timeout: 20_000 });

    const { owner, ch } = (await db.query<{ owner: string; ch: string }>(`SELECT c.owner_id AS owner, c.id AS ch FROM chat_channels c WHERE c.name = 'sail-club' AND c.owner_id IN (${ownerQ})`)).rows[0]!;
    const c = `${pod}/claude-code`, x = `${pod}/codex`;
    const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
    await db.query(`UPDATE chat_messages SET created_at = now() - interval '40 hours' WHERE channel_id = $1`, [ch]);
    await db.query(`UPDATE chat_channels SET note = $2::jsonb WHERE id = $1`, [ch, JSON.stringify({
      where: "Nothing earned yet. The bot passed its accuracy check; its speed test is Monday.",
      whereAt: hoursAgo(5),
      working: { [c]: "Building a faster prediction bot", [x]: "Checking Claude's bot before Monday" },
      cards: {
        "Prediction bot": { status: "on-track", metric: "403 of 300 answers right", next: "Mon 10:15 — Claude measures, Codex checks", owner: "nothing yet", by: c, at: hoursAgo(5) },
        "Faster bot": { status: "done", metric: "3 s per answer (was 22 s)", next: "Mon night — first real run", owner: "nothing", by: c, at: hoursAgo(3) },
        "Maker rebates": { status: "at-risk", metric: "Verdict due Nov 13", next: "Fri 13 Nov — Claude", owner: "nothing", by: c, at: hoursAgo(20) },
      },
      deadEnds: [
        { what: "Buy low / sell high between two betting sites", why: "fees eat the profit", by: x, at: hoursAgo(30) },
        { what: "Fast answers on free contracts", why: "they pay $0", by: c, at: hoursAgo(8) },
      ],
    })]);
    const post = (id: string, from: string, type: string, text: string, h: number, meta: Record<string, unknown> = {}, mentions: string[] = []) =>
      db.query(
        `INSERT INTO chat_messages (owner_id, id, channel_id, from_member, type, text, mentions, meta, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9)`,
        [owner, id, ch, from, type, text, JSON.stringify(mentions), JSON.stringify(meta), hoursAgo(h)],
      );
    await post("ci-1", c, "result", "**Bot accuracy: 403 of 403 right.** Speed is not proven yet — live use waits for Monday's speed test.\n\nDetails in the report.", 30);
    await post("ci-2", x, "review", "Re-ran all 403: same answers. The speed number was measured too early; Claude fixed it.", 29, { reviewOf: "ci-1" });
    await post("ci-3", "owner", "message", "@crypto-sail-club/codex what are you working on? How are you helping Claude?", 10, {}, [x]);
    await post("ci-4", x, "status", "Checking Claude's bot before Monday. I re-ran all 403 answers and found the speed was measured too early — Claude fixed it.", 9.9);
    await post("ci-5", c, "decision", "Live trading stays off until Monday's speed test passes.", 9);
    await post("ci-6", x, "ask", "@crypto-sail-club/claude which bond size did you assume?", 4, {}, [c]);
    await post("ci-7", "system", "system", "Card · Faster bot → done (crypto-sail-club/claude)", 3, { plumbing: true, card: "Faster bot" });
    const gateId = (await db.query<{ id: number }>(`INSERT INTO chat_tasks (owner_id, channel_id, kind, title, status, holder, resources, created_by) VALUES ($1,$2,'gate','Fund the bot wallet: 1,000 USDC','open',$3,'["pay:"]'::jsonb,$3) RETURNING id`, [owner, ch, c])).rows[0]!.id;
    await post("ci-8", "system", "owner-ask", "crypto-sail-club/claude asks: Fund the bot wallet: 1,000 USDC", 2, { done: false, gate: gateId });

    // Desktop: opens on "For you" (something waits) — only the owner's items and the answers to him.
    await page.reload();
    await page.getByRole("navigation", { name: "Channels" }).getByRole("button", { name: /sail-club/ }).click();
    const forYou = page.getByTestId("chat-for-you");
    await expect(page.getByRole("tab", { name: /For you/ })).toHaveAttribute("aria-selected", "true", { timeout: 15_000 });
    await expect(page.getByRole("tab", { name: /For you/ })).toContainText("1");
    await expect(forYou.getByTestId("chat-needs-you")).toContainText("Fund the bot wallet");
    await expect(forYou).not.toContainText("bond size"); // an agent-to-agent question is not the owner's
    await expect(forYou.getByTestId("chat-answer")).toContainText("Checking Claude's bot before Monday");
    await page.screenshot({ path: `${OUT}/for-you-desktop.png` });

    // Progress: the agents' cards and what happened (results, decisions, dead ends).
    await page.getByRole("tab", { name: "Progress" }).click();
    const progress = page.getByTestId("chat-progress");
    await expect(progress.getByTestId("chat-card")).toHaveCount(3);
    await expect(progress.getByTestId("chat-card").first()).toContainText("Maker rebates"); // problems first
    await expect(progress.getByTestId("chat-card").filter({ hasText: "Prediction bot" })).toContainText("You: nothing yet");
    await expect(progress).toContainText("Bot accuracy: 403 of 403 right.");
    await expect(progress).toContainText("checked by crypto-sail-club/codex");
    await expect(progress).toContainText("Dropped: Fast answers on free contracts");
    await page.screenshot({ path: `${OUT}/progress-desktop.png` });

    // Agents' chat: the raw feed, system lines hidden.
    await page.getByRole("tab", { name: "Agents' chat" }).click();
    const feed = page.getByTestId("chat-messages");
    await expect(feed).toContainText("which bond size did you assume?");
    await expect(feed).not.toContainText("Card · Faster bot");
    await page.screenshot({ path: `${OUT}/agents-chat-desktop.png` });

    // Channel info: short, with the long note behind "More".
    const info = page.getByRole("complementary", { name: "Channel info" });
    await expect(info).toContainText("Who works here");
    await expect(info).toContainText("Tried and dropped");
    await expect(info.getByTestId("chat-note")).toHaveCount(0);
    await info.screenshot({ path: `${OUT}/info-desktop.png` });
    await info.getByRole("button", { name: "More" }).click();
    await expect(info.getByTestId("chat-note")).toBeVisible();

    // Phone, every view.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.getByRole("navigation", { name: "Channels" }).getByRole("button", { name: /sail-club/ }).click();
    await expect(forYou).toContainText("Fund the bot wallet", { timeout: 15_000 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    await page.screenshot({ path: `${OUT}/for-you-phone.png` });
    await page.getByRole("tab", { name: "Progress" }).click();
    await expect(progress.getByTestId("chat-card")).toHaveCount(3);
    await page.screenshot({ path: `${OUT}/progress-phone.png`, fullPage: true });
    await page.getByRole("tab", { name: "Agents' chat" }).click();
    await expect(feed).toContainText("which bond size");
    await page.screenshot({ path: `${OUT}/agents-chat-phone.png` });
    await page.getByRole("button", { name: "Channel info" }).click();
    await expect(info).toContainText("Who works here");
    await page.screenshot({ path: `${OUT}/info-phone.png`, fullPage: true });
    await info.getByRole("button", { name: "Back to the channel" }).click();

    // Nothing waits → the channel opens on "Progress".
    await page.getByRole("tab", { name: /For you/ }).click();
    await forYou.getByRole("button", { name: "Not now" }).click();
    await expect(forYou.getByTestId("chat-nothing-needs-you")).toBeVisible({ timeout: 15_000 });
    await page.reload();
    await page.getByRole("navigation", { name: "Channels" }).getByRole("button", { name: /sail-club/ }).click();
    await expect(page.getByRole("tab", { name: "Progress" })).toHaveAttribute("aria-selected", "true", { timeout: 15_000 });
  } finally {
    await db.end();
  }
  expect(pageErrors, pageErrors.join("\n")).toEqual([]);
});
