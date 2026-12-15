import { NextResponse } from "next/server";
import { requireUser } from "@/lib/session";
import { getPodService } from "@/lib/pod-service";

/**
 * E2E ONLY — mark a fake pod's agent signed in, exactly as the gateway does when the agent reports
 * an authed credential. Lets the onboarding test see the cockpit move past "Connect". Hard-gated on
 * PODWAY_TEST_LOGIN (404 otherwise, so it cannot exist in production); owner-scoped like
 * record-auth-url.
 */
export async function POST(req: Request): Promise<Response> {
  if (process.env.PODWAY_TEST_LOGIN !== "1") return new NextResponse(null, { status: 404 });
  const { slug } = (await req.json().catch(() => ({}))) as { slug?: string };
  if (!slug) return NextResponse.json({ error: "slug required" }, { status: 400 });
  const user = await requireUser();
  const pod = await getPodService().getPod(user.id, slug);
  await getPodService().recordAuthed(user.id, pod.id);
  return NextResponse.json({ ok: true });
}
