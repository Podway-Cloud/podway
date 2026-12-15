import { NextResponse } from "next/server";
import { requireUser } from "@/lib/session";
import { getPodService } from "@/lib/pod-service";

/**
 * E2E ONLY — make a fresh pod Codex-primary. Set-up no longer offers Codex (owner, 2026-11-10), but
 * existing Codex-primary pods must keep their Connect steps, so tests still need one. Hard-gated on
 * PODWAY_TEST_LOGIN (404 otherwise, so it cannot exist in production); owner-scoped like record-authed.
 */
export async function POST(req: Request): Promise<Response> {
  if (process.env.PODWAY_TEST_LOGIN !== "1") return new NextResponse(null, { status: 404 });
  const { slug, agent } = (await req.json().catch(() => ({}))) as { slug?: string; agent?: string };
  if (!slug || !agent) return NextResponse.json({ error: "slug and agent required" }, { status: 400 });
  const user = await requireUser();
  await getPodService().switchAgent(user.id, slug, agent);
  return NextResponse.json({ ok: true });
}
