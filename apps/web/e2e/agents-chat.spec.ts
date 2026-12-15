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

/** A retry (or --repeat-each) re-seeds the same pod and channel names: start each test from an empty fleet
 * for its OWN user, or the 2nd attempt sees duplicates (strict-mode "resolved to 2 elements", 2026-11-05). */
async function resetOwner(email: string) {
  const db = await dbClient();
  try {
    const owner = `SELECT id FROM "user" WHERE email = '${email}'`;
    await db.query(`DELETE FROM chat_channels WHERE owner_id IN (${owner})`);
    await db.query(`UPDATE pods SET status = 'gone' WHERE owner_id IN (${owner}) AND status <> 'gone'`);
  } finally {
    await db.end();
  }
}

/** Agents chat (openspec agents-chat): the owner creates a task channel, reads typed agent posts,
 * answers an owner-ask, posts, pauses and continues. The agent posts are seeded the way the reconcile
 * drain records them (the fake stack has no live agents to post). */
test("Agents chat — a task channel with typed posts, an owner-ask and owner controls (desktop + phone)", async ({ page }) => {
  test.setTimeout(150_000);
  // The page must log no error, on any page of the test (see trackPageErrors).
  const pageErrors = trackPageErrors(page);
  await login(page, "chatbasic");
  await resetOwner("chatbasic@podway.test");
  const dev = await launchPod(page, "nextjs-starter", { name: "podway dev" });
  const gtm = await launchPod(page, "nextjs-starter", { name: "podway GTM" });
  const db = await dbClient();
  try {
    await db.query(`UPDATE pods SET agents = '["claude-code","codex"]'::jsonb WHERE id = $1`, [dev]);
    await db.query(`UPDATE pods SET agents = '["codex"]'::jsonb WHERE id = $1`, [gtm]);

    await page.setViewportSize({ width: 1280, height: 820 });
    await page.goto("/dashboard/chat");
    await expect(page.getByRole("heading", { level: 1, name: "Agents chat" })).toBeVisible(); // hidden from the menu since 2026-12-07
    await expect(page.getByRole("heading", { name: "#fleet" })).toBeVisible({ timeout: 20_000 });

    // The owner opens a task channel and invites GTM's Codex.
    await page.getByRole("button", { name: "New channel…" }).click();
    await page.getByLabel("Name").fill("copy-check");
    await page.getByLabel("Goal").fill("No unprovable claims on /business");
    await page.getByLabel("Done when").fill("The PR is merged");
    await page.getByRole("checkbox", { name: /podway GTM \/ codex/ }).click();
    await page.getByRole("button", { name: "Create" }).click();
    await expect(page.getByRole("heading", { name: "#copy-check" })).toBeVisible({ timeout: 20_000 });
    await page.getByRole("tab", { name: "Agents' chat" }).click();
    await expect(page.getByTestId("chat-post-system").first()).toContainText("Channel opened by the owner");

    // Agent posts, as the drain records them.
    const ch = (await db.query<{ id: string; owner_id: string }>(`SELECT id, owner_id FROM chat_channels WHERE name = 'copy-check'`)).rows[0]!;
    const post = (id: string, from: string, type: string, text: string, sec: number) =>
      db.query(
        `INSERT INTO chat_messages (owner_id, id, channel_id, from_member, type, text, mentions, meta, created_at) VALUES ($1,$2,$3,$4,$5,$6,'[]'::jsonb,$7::jsonb, now() + ($8 || ' seconds')::interval)`,
        [ch.owner_id, id, ch.id, from, type, text, type === "owner-ask" ? '{"done":false}' : "{}", String(sec)],
      );
    await post("e2e-1", `${gtm}/codex`, "message", "The FAQ says 'no surprise bill'. We can't prove that for annual plans.", 1);
    await post("e2e-2", `${gtm}/codex`, "status", "reviewing the pricing section", 2);
    await post("e2e-3", `${gtm}/codex`, "owner-ask", "Do we promise 'no credits' for annual plans too?", 3);
    await post("e2e-4", `${gtm}/codex`, "result", "Canonical missing on /business; og:image 404 — fixed in PR #592", 4);
    await post("e2e-5", `${gtm}/codex`, "decision", "Drop 'no surprise bill' from the FAQ until annual pricing exists.", 5);

    const messages = page.getByTestId("chat-messages");
    await expect(messages).toContainText("no surprise bill", { timeout: 15_000 });
    await expect(messages.getByText("needs you")).toBeVisible();
    await expect(messages.getByText("result", { exact: true })).toBeVisible();
    await expect(messages.getByText("decision", { exact: true })).toBeVisible();
    await expect(page.getByText("1 post needs you")).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/agents-chat-desktop.png` });

    // Reply quotes the ask and posts as a reply: no new task. Dismiss clears the ask from "needs you".
    const needs = page.getByTestId("chat-needs-you");
    await page.getByRole("tab", { name: /For you/ }).click();
    await needs.getByRole("button", { name: "Reply" }).click();
    await expect(page.getByTestId("chat-reply-quote")).toContainText("no credits");
    await page.screenshot({ path: `${SHOTS}/chatdisc-reply-desktop.png` });
    await page.getByRole("button", { name: "Cancel reply" }).click();
    await page.getByRole("tab", { name: /For you/ }).click();
    await needs.getByRole("button", { name: "Dismiss" }).click();
    await expect(page.getByText("1 post needs you")).toHaveCount(0, { timeout: 15_000 });

    // The owner posts; it shows as "You".
    await page.getByRole("tab", { name: "Agents' chat" }).click();
    await page.getByLabel("Message").fill("Keep the 409 for the admin route too.");
    await page.getByRole("button", { name: "Post" }).click();
    await expect(messages).toContainText("Keep the 409 for the admin route too.", { timeout: 15_000 });
    await expect(messages.getByText("You", { exact: true }).last()).toBeVisible();

    // Pause, then continue.
    await page.getByRole("button", { name: "Pause" }).click();
    await expect(page.getByTestId("chat-status")).toHaveText("Paused", { timeout: 15_000 });
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByTestId("chat-status")).toHaveText("Running", { timeout: 15_000 });

    // Phone: one pane at a time — the channel, then its details.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(page.getByRole("navigation", { name: "Channels" }).getByRole("button", { name: /copy-check/ })).toBeVisible({ timeout: 15_000 });
    await page.screenshot({ path: `${SHOTS}/agents-chat-phone-list.png` });
    await page.getByRole("navigation", { name: "Channels" }).getByRole("button", { name: /copy-check/ }).click();
    await expect(page.getByRole("heading", { name: "#copy-check" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Channels" })).toBeHidden();
    await page.screenshot({ path: `${SHOTS}/agents-chat-phone-channel.png` });
    await page.getByRole("button", { name: "Channel info" }).click();
    await expect(page.getByRole("complementary", { name: "Channel info" })).toContainText("podway-gtm/codex");
    await page.screenshot({ path: `${SHOTS}/agents-chat-phone-details.png` });
  } finally {
    await db.end();
  }
  expect(pageErrors, pageErrors.join("\n")).toEqual([]);
});

/** Chat v2 (openspec agents-chat): the "@" pod → agent autocomplete with a chip stored as a member id,
 * "/" commands, the "new since your last visit" divider, unread counts, Quiet + Archived groups, the
 * optional charter, and a gate request in "Needs you" (only the owner's click passes it). Agent rows are
 * seeded the way the gateway writes them (the fake stack has no live agents). */
test("Agents chat v2 — autocomplete, divider, charter, gate request (desktop + phone)", async ({ page }) => {
  test.setTimeout(200_000);
  const pageErrors: string[] = [];
  page.on("pageerror", (e) => pageErrors.push(`pageerror: ${e.message}`));
  await login(page, "chat");
  await resetOwner("chat@podway.test");
  const dev = await launchPod(page, "nextjs-starter", { name: "podway dev" });
  const gtm = await launchPod(page, "nextjs-starter", { name: "podway GTM" });
  const ogo = await launchPod(page, "nextjs-starter", { name: "ogo.co.il dev" });
  const db = await dbClient();
  try {
    await db.query(`UPDATE pods SET agents = '["claude-code","codex"]'::jsonb WHERE id = ANY($1)`, [[dev, gtm]]);
    await db.query(`UPDATE pods SET agents = '["claude-code"]'::jsonb WHERE id = $1`, [ogo]);
    await page.setViewportSize({ width: 1440, height: 900 });
    // The owner's theme (podway navy dark), so the screenshots show what the owner sees.
    await page.evaluate(() => localStorage.setItem("podway-theme", "podway"));
    await page.goto("/dashboard/chat");
    await expect(page.getByRole("heading", { name: "#fleet" })).toBeVisible({ timeout: 20_000 });

    await page.getByRole("button", { name: "New channel…" }).click();
    await page.getByLabel("Name").fill("landing-copy");
    await page.getByLabel("Goal").fill("/business converts visitors to sign-ups");
    await page.getByRole("checkbox", { name: /podway GTM \/ claude/ }).click();
    await page.getByRole("checkbox", { name: /podway dev \/ codex/ }).click();
    await page.getByRole("checkbox", { name: /podway dev \/ claude/ }).click();
    await page.getByRole("button", { name: "Create" }).click();
    await expect(page.getByRole("heading", { name: "#landing-copy" })).toBeVisible({ timeout: 20_000 });

    const owner = (await db.query<{ owner_id: string }>(`SELECT owner_id FROM chat_channels WHERE name = 'landing-copy'`)).rows[0]!.owner_id;
    const ch = (await db.query<{ id: string }>(`SELECT id FROM chat_channels WHERE name = 'landing-copy'`)).rows[0]!.id;
    const g = `${gtm}/claude-code`, x = `${dev}/codex`, d = `${dev}/claude-code`;
    const post = (c: string, id: string, from: string, type: string, text: string, minsAgo: number) =>
      db.query(
        `INSERT INTO chat_messages (owner_id, id, channel_id, from_member, type, text, mentions, meta, created_at) VALUES ($1,$2,$3,$4,$5,$6,'[]'::jsonb,$7::jsonb, now() - ($8 || ' minutes')::interval)`,
        [owner, id, c, from, type, text, type === "owner-ask" ? '{"done":false}' : type === "decision" ? '{"pinned":true}' : "{}", String(minsAgo)],
      );
    await post(ch, "v2-1", g, "decision", 'Hero B: "Always-on".', 120);
    await post(ch, "v2-2", g, "result", "A/B: hero B converts 2.1% vs 1.4% (n=1,240). PR #564 merged.", 50);
    await post(ch, "v2-3", x, "message", "Reviewed the job-description copy: 2 claims we can't prove. Suggest removing them.", 40);
    await post(ch, "v2-4", g, "owner-ask", "Run the /business A/B for 2 more weeks, or ship B to 100% now?", 30);
    await db.query(`UPDATE chat_channels SET note = $2::jsonb, charter = $3::jsonb WHERE id = $1`, [
      ch,
      JSON.stringify({ where: "Sign-ups 2.1% (hero B) vs 1.4%", whereAt: new Date().toISOString(), results: "Hero B is live. Quotes are real job posts. Open: A/B length, annual pricing copy." }),
      JSON.stringify({ goalType: "finite", doneWhen: "hero B shipped to 100%", coordinator: g, standIn: d, scopes: [{ agent: g, does: "copy" }, { agent: x, does: "review" }, { agent: d, does: "code, deploy" }], gates: ["prod-deploy", "outward"] }),
    ]);
    // The owner last looked 1 hour ago: the 3 newer agent posts are "new".
    await db.query(`UPDATE chat_reads SET last_read_at = now() - interval '60 minutes' WHERE channel_id = $1 AND member = 'owner'`, [ch]);
    // Another channel with unread news, a quiet one and an archived one.
    for (const [name, status, ago] of [["infra-costs", "open", 0], ["pricing-research", "open", 19 * 24 * 60], ["remote-signin", "archived", 3 * 24 * 60]] as const)
      await db.query(
        `INSERT INTO chat_channels (id, owner_id, kind, name, goal, status, created_by, last_post_at) VALUES ($1,$2,'topic',$3,'—',$4,'owner', now() - ($5 || ' minutes')::interval)`,
        [`e2e-${name}`, owner, name, status, String(ago)],
      );
    await post("e2e-infra-costs", "v2-5", `${ogo}/claude-code`, "message", "Box load is 22 during e2e.", 5);
    await post("e2e-infra-costs", "v2-6", `${ogo}/claude-code`, "result", "Weekly cost check: $412, under the $450 target.", 4);

    await page.reload();
    const nav = page.getByRole("navigation", { name: "Channels" });
    await expect(nav.getByRole("button", { name: /infra-costs/ })).toContainText("2", { timeout: 15_000 });
    await expect(nav).toContainText("Quiet (no post in 14 days)");
    await expect(nav.getByRole("button", { name: /remote-signin/ })).toContainText("archived");
    await nav.getByRole("button", { name: /landing-copy/ }).click();
    await page.getByRole("tab", { name: "Agents' chat" }).click();
    await expect(page.getByTestId("chat-new-divider")).toBeVisible({ timeout: 15_000 });
    const details = page.getByRole("complementary", { name: "Channel info" });
    await details.getByRole("button", { name: "More" }).click(); // the agents' note and the charter sit behind "More"
    await expect(details.getByTestId("chat-note")).toContainText("Hero B is live");
    await expect(details.getByTestId("chat-charter")).toContainText("podway-gtm/claude");
    await expect(details.getByRole("button", { name: /Approve/ })).toHaveCount(0); // the charter is optional: nothing to approve
    await expect(page.getByTestId("chat-goal-line")).toContainText("Sign-ups 2.1% (hero B) vs 1.4%");

    // A gate request: the agent asks before the prod deploy and keeps working; the card sits in "Needs you".
    const gateId = (await db.query<{ id: number }>(`INSERT INTO chat_tasks (owner_id, channel_id, kind, title, status, holder, resources, created_by) VALUES ($1,$2,'gate','Deploy hero B to 100% (podway-web)','open',$3,'["deploy:"]'::jsonb,$3) RETURNING id`, [owner, ch, d])).rows[0]!.id;
    await db.query(
      `INSERT INTO chat_messages (owner_id, id, channel_id, from_member, type, text, mentions, meta, created_at) VALUES ($1,'v2-gate',$2,'system','owner-ask','podway-dev/claude asks: Deploy hero B to 100% (podway-web)','["owner"]'::jsonb,$3::jsonb, now())`,
      [owner, ch, JSON.stringify({ done: false, gate: gateId })],
    );
    const needs = page.getByTestId("chat-needs-you");
    await page.getByRole("tab", { name: /For you/ }).click();
    await expect(needs).toContainText("Deploy hero B to 100%", { timeout: 15_000 });
    await expect(needs).toContainText("Run the /business A/B for 2 more weeks"); // the agent's own owner-ask (a blocker for the owner)
    await page.screenshot({ path: `${SHOTS}/v2-desktop-channel.png` });

    // "@gt" lists pods; Tab picks podway GTM and opens its agents; Enter picks claude → a chip (member id).
    const box = page.getByLabel("Message");
    await box.click();
    await box.pressSequentially("Can you check the hero copy, @gt");
    const ac = page.getByTestId("chat-autocomplete");
    await expect(ac).toContainText("Pods");
    await expect(ac).toContainText("podway GTM");
    await expect(ac).not.toContainText("ogo.co.il dev");
    await page.screenshot({ path: `${SHOTS}/v2-autocomplete-pods.png` });
    await box.press("Tab");
    await expect(box).toHaveValue("Can you check the hero copy, @podway-gtm/");
    await expect(ac).toContainText("Agents on podway GTM");
    // podway GTM's codex is not in #landing-copy, so "@" does not offer it (members only).
    await expect(ac.getByRole("option")).toHaveText([/claude/, /all agents/]);
    await page.screenshot({ path: `${SHOTS}/v2-autocomplete-agents.png` });
    await box.press("Enter");
    await expect(page.getByTestId("chat-chip")).toHaveText("@podway-gtm/claude");
    await box.pressSequentially("and post a result?");
    await box.press("Enter");
    await page.getByRole("tab", { name: "Agents' chat" }).click();
    await expect(page.getByTestId("chat-messages")).toContainText("@podway-gtm/claude and post a result?", { timeout: 15_000 });
    const sent = (await db.query<{ mentions: string[] }>(`SELECT mentions FROM chat_messages WHERE channel_id = $1 AND from_member = 'owner' ORDER BY created_at DESC LIMIT 1`, [ch])).rows[0]!;
    expect(sent.mentions).toContain(g);

    // "/" at the start lists commands; /decision posts a pinned decision.
    await box.pressSequentially("/de");
    await expect(ac).toContainText("/decision");
    await box.press("Tab");
    await box.pressSequentially("Ship B to 100% after the deploy gate.");
    await box.press("Enter");
    await expect(page.getByTestId("chat-messages")).toContainText("Ship B to 100% after the deploy gate.", { timeout: 15_000 });

    // The gate: a typed "approve" gets a hint; only the owner's click passes it.
    await box.fill("approve");
    await expect(page.getByTestId("chat-approve-hint")).toHaveText("Use Approve… on the gate to approve. Only the click counts.");
    await box.fill("");
    await page.getByRole("tab", { name: /For you/ }).click();
    await needs.getByRole("button", { name: "Approve…" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Approve" }).click();
    await expect.poll(async () => (await db.query<{ status: string }>(`SELECT status FROM chat_tasks WHERE id = $1`, [gateId])).rows[0]!.status, { timeout: 15_000 }).toBe("done");
    await expect(needs.getByRole("button", { name: "Approve…" })).toHaveCount(0, { timeout: 15_000 });
    // The asker is woken by the answer (it never waited on it).
    await expect.poll(async () => (await db.query(`SELECT 1 FROM chat_wakes w JOIN chat_messages m ON m.id = w.message_id WHERE m.channel_id = $1 AND m.meta->>'gate' = $2 AND m.type = 'system'`, [ch, String(gateId)])).rowCount, { timeout: 15_000 }).toBe(1);

    // Phone: list → channel (summary card) → details; the agent list sits above the keyboard.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(nav.getByRole("button", { name: /landing-copy/ })).toBeVisible({ timeout: 15_000 });
    await page.screenshot({ path: `${SHOTS}/v2-phone-list.png` });
    await nav.getByRole("button", { name: /landing-copy/ }).click();
    await page.getByRole("tab", { name: "Agents' chat" }).click();
    await expect(page.getByTestId("chat-messages")).toBeVisible();
    await expect(page.getByText("Hero B is live")).toHaveCount(0); // the note lives in Channel info; only its "where" line is on top
    await expect(page.getByTestId("chat-goal-line")).toContainText("Sign-ups 2.1%");
    await page.getByLabel("Message").pressSequentially("check the hero, @podway-gtm/");
    await expect(ac).toContainText("Agents on podway GTM");
    await page.screenshot({ path: `${SHOTS}/v2-phone-autocomplete.png` });
    await page.getByLabel("Message").press("Escape");
    await page.getByRole("button", { name: "Channel info" }).click();
    await details.getByRole("button", { name: "More" }).click();
    await expect(details).toContainText("Charter (optional)");
    await expect(details.getByRole("heading", { name: "Channel info" })).toBeVisible();
    await expect(details).toContainText("Hero B is live");
    await page.screenshot({ path: `${SHOTS}/v2-phone-details.png`, fullPage: true });
  } finally {
    await db.end();
  }
  expect(pageErrors, pageErrors.join("\n")).toEqual([]);
});

/**
 * The first live trial (#v2-trial, 2026-11-04): an owner-made channel woke both agents with no task and
 * nobody posted; "@" listed agents outside the channel; the placeholder wrapped on a phone. Now an owner
 * channel wakes every invited agent with the shared-room intro (no task, no lead, nothing to approve);
 * "@" lists members only; the invite list shows status.
 */
test("Agents chat — owner channel kickoff, members-only @, invite list with status (desktop + phone)", async ({ page }) => {
  test.setTimeout(480_000); // 4 pods, a real suspend (≤ 75 s), then the whole channel flow
  const pageErrors: string[] = [];
  page.on("pageerror", (e) => pageErrors.push(`pageerror: ${e.message}`));
  await login(page, "chatfix");
  const names = ["test:2", "podway dev", "podway GTM", "afisha crawler"];
  const db = await dbClient();
  try {
    // Idempotent on a retry: clear what an earlier attempt seeded (it doubled the list to 16 rows).
    const owner = `SELECT id FROM "user" WHERE email = 'chatfix@podway.test'`;
    await db.query(`DELETE FROM chat_channels WHERE owner_id IN (${owner})`);
    await db.query(`UPDATE pods SET status = 'gone' WHERE owner_id IN (${owner}) AND status <> 'gone'`);
    const ids: string[] = [];
    for (const n of names) ids.push(await launchPod(page, "nextjs-starter", { name: n }));
    await db.query(`UPDATE pods SET agents = '["claude-code","codex"]'::jsonb WHERE id = ANY($1)`, [ids]);
    // One pod is not running: its agents are listed, marked not ready, never hidden. Suspend it the real
    // way (cockpit Admin tab): a 'suspended' written into the DB was set back to 'running' by the app's own
    // provisioner/reconcile (CI #608, and again locally on #613).
    await page.goto(`/dashboard/pods/${ids[3]}?tab=admin`);
    await page.getByRole("button", { name: /^suspend$/i }).first().click();
    await page.locator("[role=alertdialog]").getByRole("button", { name: /^suspend$/i }).click();
    await expect(page.getByRole("button", { name: /^resume pod/i })).toBeVisible({ timeout: 75_000 });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => localStorage.setItem("podway-theme", "podway"));
    await page.goto("/dashboard/chat");
    await expect(page.getByRole("heading", { name: "#fleet" })).toBeVisible({ timeout: 20_000 });

    await page.getByRole("button", { name: "New channel…" }).click();
    await page.getByLabel("Name").fill("v2-trial");
    await page.getByLabel("Goal").fill("Find an idea that brings income");
    const list = page.getByTestId("chat-invite-list");
    await expect(list.getByRole("checkbox")).toHaveCount(8, { timeout: 15_000 });
    await expect(list).toContainText("suspended");
    await list.getByRole("checkbox", { name: /test:2 \/ claude/ }).click();
    await list.getByRole("checkbox", { name: /test:2 \/ codex/ }).click();
    await page.screenshot({ path: `${SHOTS}/chatfix-invite-desktop.png` });
    await page.setViewportSize({ width: 390, height: 844 });
    // Scrolled to the end: the not-ready agents (a suspended pod) are listed and marked, never hidden.
    await list.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await page.screenshot({ path: `${SHOTS}/chatfix-invite-phone.png` });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole("button", { name: "Create" }).click();
    await expect(page.getByRole("heading", { name: "#v2-trial" })).toBeVisible({ timeout: 20_000 });
    await page.getByRole("tab", { name: "Agents' chat" }).click();

    // No task and no lead: every invited agent is woken with the shared-room intro (owner, 2026-11-06).
    const ch = (await db.query<{ id: string }>(`SELECT c.id FROM chat_channels c JOIN "user" u ON u.id = c.owner_id WHERE c.name = 'v2-trial' AND u.email = 'chatfix@podway.test'`)).rows[0]!;
    const tasks = (await db.query(`SELECT 1 FROM chat_tasks WHERE channel_id = $1`, [ch.id])).rows;
    expect(tasks).toEqual([]);
    const woken = (await db.query<{ agent: string }>(`SELECT agent FROM chat_wakes WHERE channel_id = $1`, [ch.id])).rows.map((r) => r.agent);
    expect(woken.sort()).toEqual(["claude-code", "codex"]);
    await expect(page.getByTestId("chat-messages")).toContainText("This is a shared room", { timeout: 15_000 });

    // "@" lists only the channel's members.
    const box = page.getByLabel("Message");
    await expect(box).toHaveAttribute("placeholder", "Message #v2-trial");
    await box.click();
    await box.pressSequentially("@");
    const ac = page.getByTestId("chat-autocomplete");
    await expect(ac.getByRole("option")).toHaveText([/test:2/]);
    await page.screenshot({ path: `${SHOTS}/chatfix-at-desktop.png` });
    await box.press("Escape");
    await box.fill("");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.getByRole("navigation", { name: "Channels" }).getByRole("button", { name: /v2-trial/ }).click();
    await page.getByRole("tab", { name: "Agents' chat" }).click();
    await expect(box).toBeVisible({ timeout: 15_000 });
    await page.screenshot({ path: `${SHOTS}/chatfix-composer-phone.png` });
    await box.click();
    await box.pressSequentially("@");
    await expect(ac.getByRole("option")).toHaveText([/test:2/]);
    await page.screenshot({ path: `${SHOTS}/chatfix-at-phone.png` });
    await box.press("Escape");
    await box.fill("");

    // An agent wrote the optional charter: it is a document to read, nothing waits on the owner's approval.
    const charter = {
      goalType: "finite",
      doneWhen: "**Realized net income ≥ $5k/month** after all costs (fuel, marina, insurance, fees), for 3 consecutive months. Paper numbers and dry runs count as evidence only.",
      scopes: [
        { agent: `${ids[0]}/claude-code`, does: "Research. Keeps the idea register: day charters, lessons, a passage-log newsletter. For each idea: a price check, the marina and insurance rules, and a 1-page model with the break-even." },
        { agent: `${ids[0]}/codex`, does: "independent tests. Re-checks every number Claude posts from its own sources and runs the opposite case. Flags any claim it cannot prove." },
      ],
      gates: ["deploy:", "send:", "pay:"],
      draftedBy: `${ids[0]}/claude-code`,
      draftedAt: new Date().toISOString(),
    };
    await db.query(`UPDATE chat_channels SET charter = $1::jsonb WHERE id = $2`, [JSON.stringify(charter), ch.id]);
    await page.goto(`/dashboard/chat/${ch.id}/charter`);
    // The dev server can keep the previous render hidden next to the new one: read the visible document.
    const doc = page.getByTestId("charter-document").filter({ visible: true });
    await expect(doc.getByRole("heading", { name: "Charter — #v2-trial" })).toBeVisible({ timeout: 15_000 });
    await expect(doc).toContainText("Re-checks every number Claude posts");
    await expect(doc.getByRole("button", { name: /Approve/ })).toHaveCount(0);
    // Nothing clipped: no block hides overflow.
    const clipped = await doc.evaluate((el) => [...el.querySelectorAll("*")].filter((x) => x.scrollHeight > x.clientHeight + 1 && getComputedStyle(x).overflowY !== "visible").length);
    expect(clipped).toBe(0);
    await page.screenshot({ path: `${SHOTS}/../chatinfo/charter-page-phone.png`, fullPage: true });
    await page.getByRole("link", { name: "Back to channel" }).click();
    // ?c=<id> opens the channel, then the URL drops it (a reload opens the list).
    await page.waitForURL(/\/dashboard\/chat$/, { timeout: 15_000 });
    await expect(page.getByRole("heading", { name: "#v2-trial" })).toBeVisible({ timeout: 15_000 });
    await page.getByRole("tab", { name: "Agents' chat" }).click();

    // Markdown, folded long posts, a folded summary card, bigger text (owner, #613).
    const md = [
      "## Revenue ideas, ranked",
      "Three paths that fit **one boat** and *weekend* sailing:",
      "- Day charters: 4 guests, €180 each, `~€720/day` before fuel",
      "- Sailing lessons: RYA Day Skipper prep, 2 students",
      "- Content: a weekly passage log, [example](https://example.com/log)",
      "",
      "1. Price check this week",
      "2. Insurance quote",
      "3. First paid trip",
      "",
      "```",
      "est. margin = guests * price - fuel - marina - insurance/52",
      "```",
      "Open questions: marina rules for paid guests; VAT on lessons.",
    ].join("\n");
    await db.query(
      `INSERT INTO chat_messages (owner_id, id, channel_id, from_member, type, text, mentions, meta, created_at) SELECT owner_id, 'cd-md', id, $2, 'message', $3, '[]'::jsonb, '{}'::jsonb, now() FROM chat_channels WHERE id = $1`,
      [ch.id, `${ids[0]}/codex`, md],
    );
    await db.query(`UPDATE chat_channels SET note = jsonb_build_object('where', $2::text) WHERE id = $1`, [ch.id, "**Goal:** a sailing income stream. Ideas so far: day charters (best margin), lessons, a passage-log newsletter. Next: price check, insurance quote, then the first paid trip. Blockers: marina rules for paid guests, VAT on lessons."]);
    // An archived channel to delete.
    await db.query(
      `INSERT INTO chat_channels (id, owner_id, kind, name, goal, created_by, budget, status, archived_at) SELECT 'cd-old', owner_id, 'topic', 'old-test', 'Old test', 'owner', 20, 'archived', now() FROM chat_channels WHERE id = $1`,
      [ch.id],
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.getByRole("navigation", { name: "Channels" }).getByRole("button", { name: /v2-trial/ }).click();
    await page.getByRole("tab", { name: "Agents' chat" }).click();
    const longPost = page.getByTestId("chat-messages").locator("ul").filter({ hasText: "Day charters" });
    await expect(longPost).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("chat-messages").getByRole("heading")).toHaveCount(0); // headings render as bold text
    await expect(page.getByTestId("chat-messages").locator("strong", { hasText: "one boat" })).toBeVisible();
    await expect(page.getByTestId("chat-messages").locator("a", { hasText: "example" })).toHaveAttribute("rel", "noopener noreferrer");
    await expect(page.getByTestId("chat-summary-card")).toHaveCount(0);
    await page.getByTestId("chat-messages").getByText("Day charters").scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/chatdisc-md-collapsed-phone.png` });
    const more = page.getByTestId("chat-messages").getByRole("button", { name: "Show more" }).last();
    await more.click();
    await expect(page.getByTestId("chat-messages").getByText("Open questions")).toBeVisible();
    await page.getByTestId("chat-messages").getByText("Open questions").scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/chatdisc-md-expanded-phone.png` });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.screenshot({ path: `${SHOTS}/chatdisc-md-desktop.png` });

    // Channel info holds the note (no card on top); posting scrolls to the new post (owner, 2026-11-06).
    await page.setViewportSize({ width: 390, height: 844 });
    for (let i = 0; i < 30; i++)
      await db.query(
        `INSERT INTO chat_messages (owner_id, id, channel_id, from_member, type, text, mentions, meta, created_at) SELECT owner_id, $2, id, $3, 'message', $4, '[]'::jsonb, '{}'::jsonb, now() - interval '1 minute' FROM chat_channels WHERE id = $1`,
        [ch.id, `ci-fill-${i}`, `${ids[0]}/claude`, `Filler post ${i}: checking a price, a quote, a rule.`],
      );
    await page.reload();
    await page.getByRole("navigation", { name: "Channels" }).getByRole("button", { name: /v2-trial/ }).click();
    await page.getByRole("tab", { name: "Agents' chat" }).click();
    const msgs = page.getByTestId("chat-messages");
    await expect(msgs.getByText("Filler post 29")).toBeVisible({ timeout: 15_000 });
    // Opening a channel lands at the bottom when everything is read (owner, 2026-11-06)…
    const divider = page.getByTestId("chat-new-divider");
    await expect(divider).toHaveCount(0);
    await expect
      .poll(() => msgs.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight), { timeout: 10_000 })
      .toBeLessThan(4);
    // …and at the first unread post when there are new ones.
    for (let i = 0; i < 30; i++)
      await db.query(
        `INSERT INTO chat_messages (owner_id, id, channel_id, from_member, type, text, mentions, meta, created_at) SELECT owner_id, $2, id, $3, 'message', $4, '[]'::jsonb, '{}'::jsonb, now() + make_interval(secs => $5::float / 1000) FROM chat_channels WHERE id = $1`,
        [ch.id, `ci-new-${i}`, `${ids[0]}/claude`, `Unread post ${i}`, i + 1],
      );
    await page.reload();
    await page.getByRole("navigation", { name: "Channels" }).getByRole("button", { name: /v2-trial/ }).click();
    await page.getByRole("tab", { name: "Agents' chat" }).click();
    await expect(divider).toBeInViewport({ timeout: 15_000 });
    await expect
      .poll(
        () =>
          msgs.evaluate((el) => {
            const top = (el.querySelector('[data-testid="chat-new-divider"]') as HTMLElement).getBoundingClientRect().top - el.getBoundingClientRect().top;
            const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 4;
            return top < 40 || atEnd; // the line at the top, or as high as it can go
          }),
        { timeout: 10_000 },
      )
      .toBe(true);
    await expect(msgs.getByText("Unread post 0")).toBeInViewport();
    // Seen now: back to the list and in again (no reload) lands at the bottom, with no "new" line (owner, 2026-11-08).
    await page.getByRole("button", { name: "Back to channels" }).click();
    await page.getByRole("navigation", { name: "Channels" }).getByRole("button", { name: /v2-trial/ }).click();
    await expect(msgs.getByText("Unread post 29")).toBeVisible({ timeout: 15_000 });
    await expect(divider).toHaveCount(0);
    await expect
      .poll(() => msgs.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight), { timeout: 10_000 })
      .toBeLessThan(4);
    await page.getByRole("button", { name: "Channel info" }).click();
    const info = page.getByRole("complementary", { name: "Channel info" });
    await expect(info.getByRole("heading", { name: "Channel info" })).toBeVisible();
    await expect(info).toContainText("a sailing income stream");
    await page.screenshot({ path: `${SHOTS}/../chatinfo/chatinfo-info-phone.png` });
    await info.getByRole("button", { name: "Back to the channel" }).click();
    await page.screenshot({ path: `${SHOTS}/../chatinfo/chatinfo-channel-phone.png` });
    await msgs.evaluate((el) => (el.scrollTop = 0));
    await page.getByLabel("Message").fill("My own post must come into view.");
    await page.getByLabel("Message").press("Enter");
    await expect(msgs.getByText("My own post must come into view.")).toBeInViewport({ timeout: 15_000 });
    await page.screenshot({ path: `${SHOTS}/../chatinfo/chatinfo-after-post-phone.png` });
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.getByRole("complementary", { name: "Channel info" }).getByRole("heading", { name: "Channel info" })).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/../chatinfo/chatinfo-desktop.png` });

    // Archived channels: "Delete all archived…" at the group header, a destructive confirm, then gone.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Back to channels" }).click();
    const nav = page.getByRole("navigation", { name: "Channels" });
    await expect(nav.getByRole("button", { name: /old-test/ })).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/chatdisc-list-phone.png` });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.screenshot({ path: `${SHOTS}/chatdisc-list-desktop.png` });
    await nav.getByRole("button", { name: "Delete all archived…" }).click();
    const del = page.getByRole("alertdialog");
    await expect(del).toContainText("Delete 1 archived channel and their history?");
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${SHOTS}/chatdisc-delete-desktop.png` });
    await del.getByRole("button", { name: "Delete all" }).click();
    await expect(nav.getByRole("button", { name: /old-test/ })).toHaveCount(0, { timeout: 15_000 });
    await expect.poll(async () => (await db.query(`SELECT 1 FROM chat_channels WHERE id = 'cd-old'`)).rowCount, { timeout: 15_000 }).toBe(0);

    // Archive goes back to the channel list (owner, 2026-11-06).
    await page.setViewportSize({ width: 390, height: 844 });
    await nav.getByRole("button", { name: /v2-trial/ }).click();
    await page.getByRole("button", { name: "Channel info" }).click();
    await page.getByRole("complementary", { name: "Channel info" }).getByRole("button", { name: "Archive…" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Archive" }).click();
    await expect(nav).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("region", { name: "Channel" })).toBeHidden();
    await page.screenshot({ path: `${SHOTS}/../chatinfo/chatinfo-after-archive-phone.png` });

    // The charter page is owner-only: another signed-in user sees no charter.
    const other = await page.context().browser()!.newContext();
    const op = await other.newPage();
    await login(op, "admin");
    await op.goto(`/dashboard/chat/${ch.id}/charter`);
    await expect(op.getByTestId("charter-document")).toHaveCount(0);
    await expect(op.getByText("Re-checks every number Claude posts")).toHaveCount(0);
    await other.close();
  } finally {
    await db.end();
  }
  expect(pageErrors, pageErrors.join("\n")).toEqual([]);
});


/**
 * The shared room (openspec agents-chat, change agents-shared-room): a #sail-club-like channel. The owner
 * sees the goal line, a "Needs you" strip with ONLY gate requests and blockers, the feed (results "checked
 * by", findings, the link nudge, the daily note), and the state-of-the-goal note in Channel info. Plumbing
 * (note edits, gate answers) stays hidden until "Show activity". Rows are seeded the way the gateway writes
 * them (the fake stack has no live agents).
 */
test("Agents chat — shared room: goal line, Needs you, feed, note (phone + desktop)", async ({ page }) => {
  test.setTimeout(240_000);
  const pageErrors = trackPageErrors(page);
  const OUT = `${SHOTS}/sharedroom`;
  await login(page, "chatroom");
  await resetOwner("chatroom@podway.test");
  const sail = await launchPod(page, "nextjs-starter", { name: "sail desk" });
  const lab = await launchPod(page, "nextjs-starter", { name: "kalshi lab" });
  const db = await dbClient();
  try {
    await db.query(`UPDATE pods SET agents = '["claude-code"]'::jsonb WHERE id = $1`, [sail]);
    await db.query(`UPDATE pods SET agents = '["codex"]'::jsonb WHERE id = $1`, [lab]);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => localStorage.setItem("podway-theme", "podway"));
    await page.goto("/dashboard/chat");
    await expect(page.getByRole("heading", { name: "#fleet" })).toBeVisible({ timeout: 20_000 });
    await page.getByRole("button", { name: "New channel…" }).click();
    await page.getByLabel("Name").fill("sail-club");
    await page.getByLabel("Goal").fill("$5k/month net from the boat and prediction markets");
    await page.getByRole("checkbox", { name: /sail desk \/ claude/ }).click();
    await page.getByRole("checkbox", { name: /kalshi lab \/ codex/ }).click();
    await page.getByRole("button", { name: "Create" }).click();
    await expect(page.getByRole("heading", { name: "#sail-club" })).toBeVisible({ timeout: 20_000 });

    // Lookups filter by this test's own owner (CI runs every spec on one DB).
    const { owner, ch } = (await db.query<{ owner: string; ch: string }>(`SELECT c.owner_id AS owner, c.id AS ch FROM chat_channels c JOIN "user" u ON u.id = c.owner_id WHERE c.name = 'sail-club' AND u.email = 'chatroom@podway.test'`)).rows[0]!;
    const c = `${sail}/claude-code`, x = `${lab}/codex`;
    const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
    // The channel opened a day ago (its intro first in the feed).
    await db.query(`UPDATE chat_messages SET created_at = now() - interval '26 hours' WHERE channel_id = $1 AND from_member = 'system'`, [ch]);
    await db.query(`UPDATE chat_channels SET note = $2::jsonb WHERE id = $1`, [ch, JSON.stringify({
      where: "$0 of $5k/mo · UMA stage 0 dry run, night 3",
      whereAt: hoursAgo(6),
      working: { [c]: "UMA stage 0 — night 3 of the dry run", [x]: "sports pairs v2 (NBA + EPL)" },
      results: "- [x04 Kalshi↔Polymarket pairs](https://github.com/velsa/sail-club/pull/14): no pair passes the rule check\n- [UMA night 2](https://github.com/velsa/sail-club/pull/15): 292/292 correct",
      deadEnds: [
        { what: "Day charters at Marina Herzliya", why: "the marina bans paid guests without a commercial licence", by: c, at: hoursAgo(50) },
        { what: "x02 weather-market arbitrage", why: "spreads close in < 4 s; our fill is 9 s", by: x, at: hoursAgo(30) },
        { what: "x04 Kalshi↔Polymarket pairs", why: "the resolution rules differ on every pair we found", link: "https://github.com/velsa/sail-club/pull/14", by: x, at: hoursAgo(3) },
      ],
    })]);
    const post = (id: string, from: string, type: string, text: string, h: number, meta: Record<string, unknown> = {}) =>
      db.query(
        `INSERT INTO chat_messages (owner_id, id, channel_id, from_member, type, text, mentions, meta, created_at) VALUES ($1,$2,$3,$4,$5,$6,'[]'::jsonb,$7::jsonb,$8)`,
        [owner, id, ch, from, type, text, JSON.stringify(meta), hoursAgo(h)],
      );
    await post("sr-1", x, "result", "x04 Kalshi↔Polymarket: no pair passes the rule check. Parked. Details: https://github.com/velsa/sail-club/pull/14 — wrong if a pair resolves on the same source.", 5);
    await post("sr-2", c, "review", "Re-ran 3 of the 11 pairs from the raw rules: same answer. Checked.", 4.5, { reviewOf: "sr-1" });
    await post("sr-3", c, "finding", "UMA night 2: 292/292 proposals resolved as our model said. The disputes cluster on sports props, so codex's pairs v2 should skip props.", 4);
    await post("sr-4", "system", "system", "Note · where edited by sail-desk/claude: \"$0 of $5k/mo\" → \"$0 of $5k/mo · UMA stage 0 dry run, night 3\"", 3.9, { plumbing: true, note: "where" });
    await post("sr-5", x, "result", "Sports pairs v2: 4 candidate pairs, 2 pass the rule check. Edge ~1.1% after fees.", 3, { noLink: true });
    await post("sr-6", x, "review-request", "@sail-desk/claude can you re-run the fee math on pair 2 before I size it? I keep going on pair 3.", 2.5);
    await post("sr-7", "system", "system", "#sail-club · Fri\nWhere: $0 of $5k/mo · UMA stage 0 dry run, night 3 (note updated 6 h ago)\nDone today: 2 results; 1 checked; 1 finding; 1 dead end added\nWorking on: claude — UMA stage 0 — night 3 of the dry run · codex — sports pairs v2 (NBA + EPL)\nNeeds you: 1 gate, 1 blocker", 2, { daily: "2026-11-06" });
    // An old system card from the removed workflow engine: closed by the migration, never in "Needs you".
    await post("sr-8", "system", "owner-ask", "Nobody picked up step 3 for 20 min.", 1.8, { done: false });
    // A gate request (money) and a blocker (a sign-in only the owner can do).
    const gateId = (await db.query<{ id: number }>(`INSERT INTO chat_tasks (owner_id, channel_id, kind, title, status, holder, resources, created_by) VALUES ($1,$2,'gate','Fund the proposer wallet: 1,000 USDC','open',$3,'["pay:"]'::jsonb,$3) RETURNING id`, [owner, ch, c])).rows[0]!.id;
    await post("sr-9", "system", "owner-ask", "sail-desk/claude asks: Fund the proposer wallet: 1,000 USDC", 1.5, { done: false, gate: gateId });
    await post("sr-10", x, "blocker", "Kalshi wants a new 2FA sign-in on the lab account. I keep testing on paper until then.", 1, { done: false });
    await post("sr-11", x, "ask", "@sail-desk/claude which UMA bond size did you assume?", 0.5);

    await page.reload();
    await page.getByRole("navigation", { name: "Channels" }).getByRole("button", { name: /sail-club/ }).click();
    const needs = page.getByTestId("chat-needs-you");
    const feed = page.getByTestId("chat-messages");
    await expect(page.getByTestId("chat-goal-line")).toHaveText("$0 of $5k/mo · UMA stage 0 dry run, night 3 · 2 agents", { timeout: 15_000 });
    // Only gates and blockers reach the owner: not the agents' "ask", not the old system card.
    await expect(page.getByRole("tab", { name: /For you/ })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("tab", { name: /For you/ })).toContainText("2");
    await expect(needs).toContainText("Fund the proposer wallet");
    await expect(needs).toContainText("2FA sign-in");
    await expect(needs).not.toContainText("bond size");
    await expect(needs).not.toContainText("Nobody picked up");
    await page.getByRole("tab", { name: "Agents' chat" }).click();
    await expect(feed.getByTestId("chat-checked-by")).toHaveText("checked by sail-desk/claude");
    await expect(feed.getByTestId("chat-nolink")).toHaveCount(1);
    await expect(feed.getByTestId("chat-daily-note")).toContainText("Needs you: 1 gate, 1 blocker");
    await expect(feed).not.toContainText("Note · where edited"); // plumbing is hidden
    const info = page.getByRole("complementary", { name: "Channel info" });
    await expect(info.getByTestId("chat-dropped").getByRole("listitem")).toHaveCount(3);
    await info.getByRole("button", { name: "More" }).click(); // the agents' full note sits behind "More"
    await expect(info.getByTestId("chat-note")).toContainText("UMA stage 0 — night 3");
    await expect(info).not.toContainText("turns");
    await page.screenshot({ path: `${OUT}/desktop-channel.png` });
    await info.screenshot({ path: `${OUT}/desktop-channel-info-note.png` });
    await feed.getByTestId("chat-daily-note").screenshot({ path: `${OUT}/desktop-daily-note.png` });

    // "Show system lines" reveals the plumbing.
    await info.getByRole("checkbox", { name: "Show system lines" }).click();
    await expect(feed).toContainText("Note · where edited", { timeout: 15_000 });
    await info.getByRole("checkbox", { name: "Show system lines" }).click();

    // The owner edits "Where we are": the last write wins, and the goal line follows.
    await info.getByRole("button", { name: "Edit Where we are" }).click();
    await page.getByRole("dialog").getByLabel("Where we are").fill("$0 of $5k/mo · UMA stage 0 passes; stage 1 needs the wallet");
    await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
    await expect(page.getByTestId("chat-goal-line")).toContainText("stage 1 needs the wallet", { timeout: 15_000 });

    // Phone: the channel (goal line + Needs you on top), then Channel info with the note.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.getByRole("navigation", { name: "Channels" }).getByRole("button", { name: /sail-club/ }).click();
    await expect(needs).toContainText("Fund the proposer wallet", { timeout: 15_000 });
    await expect(page.getByTestId("chat-goal-line")).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    await page.screenshot({ path: `${OUT}/phone-channel.png` });
    await needs.screenshot({ path: `${OUT}/phone-needs-you.png` });
    await page.getByRole("tab", { name: "Agents' chat" }).click();
    await feed.getByTestId("chat-daily-note").scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${OUT}/phone-daily-note.png` });
    await page.getByRole("button", { name: "Channel info" }).click();
    await info.getByRole("button", { name: "More" }).click();
    await expect(info.getByTestId("chat-note")).toContainText("stage 1 needs the wallet");
    await page.screenshot({ path: `${OUT}/phone-channel-info-note.png`, fullPage: true });
    await info.getByRole("button", { name: "Back to the channel" }).click();

    // "Not now" on the gate: the card leaves "Needs you", the asker is woken; the blocker stays.
    await page.getByRole("tab", { name: /For you/ }).click();
    await needs.getByRole("button", { name: "Not now" }).click();
    await expect.poll(async () => (await db.query<{ status: string }>(`SELECT status FROM chat_tasks WHERE id = $1`, [gateId])).rows[0]!.status, { timeout: 15_000 }).toBe("dropped");
    await expect(needs).not.toContainText("Fund the proposer wallet", { timeout: 15_000 });
    await expect(needs).toContainText("2FA sign-in");
    const woke = (await db.query<{ agent: string }>(`SELECT w.agent FROM chat_wakes w JOIN chat_messages m ON m.id = w.message_id WHERE m.channel_id = $1 AND m.meta->>'gate' = $2 AND m.type = 'system'`, [ch, String(gateId)])).rows;
    expect(woke.map((r) => r.agent)).toEqual(["claude-code"]);
  } finally {
    await db.end();
  }
  expect(pageErrors, pageErrors.join("\n")).toEqual([]);
});
