import "server-only";
import { DrizzlePodStore } from "@podway/control-plane";
import { createAppDb } from "@podway/db";
import type { AccountCtaState } from "@/components/account-cta";
import { getCurrentUser } from "./session";

/** Which marketing CTA this visitor gets. DB only (no provider reconcile), so a landing render stays cheap.
 * A DB error falls back to "has-pods": the dashboard is a safe place to send any signed-in user. */
export async function accountCtaState(user?: { id: string } | null): Promise<AccountCtaState> {
  const u = user === undefined ? await getCurrentUser() : user;
  if (!u) return "signed-out";
  try {
    const pods = await new DrizzlePodStore(createAppDb()).listByOwner(u.id);
    return pods.some((p) => p.status !== "gone") ? "has-pods" : "no-pods";
  } catch {
    return "has-pods";
  }
}
