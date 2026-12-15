import { NextResponse } from "next/server";
import { accountCtaState } from "@/lib/account-cta";

/** The signed-in state for the marketing CTA on static pages (/host/*). Returns only a state name, never
 * user data; private + no-store so no cache shares one visitor's answer with another. */
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  return NextResponse.json({ state: await accountCtaState() }, { headers: { "Cache-Control": "private, no-store" } });
}
