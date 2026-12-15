"use server";

import { desc, eq } from "drizzle-orm";
import { createAppDb, passkey } from "@podway/db";
import { requireUser } from "./session";

export interface MyPasskey {
  id: string;
  name: string | null;
  createdAt: string | null;
  lastUsedAt: string | null;
}

/** The signed-in user's passkeys for Settings (passkey-signin). Read here, not through the plugin's list
 * route, because only our table has `lastUsedAt`. Never returns key material. */
export async function listMyPasskeys(): Promise<MyPasskey[]> {
  const u = await requireUser();
  const rows = await createAppDb()
    .select({ id: passkey.id, name: passkey.name, createdAt: passkey.createdAt, lastUsedAt: passkey.lastUsedAt })
    .from(passkey)
    .where(eq(passkey.userId, u.id))
    .orderBy(desc(passkey.createdAt));
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    createdAt: r.createdAt ? r.createdAt.toISOString() : null,
    lastUsedAt: r.lastUsedAt ? r.lastUsedAt.toISOString() : null,
  }));
}
