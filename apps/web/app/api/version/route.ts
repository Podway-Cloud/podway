import { NextResponse } from "next/server";

/**
 * The deploymentId this server was built with (Next inlines it at build time). Public: it is the git
 * commit, already in every page's JS bundle. DeploymentWatch compares it with the page's own
 * id so a tab left open across a deploy reloads before its polls hit server actions that no longer exist.
 */
export const dynamic = "force-dynamic";

export function GET(): Response {
  return NextResponse.json({ id: process.env.NEXT_DEPLOYMENT_ID || null }, { headers: { "Cache-Control": "no-store" } });
}
