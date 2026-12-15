import { randomBytes } from "node:crypto";
import { and, eq, gt, lt, isNull, isNotNull, desc, sql } from "@podway/db";
import { relayPairingCodes, relayConnections, relayTokens, fetchMemory, type Database } from "@podway/db";
import { sanitizeRelayHealth, type RelayHealth } from "@podway/shared/relay-health";

/**
 * The relay's control-plane surface: pairing codes and live connection state.
 *
 * DB-backed because the two ends live in different processes. The web app mints a
 * pairing code (owner is signed in there); the GATEWAY redeems it (that is where the
 * relay's WebSocket lands) and records the connection. They share the database and
 * nothing else — so a code, and the fact that a relay is connected, have to be rows,
 * not memory.
 *
 * Nothing here records what the relay fetched. Traffic is read back from `fetch_memory`
 * (the `relay` rung), which is domain/outcome only — the same privacy boundary the
 * shared memory table already enforces. A relay's own fetch log stays on the owner's
 * machine, surfaced by `relay dashboard`, never shipped here.
 */

/** Long enough to paste into a terminal and run; short enough that a leaked code is
 * mostly dead on arrival. */
export const RELAY_CODE_TTL_MS = 10 * 60_000;

/** A connection whose last heartbeat is older than this is treated as gone — covers a
 * gateway that crashed without deleting the row. The gateway heartbeats well inside it. */
export const RELAY_STALE_MS = 90_000;

/** How long an UNUSED reconnect token stays valid. Each reconnect slides it forward, so a relay that
 * keeps connecting is never un-paired by age; an abandoned (or stolen-then-abandoned) token dies
 * 30 days after its last use. The trade-off: a stolen token that keeps being used lives until
 * the owner revokes it — the cockpit's "Disconnect" (revokeReconnectTokens), which also drops the
 * live link. */
export const RELAY_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** A health report older than this is not shown: the relay sends one a minute, so an old one is
 * from a previous connection (possibly an older relay version that sends none). */
export const RELAY_HEALTH_STALE_MS = 3 * 60_000;

export interface RelayConnectionRow {
  ownerId: string;
  connectedAt: string;
  lastSeenAt: string;
  loginDomains: string[];
  /** Latest health report, or null (none recent: a relay older than 0.2.8). */
  relayHealth: RelayHealth | null;
}

const freshHealth = (h: RelayHealth | null | undefined, now: number): RelayHealth | null =>
  h && now - Date.parse(h.at) < RELAY_HEALTH_STALE_MS ? h : null;

export interface RelayTrafficRow {
  domain: string;
  okCount: number;
  failCount: number;
  lastOutcome: string;
  lastVerified: string;
}

export class RelayService {
  constructor(private readonly db: Database) {}

  /** Mint a one-time pairing code for an owner. The caller (web) has already checked
   * the owner is signed in; this just records the grant. */
  async mintPairingCode(ownerId: string, now = Date.now()): Promise<{ code: string; expiresAt: number }> {
    // url-safe, unguessable, and not so long it wraps in a terminal.
    const code = randomBytes(18).toString("base64url");
    const expiresAt = new Date(now + RELAY_CODE_TTL_MS);
    await this.db.insert(relayPairingCodes).values({ code, ownerId, expiresAt });
    return { code, expiresAt: expiresAt.getTime() };
  }

  /**
   * Redeem a code, returning the owner it belongs to — or null if it is unknown,
   * expired, or already spent.
   *
   * The spend is a single UPDATE ... WHERE not-spent AND not-expired ... RETURNING, so
   * two relays racing the same leaked code cannot both win: the database picks one.
   */
  async redeemPairingCode(code: string, now = Date.now()): Promise<string | null> {
    if (!code) return null;
    const rows = await this.db
      .update(relayPairingCodes)
      .set({ spentAt: new Date(now) })
      .where(
        and(
          eq(relayPairingCodes.code, code),
          isNull(relayPairingCodes.spentAt),
          gt(relayPairingCodes.expiresAt, new Date(now)),
        ),
      )
      .returning({ ownerId: relayPairingCodes.ownerId });
    return rows[0]?.ownerId ?? null;
  }

  /**
   * Issue a durable, reusable reconnect token for an owner, handed to the relay at
   * pairing. Unlike the one-time code, this survives reconnects — so a gateway restart
   * or a network blip does not force re-pairing.
   */
  async issueReconnectToken(ownerId: string, now = Date.now()): Promise<string> {
    const token = randomBytes(24).toString("base64url");
    const at = new Date(now);
    await this.db
      .insert(relayTokens)
      .values({ token, ownerId, createdAt: at, expiresAt: new Date(now + RELAY_TOKEN_TTL_MS), lastUsedAt: at });
    return token;
  }

  /**
   * Validate a reconnect token, returning the owner it belongs to — WITHOUT consuming
   * it (it is reusable). Bumps lastUsedAt so abandoned tokens are distinguishable, and
   * SLIDES expiresAt forward: the TTL bounds how long an UNUSED token stays valid, not
   * how long a relay may run. A fixed expiry silently un-paired always-on relays (a NAS
   * started at boot with no --code) 30 days after pairing, with nothing to re-pair from.
   * Returns null if unknown or expired.
   */
  async validateReconnectToken(token: string, now = Date.now()): Promise<string | null> {
    if (!token) return null;
    const rows = await this.db
      .update(relayTokens)
      .set({ lastUsedAt: new Date(now), expiresAt: new Date(now + RELAY_TOKEN_TTL_MS) })
      .where(and(eq(relayTokens.token, token), gt(relayTokens.expiresAt, new Date(now))))
      .returning({ ownerId: relayTokens.ownerId });
    return rows[0]?.ownerId ?? null;
  }

  /** Drop all reconnect tokens for an owner (`relay reset`, or a security revoke). */
  async revokeReconnectTokens(ownerId: string): Promise<void> {
    await this.db.delete(relayTokens).where(eq(relayTokens.ownerId, ownerId));
  }

  /** Record (or refresh) that an owner has a relay connected. Upsert so a reconnect
   * after a blip does not stack rows. */
  async markConnected(ownerId: string, loginDomains: string[] = [], now = Date.now()): Promise<void> {
    const at = new Date(now);
    await this.db
      .insert(relayConnections)
      .values({ ownerId, connectedAt: at, lastSeenAt: at, loginDomains, disconnectedAt: null })
      .onConflictDoUpdate({
        target: relayConnections.ownerId,
        // Reconnect: refresh connectedAt ("connected since" = latest connect) + clear the disconnect
        // marker, but PRESERVE dropCount so the flap history survives across reconnects.
        set: { connectedAt: at, lastSeenAt: at, loginDomains, disconnectedAt: null },
      });
  }

  /** Store the relay's latest health report (an untrusted frame from the owner's machine). */
  async recordHealth(ownerId: string, raw: unknown, now = Date.now()): Promise<void> {
    const health = sanitizeRelayHealth(raw, now);
    if (!health) return;
    await this.db.update(relayConnections).set({ health }).where(eq(relayConnections.ownerId, ownerId));
  }

  /** Keep-alive: the gateway calls this while the socket is up. */
  async heartbeat(ownerId: string, now = Date.now()): Promise<void> {
    await this.db
      .update(relayConnections)
      .set({ lastSeenAt: new Date(now) })
      .where(eq(relayConnections.ownerId, ownerId));
  }

  /** Disconnect — the socket closed (or the heartbeat found it half-open) and we know it. The row
   * is KEPT (not deleted) with a disconnect marker + an incremented dropCount, so the owner can see
   * that the relay dropped/flapped instead of it vanishing silently. Idempotent-ish: a second call
   * with no reconnect between bumps the count again, which is the honest signal for a flapping link. */
  async markDisconnected(ownerId: string, now = Date.now()): Promise<void> {
    await this.db
      .update(relayConnections)
      .set({ disconnectedAt: new Date(now), dropCount: sql`${relayConnections.dropCount} + 1` })
      .where(and(eq(relayConnections.ownerId, ownerId), isNull(relayConnections.disconnectedAt)));
  }

  /** Reap connection rows that have been DISCONNECTED longer than `olderThanMs` — a relay the owner
   * paired once and never brought back (or an owner since deleted). The row is kept for a while after
   * a drop so the cockpit can show the flap history, but a long-dead row is pure noise; a reconnect
   * just re-inserts a fresh one. Only ever deletes rows with a disconnect marker, so a currently-up
   * (or briefly-flapped) relay is never touched. Returns how many were removed. */
  async reapStaleConnections(olderThanMs: number, now = Date.now()): Promise<number> {
    const cutoff = new Date(now - olderThanMs);
    const deleted = await this.db
      .delete(relayConnections)
      .where(and(isNotNull(relayConnections.disconnectedAt), lt(relayConnections.disconnectedAt, cutoff)))
      .returning({ ownerId: relayConnections.ownerId });
    return deleted.length;
  }

  /** Is this owner's relay connected right now? Connected = a row with NO disconnect marker whose
   * last real pong is fresh (a crashed gateway leaves a stale row → reads disconnected). Also returns
   * the drop history so the cockpit can show "dropped N times" even while currently reconnected. */
  async isConnected(
    ownerId: string,
    now = Date.now(),
  ): Promise<{ connected: boolean; loginDomains: string[]; dropCount: number; lastDroppedAt: string | null; relayHealth: RelayHealth | null }> {
    const rows = await this.db
      .select()
      .from(relayConnections)
      .where(eq(relayConnections.ownerId, ownerId));
    const row = rows[0];
    const dropCount = row?.dropCount ?? 0;
    const lastDroppedAt = row?.disconnectedAt ? row.disconnectedAt.toISOString() : null;
    const connected =
      !!row && row.disconnectedAt == null && now - row.lastSeenAt.getTime() < RELAY_STALE_MS;
    return {
      connected,
      loginDomains: connected ? (row!.loginDomains ?? []) : [],
      dropCount,
      lastDroppedAt,
      relayHealth: connected ? freshHealth(row!.health, now) : null,
    };
  }

  /** Admin fleet view: every currently-connected relay. Stale rows omitted. */
  async listConnections(now = Date.now()): Promise<RelayConnectionRow[]> {
    const rows = await this.db.select().from(relayConnections).orderBy(desc(relayConnections.connectedAt));
    return rows
      .filter((r) => r.disconnectedAt == null && now - r.lastSeenAt.getTime() < RELAY_STALE_MS)
      .map((r) => ({
        ownerId: r.ownerId,
        connectedAt: r.connectedAt.toISOString(),
        lastSeenAt: r.lastSeenAt.toISOString(),
        loginDomains: r.loginDomains ?? [],
        relayHealth: freshHealth(r.health, now),
      }));
  }

  /**
   * What the relay rung has fetched, fleet-wide — for the admin monitor. Read from
   * shared fetch memory (rung = relay), so it is domain/outcome/count only, never a
   * URL or an owner. Worst-behaved first: those are the ones worth looking at.
   */
  async traffic(limit = 200): Promise<RelayTrafficRow[]> {
    const rows = await this.db
      .select()
      .from(fetchMemory)
      .where(eq(fetchMemory.rung, "relay"))
      .orderBy(desc(fetchMemory.failCount), desc(fetchMemory.lastVerified))
      .limit(limit);
    return rows.map((r) => ({
      domain: r.domain,
      okCount: r.okCount,
      failCount: r.failCount,
      lastOutcome: r.lastOutcome,
      lastVerified: r.lastVerified.toISOString(),
    }));
  }
}
