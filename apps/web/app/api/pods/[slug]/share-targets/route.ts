import "server-only";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/session";
import { getPodService } from "@/lib/pod-service";
import { type ShareTarget, UNSHAREABLE_STATUSES } from "@/lib/secret-share";

export const dynamic = "force-dynamic";

/**
 * The owner's OTHER pods a secret from `slug` can be shared into (Secrets tab → "Share with pod…"),
 * with the key NAMES each already has set so the modal can say "Already set". Never a value.
 * A GET route (not a server action) for the same reason as ../secrets: it loads with the tab.
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { slug } = await params;
  const svc = getPodService();
  try {
    const pods = await svc.listPods(user.id);
    if (!pods.some((p) => p.id === slug)) return NextResponse.json({ error: "not found" }, { status: 404 });
    const others = pods.filter((p) => p.id !== slug && !UNSHAREABLE_STATUSES.has(p.status));
    const targets: ShareTarget[] = await Promise.all(
      others.map(async (p) => ({
        slug: p.id,
        name: p.name ?? p.id,
        status: p.status,
        keys: (await svc.listSecrets(user.id, p.id).catch(() => [])).filter((s) => s.set).map((s) => s.key),
      })),
    );
    return NextResponse.json({ targets });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
