import "server-only";

import { notifyOps, turnstileSiteKey } from "@podway/auth";
import { createAppDb, freePodHolds, podEvents, user as userTable, session, billingAccounts, and, eq, gt, inArray, isNull, ne, sql } from "@podway/db";
import { createLogger } from "@podway/shared/log";
import { networkHash, RELAY_EMAIL_DOMAINS } from "./free-pod-network";

const log = createLogger("web");

/**
 * Free-pod risk score (owner, 2026-12-20). A bot farm signs up every ~10 minutes with generated names, relay
 * mail and aged-but-empty GitHub logins from rotating IPs, then makes a free Uptime Kuma / Open WebUI pod. The
 * hard blocks (free-pod-network.ts) catch the obvious ones; this adds up weaker signals, and at THRESHOLD the
 * free pod is HELD (not created) until an admin approves it. Only the free path is scored (same exemptions).
 *
 * Calibrated on prod, 13–20 Dec 2026: all 37 farm accounts from 19–20 Dec score 7–11 (held); 20 of 426 other
 * no-card sign-ups (4.7%) score ≥ 5. Change weights here only.
 */
export const RISK_WEIGHTS = {
  /** Name or email local part is letters then 2–4 digits ("noahbrown3492"). */
  generatedName: 2,
  /** Relay/private mail, proton.me included (a score here, not a block). */
  privateMail: 2,
  /** GitHub login younger than 90 days. */
  youngGithub: 2,
  /** GitHub login with 0 followers. */
  noFollowers: 1,
  /** ≥ 2 sign-ups from this network (hashed) in the last 24 h, this one included. */
  sameNetwork: 2,
  /** ≥ 5 no-card sign-ups across Podway in the last hour. */
  signupBurst: 1,
  /** The farm's favourite apps. */
  favoriteApp: 1,
  /**
   * The sign-in bot check (Turnstile) at sign-up failed, or the browser never sent a token. Never a hold on its
   * own: ad blockers and slow networks do this to real people. 3 = it holds with any one 2-point signal, or with two
   * 1-point ones, but not with a single 1-point one: a sign-up wave or a popular app says nothing about the person.
   * 13-18 Dec prod launches: at 3, 25 of 65 would be held if the check were missing for everyone; at 4, 45 of 65.
   */
  botCheckFailed: 3,
  botCheckMissing: 3,
  /**
   * ≥ 3 other new accounts made (or were held for) a pod of the same app in the last 2 hours. Holds alone (owner,
   * 2026-12-26: 7 accounts, 6 Stirling PDF pods in an hour, each from a new network and browser, so nothing else
   * fired). Back-test 13-26 Dec: 39 of 355 new-account pods, 28 of them on the bot-farm days.
   */
  sameAppWave: 5,
} as const;
export const RISK_THRESHOLD = 5;

export type RiskSignal = keyof typeof RISK_WEIGHTS;

/** Plain words for the ops alert and the admin page. */
const SIGNAL_TEXT: Record<RiskSignal, string> = {
  generatedName: "name looks generated",
  privateMail: "private or relay email",
  youngGithub: "GitHub login under 90 days old",
  noFollowers: "GitHub login has 0 followers",
  sameNetwork: "another sign-up from the same network that day",
  signupBurst: "5 or more sign-ups that hour",
  favoriteApp: "an app the bot farm likes",
  botCheckFailed: "failed the bot check at sign-up",
  botCheckMissing: "bot check did not finish at sign-up",
  sameAppWave: "many new accounts made this app in the last 2 hours",
};

export function explainSignals(signals: Record<string, number>): string {
  return Object.entries(signals).map(([k, v]) => `${SIGNAL_TEXT[k as RiskSignal] ?? k} +${v}`).join(", ");
}

const GENERATED_NAME = /^[a-z]+\d{2,4}$/;
const PRIVATE_MAIL = [...RELAY_EMAIL_DOMAINS, "proton.me", "protonmail.com", "protonmail.ch", "pm.me", "tuta.io", "tutanota.com", "tutanota.de", "tutamail.com", "aliasvault.net"];
const FAVORITE_APPS = new Set(["uptime-kuma", "open-webui"]);
const DAY = 24 * 60 * 60 * 1000;
const WAVE_MS = 2 * 60 * 60 * 1000;
const WAVE_ACCOUNTS = 3;
/** The plain workspaces: what most real people pick first, so many at once says nothing. */
const NOT_AN_APP = new Set(["byo-project", "public-project", "nextjs-starter"]);

export interface RiskInput {
  name: string;
  email: string;
  githubCreatedAt: Date | null;
  githubFollowers: number | null;
  environmentName: string;
  /** Sign-ups from this network in the last 24 h (this one included). */
  networkSignups: number;
  /** No-card sign-ups in the last hour. */
  recentSignups: number;
  /** Other accounts under a day old with a pod (or a hold) of this app in the last 2 h. */
  sameAppAccounts?: number;
  /** user.signupBotCheck; null = not checked, "unknown" = Cloudflare could not say. Neither counts. */
  botCheck?: string | null;
  now?: number;
}

/** The pure score: which signals fire, their weighted sum, and whether that holds the pod. */
export function riskScore(i: RiskInput): { score: number; signals: Partial<Record<RiskSignal, number>>; held: boolean } {
  const now = i.now ?? Date.now();
  const domain = i.email.slice(i.email.lastIndexOf("@") + 1).toLowerCase();
  const fired: Record<RiskSignal, boolean> = {
    generatedName: GENERATED_NAME.test(i.name.trim().toLowerCase()) || GENERATED_NAME.test(i.email.split("@")[0].toLowerCase()),
    privateMail: PRIVATE_MAIL.some((d) => domain === d || domain.endsWith(`.${d}`)),
    youngGithub: !!i.githubCreatedAt && now - i.githubCreatedAt.getTime() < 90 * DAY,
    noFollowers: i.githubFollowers === 0,
    sameNetwork: i.networkSignups >= 2,
    signupBurst: i.recentSignups >= 5,
    favoriteApp: FAVORITE_APPS.has(i.environmentName),
    botCheckFailed: i.botCheck === "failed",
    botCheckMissing: i.botCheck === "missing",
    sameAppWave: (i.sameAppAccounts ?? 0) >= WAVE_ACCOUNTS && !NOT_AN_APP.has(i.environmentName),
  };
  const signals: Partial<Record<RiskSignal, number>> = {};
  for (const k of Object.keys(fired) as RiskSignal[]) if (fired[k]) signals[k] = RISK_WEIGHTS[k];
  const score = Object.values(signals).reduce((a, b) => a + b, 0);
  return { score, signals, held: score >= RISK_THRESHOLD };
}

/** The launch request a held pod keeps, to create it on approval. Never secrets, an API key or a repo token. */
export type HeldConfig = { name?: string; size?: string; agents?: string[]; lifecycle?: string; ref?: string };

/**
 * On the free path, before a launch: "held" (a hold is open, or the score reaches the threshold — the hold is
 * recorded and ops alerted), "denied" (an admin denied this account's free pod) or null (go ahead). An account
 * an admin approved once is not scored again.
 */
export async function freePodHold(
  u: { id: string; email: string },
  environmentName: string,
  config: HeldConfig,
  ip: string,
): Promise<"held" | "denied" | null> {
  const db = createAppDb();
  const holds = await db.select({ status: freePodHolds.status }).from(freePodHolds).where(eq(freePodHolds.userId, u.id));
  if (holds.some((h) => h.status === "approved")) return null;
  if (holds.some((h) => h.status === "denied")) return "denied";
  if (holds.some((h) => h.status === "held")) return "held";

  const [me] = await db
    .select({ name: userTable.name, githubCreatedAt: userTable.githubCreatedAt, githubFollowers: userTable.githubFollowers, botCheck: userTable.signupBotCheck })
    .from(userTable)
    .where(eq(userTable.id, u.id));
  const now = Date.now();
  const hash = networkHash(ip);
  // ponytail: scans the last day's sign-ups in JS (sessions carry the raw IP; we compare peppered hashes). Fine
  // at hundreds a day; a stored per-sign-up hash if that grows.
  const dayUsers = await db.select({ id: userTable.id }).from(userTable).where(gt(userTable.createdAt, new Date(now - DAY)));
  let networkSignups = 1;
  if (hash && dayUsers.length) {
    const sessions = await db
      .select({ userId: session.userId, ip: session.ipAddress })
      .from(session)
      .where(inArray(session.userId, dayUsers.map((d) => d.id)));
    const same = new Set(sessions.filter((s) => s.ip && networkHash(s.ip) === hash).map((s) => s.userId));
    same.add(u.id);
    networkSignups = same.size;
  }
  const hourUsers = await db
    .select({ id: userTable.id, hasCard: billingAccounts.hasCard })
    .from(userTable)
    .leftJoin(billingAccounts, eq(billingAccounts.ownerId, userTable.id))
    .where(gt(userTable.createdAt, new Date(now - 60 * 60 * 1000)));
  // Accounts from an offer link (a creator's video) are not part of a wave.
  const waveSince = new Date(now - WAVE_MS);
  const fresh = and(ne(userTable.id, u.id), gt(userTable.createdAt, new Date(now - DAY)), isNull(userTable.freeOffer));
  const made = await db
    .selectDistinct({ id: podEvents.ownerId })
    .from(podEvents)
    .innerJoin(userTable, eq(userTable.id, podEvents.ownerId))
    .where(and(eq(podEvents.type, "created"), gt(podEvents.at, waveSince), sql`${podEvents.meta}->>'environmentName' = ${environmentName}`, fresh));
  const waiting = await db
    .selectDistinct({ id: freePodHolds.userId })
    .from(freePodHolds)
    .innerJoin(userTable, eq(userTable.id, freePodHolds.userId))
    .where(and(eq(freePodHolds.environmentName, environmentName), gt(freePodHolds.createdAt, waveSince), fresh));
  const risk = riskScore({
    name: me?.name ?? "",
    email: u.email,
    githubCreatedAt: me?.githubCreatedAt ?? null,
    githubFollowers: me?.githubFollowers ?? null,
    environmentName,
    networkSignups,
    recentSignups: hourUsers.filter((h) => !h.hasCard).length,
    sameAppAccounts: new Set([...made, ...waiting].map((r) => r.id)).size,
    // Only counted, not scored, until PODWAY_BOT_CHECK_SCORES=1 (owner, 2026-12-23: 3 days of numbers first; the share
    // of real people whose check goes "missing" is unknown). Switching the check off (no keys) also drops it.
    botCheck: process.env.PODWAY_BOT_CHECK_SCORES === "1" && turnstileSiteKey() ? me?.botCheck : null,
    now,
  });
  log.info("free_pod_risk", { userId: u.id, score: risk.score, signals: risk.signals, held: risk.held });
  if (!risk.held) return null;

  await db.insert(freePodHolds).values({ userId: u.id, environmentName, config, ipHash: hash, score: risk.score, signals: risk.signals });
  const base = process.env.BETTER_AUTH_URL ?? "https://podway.io";
  await notifyOps(
    `🛑 Free pod held (score ${risk.score}/${RISK_THRESHOLD})\n${me?.name ?? "?"} <${u.email}>\napp: ${environmentName}\n${explainSignals(risk.signals)}\nApprove or deny: ${base}/admin/users/${u.id}`,
    {
      token: process.env.TELEGRAM_OPS_BOT_TOKEN ?? process.env.TELEGRAM_BOT_TOKEN,
      chatId: process.env.TELEGRAM_OPS_CHAT_ID ?? process.env.TELEGRAM_CHAT_ID,
    },
  ).catch((err) => log.error("free_pod_hold_alert_failed", { userId: u.id, err }));
  return "held";
}

/** The account's open hold, for the admin user page. */
export async function openFreePodHold(userId: string) {
  const [h] = await createAppDb()
    .select()
    .from(freePodHolds)
    .where(and(eq(freePodHolds.userId, userId), eq(freePodHolds.status, "held")));
  return h ?? null;
}
