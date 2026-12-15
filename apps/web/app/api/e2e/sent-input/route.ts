import { NextResponse } from "next/server";
import { requireUser } from "@/lib/session";
import { getPodService } from "@/lib/pod-service";
import type { FakeProvider } from "@podway/provider";

/**
 * E2E ONLY — the sign-in codes the cockpit sent to a fake pod (FakeProvider.sentAgentInput), so a test can
 * prove a code REACHED the pod. Hard-gated on PODWAY_TEST_LOGIN + the fake provider (404 otherwise);
 * owner-scoped like record-auth-url.
 */
export async function GET(req: Request): Promise<Response> {
  const fake = (globalThis as Record<symbol, FakeProvider | undefined>)[Symbol.for("podway.fakeProvider")];
  if (process.env.PODWAY_TEST_LOGIN !== "1" || !fake) return new NextResponse(null, { status: 404 });
  const slug = new URL(req.url).searchParams.get("slug");
  if (!slug) return NextResponse.json({ error: "slug required" }, { status: 400 });
  const user = await requireUser();
  const pod = await getPodService().getPod(user.id, slug);
  return NextResponse.json({ texts: fake.sentAgentInput.filter((s) => s.id === pod.id).map((s) => s.text) });
}
