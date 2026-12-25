import { and, eq, or, lt, isNull, sql, asc, inArray } from "@podway/db";
import { pods, podEvents, type Database } from "@podway/db";
import type { PodStore } from "./store.js";
import type { PodEvent, PodEventType, PodRecord, PodStatus } from "./types.js";

type Row = typeof pods.$inferSelect;

/** `sleeping` was renamed to `suspended` (2026-08-02). Rows are migrated, but any
 * pre-migration / mid-rollout read is normalized here so nothing downstream ever
 * sees the legacy token. */
const normStatus = (s: string): PodStatus => (s === "sleeping" ? "suspended" : (s as PodStatus));

function toRecord(row: Row): PodRecord {
  return {
    id: row.id,
    ownerId: row.ownerId,
    environmentName: row.environmentName,
    name: row.name,
    status: normStatus(row.status),
    region: row.region,
    keepAwake: row.keepAwake,
    lifecycle: row.lifecycle as PodRecord["lifecycle"],
    autoUpdate: (row.autoUpdate ?? "inherit") as PodRecord["autoUpdate"],
    previewPublic: row.previewPublic,
    previewAppAuth: row.previewAppAuth,
    githubRepo: row.githubRepo ?? null,
    agents: (row.agents as PodRecord["agents"]) ?? null,
    agentAuth: (row.agentAuth as PodRecord["agentAuth"]) ?? null,
    ...(row.chatLead ? { chatLead: row.chatLead } : {}),
    authedAt: row.authedAt ? row.authedAt.toISOString() : null,
    sessionUrl: row.sessionUrl,
    authUrl: row.authUrl ?? null,
    codexDevices: (row.codexDevices as PodRecord["codexDevices"]) ?? null,
    machineId: row.machineId,
    imageDigest: row.imageDigest,
    configHash: row.configHash ?? null,
    relentlessHold: row.relentlessHold,
    relentlessWake: row.relentlessWake,
    relentlessAutopick: row.relentlessAutopick,
    relentlessSettings: (row.relentlessSettings as PodRecord["relentlessSettings"]) ?? null,
    appWatch: row.appWatch,
    appAutoUpdate: row.appAutoUpdate,
    appUpdateCheckedAt: row.appUpdateCheckedAt ? row.appUpdateCheckedAt.toISOString() : null,
    badge: row.badge ?? null,
    bundleId: row.bundleId ?? null,
    nonpaymentSuspendedAt: row.nonpaymentSuspendedAt ? row.nonpaymentSuspendedAt.toISOString() : null,
    machineDroppedAt: row.machineDroppedAt ? row.machineDroppedAt.toISOString() : null,
    claudeLoginExpiresAt: row.claudeLoginExpiresAt ? row.claudeLoginExpiresAt.toISOString() : null,
    updatingSince: row.updatingSince ? row.updatingSince.toISOString() : null,
    updateQueuedSince: row.updateQueuedSince ? row.updateQueuedSince.toISOString() : null,
    updateWhenIdleSince: row.updateWhenIdleSince ? row.updateWhenIdleSince.toISOString() : null,
    maintenanceKind: row.maintenanceKind ?? null,
    ...(row.operation ? { operation: row.operation as unknown as PodRecord["operation"] } : {}),
    updateStage: row.updateStage ?? null,
    t3Control: row.t3Control ?? false,
    t3Since: row.t3Since ? row.t3Since.toISOString() : null,
    t3Stage: row.t3Stage ?? null,
    t3Connected: row.t3Connected ?? false,
    provider: row.provider,
    size: row.size as PodRecord["size"],
    diskGb: row.diskGb,
    cpus: row.cpus,
    memoryMb: row.memoryMb,
    provisionAttempts: row.provisionAttempts,
    provisionLeaseUntil: row.provisionLeaseUntil ? row.provisionLeaseUntil.toISOString() : null,
    provisionError: row.provisionError,
    walkthroughSeenAt: row.walkthroughSeenAt ? row.walkthroughSeenAt.toISOString() : null,
    position: row.position,
    ref: row.ref ?? null,
    createdAt: row.createdAt.toISOString(),
    lastActiveAt: row.lastActiveAt.toISOString(),
  };
}

/** Postgres/Drizzle implementation of PodStore. Maps ISO strings ↔ timestamp columns. */
export class DrizzlePodStore implements PodStore {
  constructor(private readonly db: Database) {}

  async create(record: PodRecord): Promise<PodRecord> {
    await this.db.insert(pods).values({
      id: record.id,
      ownerId: record.ownerId,
      environmentName: record.environmentName,
      name: record.name,
      status: record.status,
      region: record.region,
      keepAwake: record.keepAwake,
      lifecycle: record.lifecycle,
      autoUpdate: record.autoUpdate,
      previewPublic: record.previewPublic,
      previewAppAuth: record.previewAppAuth,
      githubRepo: record.githubRepo,
      agents: record.agents,
      agentAuth: record.agentAuth,
      authedAt: record.authedAt ? new Date(record.authedAt) : null,
      sessionUrl: record.sessionUrl,
      authUrl: record.authUrl,
      codexDevices: record.codexDevices,
      machineId: record.machineId,
      imageDigest: record.imageDigest,
      configHash: record.configHash ?? null,
      relentlessHold: record.relentlessHold ?? false,
      relentlessWake: record.relentlessWake ?? false,
      relentlessAutopick: record.relentlessAutopick ?? false,
      relentlessSettings: record.relentlessSettings ?? null,
      appWatch: record.appWatch ?? true,
      appAutoUpdate: record.appAutoUpdate ?? true,
      appUpdateCheckedAt: record.appUpdateCheckedAt ? new Date(record.appUpdateCheckedAt) : null,
      badge: record.badge ?? null,
      bundleId: record.bundleId ?? null,
      nonpaymentSuspendedAt: record.nonpaymentSuspendedAt ? new Date(record.nonpaymentSuspendedAt) : null,
      machineDroppedAt: record.machineDroppedAt ? new Date(record.machineDroppedAt) : null,
      claudeLoginExpiresAt: record.claudeLoginExpiresAt ? new Date(record.claudeLoginExpiresAt) : null,
      updatingSince: record.updatingSince ? new Date(record.updatingSince) : null,
      updateQueuedSince: record.updateQueuedSince ? new Date(record.updateQueuedSince) : null,
      updateWhenIdleSince: record.updateWhenIdleSince ? new Date(record.updateWhenIdleSince) : null,
      maintenanceKind: record.maintenanceKind ?? null,
      operation: (record.operation ?? null) as never,
      updateStage: record.updateStage,
      t3Control: record.t3Control ?? false,
      t3Since: record.t3Since ? new Date(record.t3Since) : null,
      t3Stage: record.t3Stage ?? null,
      t3Connected: record.t3Connected ?? false,
      provider: record.provider,
      size: record.size,
      diskGb: record.diskGb,
      cpus: record.cpus ?? null,
      memoryMb: record.memoryMb ?? null,
      provisionAttempts: record.provisionAttempts,
      provisionLeaseUntil: record.provisionLeaseUntil ? new Date(record.provisionLeaseUntil) : null,
      provisionError: record.provisionError,
      walkthroughSeenAt: record.walkthroughSeenAt ? new Date(record.walkthroughSeenAt) : null,
      position: record.position ?? null,
      ref: record.ref ?? null,
      createdAt: new Date(record.createdAt),
      lastActiveAt: new Date(record.lastActiveAt),
    });
    return record;
  }

  async get(id: string): Promise<PodRecord | null> {
    const rows = await this.db.select().from(pods).where(eq(pods.id, id));
    return rows[0] ? toRecord(rows[0]) : null;
  }

  async listByOwner(ownerId: string): Promise<PodRecord[]> {
    const rows = await this.db.select().from(pods).where(eq(pods.ownerId, ownerId));
    return rows.map(toRecord);
  }

  async listByStatus(statuses: PodStatus[]): Promise<PodRecord[]> {
    if (statuses.length === 0) return [];
    const rows = await this.db
      .select()
      .from(pods)
      .where(inArray(pods.status, statuses));
    return rows.map(toRecord);
  }

  async list(): Promise<PodRecord[]> {
    return (await this.db.select().from(pods)).map(toRecord);
  }

  async update(id: string, patch: Partial<PodRecord>): Promise<PodRecord> {
    const set = this.toSet(patch);
    // Defense-in-depth: an empty SET (a patch where every field was unmapped, like the agentAuth bug
    // below, or the 2026-08-13 resize one) must be a NO-OP, not a Drizzle "No values to set" crash. A
    // caller that changes nothing just gets the current record back.
    if (Object.keys(set).length === 0) {
      const cur = await this.get(id);
      if (!cur) throw new Error(`pod record ${id} not found`);
      return cur;
    }
    await this.db.update(pods).set(set).where(eq(pods.id, id));
    const updated = await this.get(id);
    if (!updated) throw new Error(`pod record ${id} not found`);
    return updated;
  }

  async updateSuspended(id: string, patch: Partial<PodRecord>): Promise<PodRecord | null> {
    const rows = await this.db
      .update(pods)
      .set(this.toSet(patch))
      .where(and(eq(pods.id, id), eq(pods.status, "suspended"), isNull(pods.updatingSince)))
      .returning();
    return rows[0] ? toRecord(rows[0]) : null;
  }

  private toSet(patch: Partial<PodRecord>): Partial<Row> {
    const set: Partial<Row> = {};
    if (patch.ownerId !== undefined) set.ownerId = patch.ownerId;
    if (patch.environmentName !== undefined) set.environmentName = patch.environmentName;
    if (patch.name !== undefined) set.name = patch.name;
    if (patch.status !== undefined) set.status = patch.status;
    if (patch.region !== undefined) set.region = patch.region;
    if (patch.keepAwake !== undefined) set.keepAwake = patch.keepAwake;
    if (patch.lifecycle !== undefined) set.lifecycle = patch.lifecycle;
    if (patch.autoUpdate !== undefined) set.autoUpdate = patch.autoUpdate;
    if (patch.previewPublic !== undefined) set.previewPublic = patch.previewPublic;
    if (patch.authedAt !== undefined) set.authedAt = patch.authedAt ? new Date(patch.authedAt) : null;
    if (patch.sessionUrl !== undefined) set.sessionUrl = patch.sessionUrl;
    if (patch.authUrl !== undefined) set.authUrl = patch.authUrl;
    if (patch.codexDevices !== undefined) set.codexDevices = patch.codexDevices;
    if (patch.machineId !== undefined) set.machineId = patch.machineId;
    if (patch.imageDigest !== undefined) set.imageDigest = patch.imageDigest;
    if (patch.configHash !== undefined) set.configHash = patch.configHash;
    if (patch.relentlessHold !== undefined) set.relentlessHold = patch.relentlessHold;
    if (patch.relentlessWake !== undefined) set.relentlessWake = patch.relentlessWake;
    if (patch.relentlessAutopick !== undefined) set.relentlessAutopick = patch.relentlessAutopick;
    if (patch.relentlessSettings !== undefined) set.relentlessSettings = patch.relentlessSettings;
    if (patch.appWatch !== undefined) set.appWatch = patch.appWatch;
    if (patch.appAutoUpdate !== undefined) set.appAutoUpdate = patch.appAutoUpdate;
    if (patch.appUpdateCheckedAt !== undefined)
      set.appUpdateCheckedAt = patch.appUpdateCheckedAt ? new Date(patch.appUpdateCheckedAt) : null;
    if (patch.badge !== undefined) set.badge = patch.badge;
    if (patch.bundleId !== undefined) set.bundleId = patch.bundleId;
    if (patch.nonpaymentSuspendedAt !== undefined)
      set.nonpaymentSuspendedAt = patch.nonpaymentSuspendedAt
        ? new Date(patch.nonpaymentSuspendedAt)
        : null;
    if (patch.machineDroppedAt !== undefined)
      set.machineDroppedAt = patch.machineDroppedAt ? new Date(patch.machineDroppedAt) : null;
    if (patch.claudeLoginExpiresAt !== undefined)
      set.claudeLoginExpiresAt = patch.claudeLoginExpiresAt ? new Date(patch.claudeLoginExpiresAt) : null;
    if (patch.updatingSince !== undefined)
      set.updatingSince = patch.updatingSince ? new Date(patch.updatingSince) : null;
    if (patch.updateQueuedSince !== undefined)
      set.updateQueuedSince = patch.updateQueuedSince ? new Date(patch.updateQueuedSince) : null;
    if (patch.updateWhenIdleSince !== undefined)
      set.updateWhenIdleSince = patch.updateWhenIdleSince ? new Date(patch.updateWhenIdleSince) : null;
    if (patch.maintenanceKind !== undefined) set.maintenanceKind = patch.maintenanceKind;
    if (patch.operation !== undefined) set.operation = patch.operation as never;
    if (patch.updateStage !== undefined) set.updateStage = patch.updateStage;
    if (patch.t3Control !== undefined) set.t3Control = patch.t3Control;
    if (patch.t3Since !== undefined) set.t3Since = patch.t3Since ? new Date(patch.t3Since) : null;
    if (patch.t3Stage !== undefined) set.t3Stage = patch.t3Stage;
    if (patch.t3Connected !== undefined) set.t3Connected = patch.t3Connected;
    if (patch.provider !== undefined) set.provider = patch.provider;
    if (patch.agents !== undefined) set.agents = patch.agents; // "Add agent" appends post-launch
    // agentAuth was a column + read + inserted, but NOT mapped here — so update({agentAuth}) built an
    // empty SET → "No values to set" (the setup-token/renew flow's first real run, velsa 2026-08-24).
    if (patch.agentAuth !== undefined) set.agentAuth = patch.agentAuth;
    if (patch.size !== undefined) set.size = patch.size;
    if (patch.diskGb !== undefined) set.diskGb = patch.diskGb;
    // Self-host explicit sizing — without these, a resize's `update({cpus, memoryMb})` built an
    // empty SET and Drizzle threw "No values to set" (the terminal resize bug, velsa 2026-08-13).
    if (patch.cpus !== undefined) set.cpus = patch.cpus;
    if (patch.memoryMb !== undefined) set.memoryMb = patch.memoryMb;
    if (patch.provisionAttempts !== undefined) set.provisionAttempts = patch.provisionAttempts;
    if (patch.provisionLeaseUntil !== undefined)
      set.provisionLeaseUntil = patch.provisionLeaseUntil ? new Date(patch.provisionLeaseUntil) : null;
    if (patch.provisionError !== undefined) set.provisionError = patch.provisionError;
    if (patch.walkthroughSeenAt !== undefined)
      set.walkthroughSeenAt = patch.walkthroughSeenAt ? new Date(patch.walkthroughSeenAt) : null;
    if (patch.position !== undefined) set.position = patch.position;
    if (patch.ref !== undefined) set.ref = patch.ref;
    if (patch.createdAt !== undefined) set.createdAt = new Date(patch.createdAt);
    if (patch.lastActiveAt !== undefined) set.lastActiveAt = new Date(patch.lastActiveAt);
    return set;
  }

  async delete(id: string): Promise<void> {
    await this.db.delete(pods).where(eq(pods.id, id));
  }

  async claimProvisioning(now: string, leaseUntil: string, limit: number): Promise<PodRecord[]> {
    const nowD = new Date(now);
    const free = or(isNull(pods.provisionLeaseUntil), lt(pods.provisionLeaseUntil, nowD));
    // Candidate ids (non-locking read; two gateways may see the same list).
    const candidates = await this.db
      .select({ id: pods.id })
      .from(pods)
      .where(and(eq(pods.status, "provisioning"), free))
      .orderBy(pods.createdAt)
      .limit(limit);
    // Claim each with a conditional UPDATE: the lease guard is a compare-and-swap,
    // so exactly one instance's update matches (the other gets 0 rows and skips).
    const claimed: PodRecord[] = [];
    for (const { id } of candidates) {
      const rows = await this.db
        .update(pods)
        .set({
          provisionLeaseUntil: new Date(leaseUntil),
          provisionAttempts: sql`${pods.provisionAttempts} + 1`,
        })
        .where(and(eq(pods.id, id), eq(pods.status, "provisioning"), free))
        .returning();
      if (rows[0]) claimed.push(toRecord(rows[0]));
    }
    return claimed;
  }

  async appendEvent(event: PodEvent): Promise<void> {
    await this.db.insert(podEvents).values({
      id: event.id,
      podId: event.podId,
      ownerId: event.ownerId,
      type: event.type,
      at: new Date(event.at),
      meta: event.meta,
    });
  }

  async listEvents(podId?: string): Promise<PodEvent[]> {
    const rows = await (podId
      ? this.db.select().from(podEvents).where(eq(podEvents.podId, podId)).orderBy(asc(podEvents.at))
      : this.db.select().from(podEvents).orderBy(asc(podEvents.at)));
    return rows.map((r) => ({
      id: r.id,
      podId: r.podId,
      ownerId: r.ownerId,
      type: r.type as PodEventType,
      at: r.at.toISOString(),
      meta: (r.meta as Record<string, unknown> | null) ?? null,
      dismissedAt: r.dismissedAt ? r.dismissedAt.toISOString() : null,
    }));
  }

  async dismissEvent(eventId: string): Promise<void> {
    await this.db
      .update(podEvents)
      .set({ dismissedAt: new Date() })
      .where(eq(podEvents.id, eventId));
  }
}
