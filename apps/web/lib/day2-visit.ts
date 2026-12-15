import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { createAppDb, user as userTable } from "@podway/db";

/** A visit counts as "day 2" from 20 h after sign-up (activation funnel, 2026-12). */
export const DAY2_MS = 20 * 3_600_000;
/** Users this web process already recorded (or found recorded): one UPDATE per user per process at most. */
const done = new Set<string>();

/** Is this visit a day-2 visit? Pure. */
export function isDay2Visit(createdAt: string | undefined, now: number): boolean {
  const t = createdAt ? Date.parse(createdAt) : NaN;
  return Number.isFinite(t) && now - t >= DAY2_MS;
}

/** Record the owner's first dashboard/cockpit visit 20 h+ after sign-up (set once). Best-effort: never breaks the page. */
export async function recordDay2Visit(userId: string, createdAt: string | undefined, now = Date.now()): Promise<void> {
  if (done.has(userId) || !isDay2Visit(createdAt, now)) return;
  done.add(userId);
  await createAppDb()
    .update(userTable)
    .set({ day2VisitAt: new Date(now) })
    .where(and(eq(userTable.id, userId), isNull(userTable.day2VisitAt)))
    .catch(() => done.delete(userId));
}
