import "server-only";
import { createAppDb, appBundles, podBaseImages, eq, desc, type Database } from "@podway/db";

/**
 * App-bundle manifest (fast-ship-loop D4): one row per recorded bundle, exactly one `current`. A bundle
 * is the pod's often-changing app files (pod-agent, podway CLIs, rules, hooks, agent CLIs), applied to a
 * running pod without a new image. The row's `id` is the content ID the pod reports on /healthz.
 * Recording promotes (like images); the archives live on the build box.
 */

export interface BundleRow {
  id: string;
  version: string | null;
  coreSha256: string;
  parts: { name: string; sha256: string; bytes: number }[];
  cli: { claudeCode: string; codex: string } | null;
  fromSha: string | null;
  toSha: string | null;
  summary: string | null;
  notes: string | null;
  requiresImageMin: string | null;
  sizeBytes: number | null;
  status: string;
  builtAt: Date | null;
  recordedAt: Date;
}

export interface RecordBundleInput {
  id: string;
  coreSha256: string;
  parts?: BundleRow["parts"];
  cli?: BundleRow["cli"];
  toSha?: string | null;
  summary?: string | null;
  notes?: string | null;
  requiresImageMin?: string | null;
  sizeBytes?: number | null;
  builtAt?: Date | null;
  /** false = record as a `candidate`: stored, appliable to a named test pod, but NOT current — no
   * cockpit offer, no night run. Default true (a gated, shipped bundle becomes current). */
  promote?: boolean;
}

const ID_RE = /^[0-9a-f]{16}$/;
const SHA_RE = /^[0-9a-f]{64}$/;

// The pure rules live in control-plane so the gateway's auto-apply and the cockpit agree.
export { compareVersions, bundleBehind } from "@podway/control-plane";
import { compareVersions } from "@podway/control-plane";

export async function currentBundle(db: Database = createAppDb()): Promise<BundleRow | null> {
  const rows = await db.select().from(appBundles).where(eq(appBundles.status, "current"));
  return (rows[0] as BundleRow) ?? null;
}

export async function listBundles(db: Database = createAppDb()): Promise<BundleRow[]> {
  return (await db.select().from(appBundles).orderBy(desc(appBundles.recordedAt))) as BundleRow[];
}

/**
 * One version sequence for every release, bundle or image (owner, 2026-11-02): the next PATCH above the
 * highest x.y.z already used by either. Pure, so the rule is testable without a database.
 */
export function nextReleaseVersion(taken: (string | null)[]): string {
  const top = taken
    .filter((v): v is string => typeof v === "string" && /^\d+\.\d+\.\d+$/.test(v))
    .sort(compareVersions)
    .at(-1);
  if (!top) return "0.0.1";
  const [ma, mi, pa] = top.split(".").map(Number);
  return `${ma}.${mi}.${pa! + 1}`;
}

/** Every version an image or a bundle already has: the next release must not reuse any. */
export async function takenReleaseVersions(db: Database = createAppDb()): Promise<string[]> {
  const [imgs, buns] = await Promise.all([
    db.select({ v: podBaseImages.version }).from(podBaseImages),
    db.select({ v: appBundles.version }).from(appBundles),
  ]);
  return [...imgs, ...buns].map((r) => r.v).filter((v): v is string => !!v);
}

/**
 * Record a built bundle and make it current; the prior current is superseded. Idempotent by id: a
 * re-record updates the row and keeps its version. The version is the next release number, shared with
 * images (0.8.77 image → 0.8.78 bundle → 0.8.79 image): owner-facing only — the id is identity.
 */
export async function recordBundle(input: RecordBundleInput, db: Database = createAppDb()): Promise<BundleRow> {
  if (!ID_RE.test(input.id)) throw new Error("bundle id must be 16 lowercase hex characters");
  if (!SHA_RE.test(input.coreSha256)) throw new Error("coreSha256 must be a 64-char sha256");
  for (const p of input.parts ?? []) {
    if (!/^[a-z0-9-]+-[0-9][0-9a-z.-]*$/.test(p.name) || !SHA_RE.test(p.sha256)) throw new Error(`bad part ${p.name}`);
  }
  const promote = input.promote ?? true;
  const prior = await currentBundle(db);
  const existing = (await db.select().from(appBundles).where(eq(appBundles.id, input.id)))[0] as BundleRow | undefined;
  // A retired bundle stays retired: it was pulled on purpose and must never come back as current.
  if (existing?.status === "retired") throw new Error("bundle is retired and cannot be recorded again");
  const version = existing?.version ?? nextReleaseVersion(await takenReleaseVersions(db));
  if (promote && prior && prior.id !== input.id) {
    await db.update(appBundles).set({ status: "superseded" }).where(eq(appBundles.id, prior.id));
  }
  const row = {
    id: input.id,
    version,
    coreSha256: input.coreSha256,
    parts: input.parts ?? [],
    cli: input.cli ?? null,
    fromSha: existing?.fromSha ?? (prior && prior.id !== input.id ? prior.toSha : null),
    toSha: input.toSha ?? null,
    summary: input.summary ?? existing?.summary ?? null,
    notes: input.notes ?? existing?.notes ?? null,
    requiresImageMin: input.requiresImageMin ?? null,
    sizeBytes: input.sizeBytes ?? null,
    status: promote ? "current" : existing?.status === "current" ? "current" : "candidate",
    builtAt: input.builtAt ?? null,
    recordedAt: new Date(),
  };
  const { id, ...rest } = row;
  if (existing) await db.update(appBundles).set(rest).where(eq(appBundles.id, id));
  else await db.insert(appBundles).values(row);
  return row as BundleRow;
}

/** Pull a bundle for good (a bad build): it is never current again, never offered, never auto-applied.
 * If it was current, NOTHING becomes current — choosing a replacement is a deliberate record. */
export async function retireBundle(id: string, db: Database = createAppDb()): Promise<BundleRow | null> {
  if (!ID_RE.test(id)) throw new Error("bundle id must be 16 lowercase hex characters");
  await db.update(appBundles).set({ status: "retired" }).where(eq(appBundles.id, id));
  return ((await db.select().from(appBundles).where(eq(appBundles.id, id)))[0] as BundleRow) ?? null;
}

/** One recorded bundle by id, or null. */
export async function bundleById(id: string, db: Database = createAppDb()): Promise<BundleRow | null> {
  if (!ID_RE.test(id)) return null;
  return ((await db.select().from(appBundles).where(eq(appBundles.id, id)))[0] as BundleRow) ?? null;
}
