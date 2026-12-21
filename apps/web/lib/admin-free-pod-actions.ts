"use server";

import { revalidatePath } from "next/cache";
import { createAppDb, freePodHolds, user as userTable, and, eq } from "@podway/db";
import { requireAdmin } from "./access";
import { getPodService } from "./pod-service";
import { accountRamCapGb } from "./account-limits";
import { recordFreePodNetwork } from "./free-pod-network";
import { syncOwnerBilling } from "./billing-sync";

/**
 * Admin: decide a held free pod (lib/free-pod-risk.ts). Approve creates the pod the user asked for (name, size,
 * agents; no secrets, API key or repo were kept) and records its network like any free pod; deny keeps it
 * refused. The hold is claimed first (held → approved/denied in one UPDATE), so a double click creates one pod.
 * Gated on requireAdmin: a Server Action is a directly-invocable POST.
 */
export async function decideFreePodHold(holdId: number, approve: boolean): Promise<{ ok: boolean; error?: string }> {
  await requireAdmin();
  const db = createAppDb();
  const [hold] = await db
    .update(freePodHolds)
    .set({ status: approve ? "approved" : "denied", decidedAt: new Date() })
    .where(and(eq(freePodHolds.id, holdId), eq(freePodHolds.status, "held")))
    .returning();
  if (!hold) return { ok: false, error: "Already decided." };
  revalidatePath(`/admin/users/${hold.userId}`);
  if (!approve) return { ok: true };
  try {
    const [u] = await db.select({ email: userTable.email }).from(userTable).where(eq(userTable.id, hold.userId));
    const c = hold.config;
    const rec = await getPodService().launchPod(hold.userId, hold.environmentName, {
      name: c.name,
      size: c.size as never,
      agents: c.agents as never,
      lifecycle: c.lifecycle as never,
      ref: c.ref,
      ramCap: await accountRamCapGb(hold.userId, u?.email ?? ""),
    });
    await db.update(freePodHolds).set({ podId: rec.id }).where(eq(freePodHolds.id, hold.id));
    if (hold.ipHash) await recordFreePodNetwork([hold.ipHash], hold.userId).catch(() => undefined);
    await syncOwnerBilling(hold.userId).catch(() => undefined);
    return { ok: true };
  } catch (e) {
    // The pod did not start: reopen the hold so it can be approved again.
    await db.update(freePodHolds).set({ status: "held", decidedAt: null }).where(eq(freePodHolds.id, hold.id));
    return { ok: false, error: e instanceof Error ? e.message : "Launch failed." };
  }
}
