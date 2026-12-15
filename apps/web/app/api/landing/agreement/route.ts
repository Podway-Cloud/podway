import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { and, createAppDb, eq, gte, landingAgreements, lt, sql } from "@podway/db";
import { REF_COOKIE, sanitizeRef } from "@podway/shared";
import { ACTIVE_LANDING_EXPERIMENT, isLandingVisitorId } from "@/lib/landing-experiment-config";
import { MAX_PROMPT_CHARS, presetFor, writeAgreement } from "@/lib/landing-agreement";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { editionOss } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** AI agreements per visitor per day, and for the whole site per day (cost cap). Presets are free. */
const PER_VISITOR_DAY = 5;
const SITE_DAY = 400;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * POST /api/landing/agreement {text} → {id, source, agreement}. An unchanged pill gets its approved
 * preset; anything else is written by Claude (lib/landing-agreement.ts). Every answer is stored, so
 * "Sign & hire" can carry its id into sign-up and the agreement reaches the new pod.
 */
export async function POST(req: NextRequest) {
  if (editionOss()) return NextResponse.json({ error: "Not available." }, { status: 404 });
  if (!rateLimit(`agreement:${clientIp(req.headers)}`, 20, 60 * 60_000)) {
    return NextResponse.json({ error: "Too many requests. Please try again in an hour." }, { status: 429 });
  }
  let text: unknown;
  try {
    ({ text } = await req.json());
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  if (typeof text !== "string" || !text.trim()) {
    return NextResponse.json({ error: "Tell us what you need help with first." }, { status: 400 });
  }
  const prompt = text.trim().slice(0, MAX_PROMPT_CHARS);
  const cookieName = ACTIVE_LANDING_EXPERIMENT.cookie.visitor;
  const stored = req.cookies.get(cookieName)?.value;
  const visitorId = isLandingVisitorId(stored) ? stored : randomUUID();
  const ref = sanitizeRef(req.cookies.get(REF_COOKIE)?.value) ?? null;
  const db = createAppDb();
  const id = randomUUID();
  // Retention (privacy policy: 90 days). ponytail: pruned here, on use; a scheduled job if traffic grows.
  await db.delete(landingAgreements).where(lt(landingAgreements.createdAt, new Date(Date.now() - 90 * DAY_MS))).catch(() => undefined);

  const preset = presetFor(prompt);
  let body: { id: string; source: "preset" | "ai"; agreement: unknown } | { error: string };
  let status = 200;
  if (preset) {
    await db.insert(landingAgreements).values({ id, visitorId, ref, source: "preset", prompt, agreement: preset.agreement as never });
    body = { id, source: "preset", agreement: preset.agreement };
  } else {
    const since = new Date(Date.now() - DAY_MS);
    const [mine] = await db.select({ n: sql<number>`count(*)::int` }).from(landingAgreements)
      .where(and(eq(landingAgreements.visitorId, visitorId), eq(landingAgreements.source, "ai"), gte(landingAgreements.createdAt, since)));
    const [site] = await db.select({ n: sql<number>`count(*)::int` }).from(landingAgreements)
      .where(and(eq(landingAgreements.source, "ai"), gte(landingAgreements.createdAt, since)));
    if ((mine?.n ?? 0) >= PER_VISITOR_DAY || (site?.n ?? 0) >= SITE_DAY) {
      body = { error: "You have reached today's limit for new job descriptions. Please try again tomorrow." };
      status = 429;
    } else {
      const w = await writeAgreement(prompt);
      await db.insert(landingAgreements).values({
        id, visitorId, ref, source: "ai", prompt, agreement: (w.agreement ?? null) as never,
        model: w.model, fallback: w.fallback, ms: w.ms, costUsd: w.costUsd, error: w.error,
      });
      if (w.agreement) body = { id, source: "ai", agreement: w.agreement };
      else {
        body = { error: "We could not write your job description just now. Please try again." };
        status = 503;
      }
    }
  }
  const res = NextResponse.json(body, { status });
  if (!isLandingVisitorId(stored)) {
    res.cookies.set(cookieName, visitorId, {
      httpOnly: true, sameSite: "lax", secure: req.nextUrl.protocol === "https:", path: "/",
      maxAge: ACTIVE_LANDING_EXPERIMENT.cookie.maxAgeSeconds,
    });
  }
  return res;
}
