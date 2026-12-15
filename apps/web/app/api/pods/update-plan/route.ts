import "server-only";
import { NextResponse } from "next/server";
import { IDLE_UPDATE_DWELL_MS } from "@podway/control-plane";
import { getCurrentUser, editionOss } from "@/lib/session";
import { getPodService } from "@/lib/pod-service";
import { bulkBundleTarget } from "@/lib/bundle-update";

export const dynamic = "force-dynamic";

/**
 * The bulk "Update N idle pods" plan — the pods the button offers and its modal lists, from the SAME server
 * rules the action runs (owner, 2026-11-12: a client copy of the rules drifted and over-counted). Polled with
 * the live signals; a Route Handler so the poll never queues behind server actions. Cloud only.
 */
export async function GET(): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (editionOss()) return NextResponse.json({ pods: [] });
  const quick = await bulkBundleTarget().catch(() => null);
  const plan = await getPodService()
    .bulkUpdatePlan(user.id, process.env.PODWAY_INCUS_IMAGE_DIGEST ?? null, IDLE_UPDATE_DWELL_MS, { bundleBehind: quick?.behind })
    .catch(() => ({ pods: [] }));
  return NextResponse.json({ pods: plan.pods.map(({ id, name, kind, idleMs, digest }) => ({ id, name, kind, idleMs, digest })) });
}
