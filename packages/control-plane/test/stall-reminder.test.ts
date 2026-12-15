import { describe, it, expect } from "vitest";
import { createTestDb, user, podEvents } from "@podway/db";
import { DrizzlePodStore } from "../src/drizzle-store.js";
import { StallReminderService, drizzleStallDeps, stallEmail } from "../src/stall-reminder.js";
import type { PodRecord } from "../src/types.js";

const HOUR = 3_600_000;

function pod(p: Partial<PodRecord> & { id: string; ownerId: string }): PodRecord {
  return {
    name: null, environmentName: "nextjs-starter", status: "running", agentAuth: "subscription", claudeLoginExpiresAt: null,
    region: "", keepAwake: false, lifecycle: "always-on", autoUpdate: "inherit", previewPublic: false, previewAppAuth: false,
    githubRepo: null, agents: ["claude-code"], authedAt: null, authUrl: null, codexDevices: null, sessionUrl: null, machineId: null,
    imageDigest: null, configHash: null, relentlessHold: false, relentlessWake: false, nonpaymentSuspendedAt: null, updatingSince: null,
    updateQueuedSince: null, maintenanceKind: null, updateStage: null, t3Control: false, t3Since: null, t3Stage: null, t3Connected: false,
    provider: "incus", size: "m", diskGb: 20, provisionAttempts: 0, provisionLeaseUntil: null, provisionError: null, walkthroughSeenAt: null,
    createdAt: new Date().toISOString(), lastActiveAt: new Date().toISOString(),
    ...p,
  } as PodRecord;
}

/** The at-most-once rule and the "stalled" rule run on the real schema (PGlite + the real migrations). */
describe("the 'your pod is ready for you' reminder", () => {
  it("emails only a stalled owner 24–72 h after sign-up, once, and respects the email setting", async () => {
    const { db, close } = await createTestDb();
    try {
      const now = Date.now();
      const at = (h: number) => new Date(now - h * HOUR);
      await db.insert(user).values([
        { id: "stalled", name: "Dana", email: "stalled@x.com", createdAt: at(25) },
        { id: "authed", name: "A", email: "authed@x.com", createdAt: at(25) },
        { id: "opened", name: "O", email: "opened@x.com", createdAt: at(25) },
        { id: "fresh", name: "F", email: "fresh@x.com", createdAt: at(5) }, // too early
        { id: "old", name: "Old", email: "old@x.com", createdAt: at(100) }, // before the window: never mailed on a deploy
        { id: "optout", name: "N", email: "optout@x.com", createdAt: at(25), reminderEmails: false },
        { id: "nopod", name: "P", email: "nopod@x.com", createdAt: at(25) },
      ]);
      const store = new DrizzlePodStore(db);
      for (const id of ["stalled", "authed", "opened", "fresh", "old", "optout"]) await store.create(pod({ id: `pod-${id}`, ownerId: id, name: `${id} pod` }));
      await store.update("pod-authed", { authedAt: new Date().toISOString() });
      await db.insert(podEvents).values({ id: "e1", podId: "pod-opened", ownerId: "opened", type: "app_opened" });

      const emails: { to: string; subject: string; button?: string }[] = [];
      const svc = new StallReminderService({
        ...drizzleStallDeps(db),
        sendEmail: async (to, subject, c) => void emails.push({ to, subject, button: c.button?.url }),
        appUrl: "https://podway.io",
      });
      // Two gateway machines sweeping at once still send one email.
      await Promise.all([svc.sweep(now), svc.sweep(now)]);
      await svc.sweep(now + HOUR);
      expect(emails).toEqual([{ to: "stalled@x.com", subject: "Your pod is ready for you", button: "https://podway.io/dashboard/pods/pod-stalled" }]);
    } finally {
      await close();
    }
  });

  it("the email reads plainly, has one button, and says why it came", () => {
    const { subject, content } = stallEmail("my pod", "https://podway.io/dashboard/pods/abc");
    expect(subject).toBe("Your pod is ready for you");
    const text = [content.heading, ...content.paragraphs.map(String), content.button?.url, content.footer].join("\n");
    expect(content.button?.label).toBe("Open my pod");
    expect(text).toContain("connect your AI agent, or open your app");
    expect(text).toContain("it does most of the setup for you");
    expect(text).toContain("We send it one time only");
    expect(text).toContain("https://podway.io/dashboard/pods/abc");
    // ASD-STE100: no sentence longer than 20 words.
    const sentences = [content.heading, ...content.paragraphs.map(String), content.footer].join(" ").split(/[.!?]\s/);
    for (const s of sentences) expect(s.split(/\s+/).length).toBeLessThanOrEqual(20);
  });
});
