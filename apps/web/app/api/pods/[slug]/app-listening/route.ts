import "server-only";
import { NextResponse } from "next/server";
import { getPodService } from "@/lib/pod-service";
import { getCurrentUser } from "@/lib/session";

export const dynamic = "force-dynamic";

/** Is the pod's app actually serving on its preview port? The pod reports whether anything LISTENS there, the honest
 * way to tell a real page from a dead preview (a cross-origin iframe can never be inspected). null = unknown (pod
 * unreachable, or an image too old to report it). A route, not a server action: see ../agents. */
export async function GET(_req: Request, { params }: { params: Promise<{ slug: string }> }): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { slug } = await params;
  const m = await getPodService()
    .podMetrics(user.id, slug)
    .catch(() => null);
  return NextResponse.json(m?.app ? m.app.listening : null);
}
