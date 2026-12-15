import { createAppDb, eq, landingAgreements } from "@podway/db";
import type { Agreement } from "./landing-agreement-presets";

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A valid agreement id from a URL, else null (landing-agreement spec). */
export function agreementIdFrom(raw: string | null | undefined): string | null {
  return typeof raw === "string" && ID_RE.test(raw) ? raw : null;
}

/** The stored agreement (prompt + the agreement shown), or null if unknown or never written. */
export async function getLandingAgreement(id: string): Promise<{ prompt: string; agreement: Agreement } | null> {
  const [row] = await createAppDb()
    .select({ prompt: landingAgreements.prompt, agreement: landingAgreements.agreement })
    .from(landingAgreements)
    .where(eq(landingAgreements.id, id))
    .limit(1);
  return row?.agreement ? { prompt: row.prompt, agreement: row.agreement as unknown as Agreement } : null;
}

/** The visitor signed: tie the agreement to the account and the pod it started (conversion tracking). */
export async function markAgreementSigned(id: string, userId: string, podId: string): Promise<void> {
  await createAppDb().update(landingAgreements).set({ userId, podId }).where(eq(landingAgreements.id, id));
}
