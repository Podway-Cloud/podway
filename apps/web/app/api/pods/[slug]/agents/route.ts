import "server-only";
import { NextResponse } from "next/server";
import { getPodService } from "@/lib/pod-service";
import { getCurrentUser } from "@/lib/session";

export const dynamic = "force-dynamic";

/** Per-agent truth from the pod's /healthz. Empty when the pod is unreachable, asleep, or its image predates
 * per-agent reporting: the cards degrade to pod-level signals rather than guessing. A route, not a server action:
 * it is polled, and a slow pod held every button on the page behind it (lib/api-fetch.ts). */
export async function GET(_req: Request, { params }: { params: Promise<{ slug: string }> }): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { slug } = await params;
  const agents = await getPodService()
    .agentStates(user.id, slug)
    .catch(() => []);
  // Clean a trailing sentence-period an older pod-agent scraped onto a link (…/session_x. → a 404).
  return NextResponse.json(
    agents.map((a) => ({
      ...a,
      sessionUrl: a.sessionUrl?.replace(/[.,;:!?]+$/, "") ?? a.sessionUrl,
      authUrl: a.authUrl?.replace(/[.,;:!?]+$/, "") ?? a.authUrl,
    })),
  );
}
