/**
 * The "your pod is waiting" reminder (activation funnel, 2026-12). ONE email, about a day after sign-up,
 * to a user who made a pod and then stalled: no agent signed in on any pod AND no app opened. Never more
 * than once per user (`claim` sets user.stall_reminder_at before sending), off when the owner turned off
 * reminder emails, cloud only (the gateway wires it outside self-host).
 *
 * Pure of I/O: the database half is `drizzleStallDeps`, so the rules are tested without a database.
 */

import { and, eq, gte, inArray, isNull, lte, podEvents, pods, user, type Database } from "@podway/db";
import type { ReminderEmail } from "./login-reminders.js";

const HOUR = 3_600_000;
/** Sent from 24 h after sign-up… */
export const STALL_AFTER_MS = 24 * HOUR;
/** …and never to an account older than 72 h, so a deploy never mails everyone who stalled in the past. */
export const STALL_UNTIL_MS = 72 * HOUR;

export interface StallCandidate {
  userId: string;
  name: string | null;
  email: string | null;
  reminderEmails: boolean;
  pods: { id: string; name: string | null; authed: boolean; appOpened: boolean }[];
}

export interface StallReminderDeps {
  /** Accounts created in [now - STALL_UNTIL_MS, now - STALL_AFTER_MS] not yet reminded, with their live pods. */
  listCandidates: (from: Date, to: Date) => Promise<StallCandidate[]>;
  /** Set stall_reminder_at if still null. false = someone already claimed it. */
  claim: (userId: string) => Promise<boolean>;
  sendEmail: (to: string, subject: string, content: ReminderEmail) => Promise<void>;
  appUrl: string;
}

/** Stalled = has a pod, but no agent signed in on any pod and no app opened. */
export function isStalled(c: StallCandidate): boolean {
  return c.pods.length > 0 && !c.pods.some((p) => p.authed || p.appOpened);
}

/** The email. Plain words (ASD-STE100): short sentences, one action. */
export function stallEmail(podName: string, link: string): { subject: string; content: Omit<ReminderEmail, "name"> } {
  return {
    subject: "Your pod is ready for you",
    content: {
      heading: "Your pod is ready for you",
      paragraphs: [
        `You made the pod **${podName}** on Podway. It is ready, but you did not use it yet.`,
        "Open your pod and do one step: connect your AI agent, or open your app.",
        "When your AI agent is connected, it does most of the setup for you. You tell it what you want.",
      ],
      button: { label: "Open my pod", url: link },
      footer:
        "You get this email because you made a pod on Podway and did not use it yet. We send it one time only. " +
        "To stop reminder emails, go to Settings, then Notifications.",
    },
  };
}

export class StallReminderService {
  constructor(private readonly deps: StallReminderDeps) {}

  /** One pass. Returns the user ids that were emailed. */
  async sweep(now = Date.now()): Promise<string[]> {
    const sent: string[] = [];
    const candidates = await this.deps.listCandidates(new Date(now - STALL_UNTIL_MS), new Date(now - STALL_AFTER_MS));
    for (const c of candidates) {
      if (!c.email || !c.reminderEmails || !isStalled(c)) continue;
      if (!(await this.deps.claim(c.userId))) continue; // claim BEFORE send: at most once, even across machines
      const pod = c.pods[0]!;
      const { subject, content } = stallEmail(pod.name?.trim() || pod.id, `${this.deps.appUrl}/dashboard/pods/${pod.id}`);
      await this.deps.sendEmail(c.email, subject, { name: c.name, ...content }).catch(() => undefined);
      sent.push(c.userId);
    }
    return sent;
  }
}

/** The database half: candidates with their live pods (newest first), and the at-most-once claim. */
export function drizzleStallDeps(db: Database): Pick<StallReminderDeps, "listCandidates" | "claim"> {
  return {
    listCandidates: async (from, to) => {
      const users = await db
        .select({ id: user.id, name: user.name, email: user.email, reminderEmails: user.reminderEmails })
        .from(user)
        .where(and(gte(user.createdAt, from), lte(user.createdAt, to), isNull(user.stallReminderAt)));
      if (!users.length) return [];
      const ids = users.map((u) => u.id);
      const [podRows, opened] = await Promise.all([
        db
          .select({ id: pods.id, name: pods.name, ownerId: pods.ownerId, status: pods.status, authedAt: pods.authedAt, createdAt: pods.createdAt })
          .from(pods)
          .where(inArray(pods.ownerId, ids)),
        db.select({ podId: podEvents.podId }).from(podEvents).where(and(eq(podEvents.type, "app_opened"), inArray(podEvents.ownerId, ids))),
      ]);
      const openedPods = new Set(opened.map((o) => o.podId));
      const live = podRows.filter((p) => p.status !== "destroying").sort((a, b) => +b.createdAt - +a.createdAt);
      return users.map((u) => ({
        userId: u.id,
        name: u.name,
        email: u.email,
        reminderEmails: u.reminderEmails,
        pods: live
          .filter((p) => p.ownerId === u.id)
          .map((p) => ({ id: p.id, name: p.name, authed: p.authedAt != null, appOpened: openedPods.has(p.id) })),
      }));
    },
    claim: async (userId) =>
      (
        await db
          .update(user)
          .set({ stallReminderAt: new Date() })
          .where(and(eq(user.id, userId), isNull(user.stallReminderAt)))
          .returning({ id: user.id })
      ).length > 0,
  };
}
