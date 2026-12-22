import "server-only";
import { NextResponse } from "next/server";
import { getPodService } from "@/lib/pod-service";
import { getCurrentUser } from "@/lib/session";
import { createLogger } from "@podway/shared/log";

export const dynamic = "force-dynamic";
const log = createLogger("web");

/** The owner opened Connect: start this agent's login on the pod (it runs none until asked) and answer with the
 * link or code. A route, not a server action: it takes seconds, and the App Router runs actions one at a time, so
 * the sign-in polls and Cancel would wait behind it (lib/api-fetch.ts). */
export async function POST(req: Request, { params }: { params: Promise<{ slug: string }> }): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  // JSON only: a plain HTML form on another site must not start this with the owner's cookie (as in ../name).
  if (req.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json")
    return NextResponse.json({ error: "JSON body required" }, { status: 415 });
  const body = (await req.json().catch(() => null)) as { agent?: unknown; codexLogin?: unknown } | null;
  if (body?.agent !== "claude-code" && body?.agent !== "codex") return NextResponse.json({ error: "unknown agent" }, { status: 400 });
  const { slug } = await params;
  try {
    const authUrl = await getPodService().connectAgent(user.id, slug, body.agent, body.codexLogin === "device" ? "device" : "browser");
    return NextResponse.json({ authUrl });
  } catch (e) {
    log.error("connect_agent_failed", { userId: user.id, podId: slug, agent: body.agent, err: e });
    return NextResponse.json({ error: e instanceof Error ? e.message : "couldn't start the sign-in" }, { status: 400 });
  }
}
