/**
 * Automatic app updates (owner, 2026-11-15): once a week, in the pod's night hour, Podway itself — not the
 * agent — runs the app engine's `check-upgrade` in each app pod. Only on `ADVICE: SAFE` does it run the
 * `safe-upgrade` the engine names (snapshot → pull → health check → automatic rollback). RISKY / WAIT /
 * REVIEW / UNKNOWN / UP TO DATE are logged and left to the owner and the agent. One email per action.
 *
 * Pure of I/O: every side effect is a dependency, so the rules are tested without a pod or a database.
 */
import type { WatchEmail } from "./app-watch.js";
import { localDateHour } from "./night-update.js";
import { opsPodLabel, opsText } from "./ops-alert.js";

export interface AutoUpdatePod {
  id: string;
  name: string | null;
  ownerId: string;
  /** The app's title, e.g. "Uptime Kuma". */
  app: string;
  /** The owner's IANA timezone (night_update_tz; UTC when not learned yet). */
  tz: string;
  /** ISO time of the last weekly check, or null. */
  checkedAt: string | null;
  /** An update, resize or queued update is in flight: never touch the app then. */
  busy: boolean;
  /** Claude (or Codex) is signed in: only then do the emails mention the AI admin, and only then is it messaged. */
  agentSignedIn: boolean;
}

export interface AppAutoUpdateDeps {
  /** Running app pods with automatic app updates on. */
  listPods: () => Promise<AutoUpdatePod[]>;
  /** true while the app is down (app watch counts failures, or a fresh check fails). */
  appDown: (podId: string) => Promise<boolean>;
  markChecked: (podId: string, atIso: string) => Promise<void>;
  /** `app-admin.sh check-upgrade` output (stdout). */
  checkUpgrade: (podId: string) => Promise<string>;
  /** `app-admin.sh safe-upgrade <image:tag> "weekly automatic update"` → its exit code. */
  safeUpgrade: (podId: string, image: string) => Promise<number>;
  recordEvent: (pod: AutoUpdatePod, meta: Record<string, unknown>) => Promise<void>;
  /** Versions whose automatic update already failed on this pod (rolled back): never tried again there. */
  failedVersions: (podId: string) => Promise<string[]>;
  sendPodMessage: (podId: string, ownerId: string, body: string) => Promise<void>;
  notifyOps: (text: string) => Promise<void>;
  owner: (ownerId: string) => Promise<{ name: string | null; email: string | null } | null>;
  sendEmail: (to: string, subject: string, content: WatchEmail) => Promise<void>;
  appUrl: string;
  now?: () => Date;
}

/** 01:00–02:00 local: clear of the 03:00–05:00 pod-image night update, so the two never overlap. */
export const AUTO_UPDATE_HOUR = 1;
/** "Once a week" with slack: a check at 01:50 is due again at 01:05 seven nights later. */
export const CHECK_EVERY_MS = 6 * 24 * 3600_000;

export interface UpgradeAdvice {
  advice: string; // SAFE | RISKY | WAIT | REVIEW | UNKNOWN | UP TO DATE | NONE
  /** The running tag, e.g. "2.0.1". */
  from: string | null;
  /** SAFE only: the full image to upgrade to, e.g. "louislam/uptime-kuma:2.0.2". */
  image: string | null;
}

/** Read `check-upgrade` output: the ADVICE word, the running tag, and (SAFE) the image its run: line names. */
export function parseUpgradeAdvice(out: string): UpgradeAdvice {
  const advice = /^ADVICE: (UP TO DATE|[A-Z]+)/m.exec(out)?.[1] ?? "NONE";
  const running = /· running (\S+)/.exec(out)?.[1] ?? null;
  const from = running ? running.replace(/^.*:/, "") : null;
  const img = /^\s*run: .*\bsafe-upgrade (\S+)/m.exec(out)?.[1] ?? null;
  // The image goes back into a shell command: accept only a plain image reference.
  const image = advice === "SAFE" && img && /^[A-Za-z0-9][A-Za-z0-9._\/-]*:[A-Za-z0-9._-]+$/.test(img) ? img : null;
  return { advice, from, image };
}

export class AppAutoUpdateService {
  /** Pods whose upgrade is running now — app watch skips them (a restart mid-upgrade would fight it). */
  readonly upgrading = new Set<string>();
  constructor(private deps: AppAutoUpdateDeps) {}

  /** One pass (call every ~15 min). Returns what it did per pod that it checked. */
  async sweep(): Promise<{ id: string; result: string }[]> {
    const now = (this.deps.now ?? (() => new Date()))();
    const done: { id: string; result: string }[] = [];
    for (const pod of await this.deps.listPods()) {
      if (pod.busy) continue;
      if (localDateHour(now, pod.tz)?.hour !== AUTO_UPDATE_HOUR) continue;
      if (pod.checkedAt && now.getTime() - Date.parse(pod.checkedAt) < CHECK_EVERY_MS) continue;
      if (await this.deps.appDown(pod.id).catch(() => true)) continue; // try again next pass
      const result = await this.one(pod, now).catch((e) => (console.error("app_auto_update_failed", pod.id, e), "error"));
      done.push({ id: pod.id, result });
    }
    return done;
  }

  private async one(pod: AutoUpdatePod, now: Date): Promise<string> {
    // Mark first: a crash or a gateway restart mid-upgrade must not repeat it tonight.
    await this.deps.markChecked(pod.id, now.toISOString());
    const a = parseUpgradeAdvice(await this.deps.checkUpgrade(pod.id));
    if (a.advice !== "SAFE" || !a.image) {
      console.log("app_auto_update_skip", pod.id, a.advice);
      return a.advice.toLowerCase();
    }
    const to = a.image.replace(/^.*:/, "");
    const from = a.from ?? "the old version";
    // A version that already failed here would fail (and email) again every week until a newer one ships.
    if ((await this.deps.failedVersions(pod.id).catch(() => [] as string[])).includes(to)) {
      console.log("app_auto_update_skip_known_bad", pod.id, to);
      return "known_bad";
    }
    this.upgrading.add(pod.id);
    let code: number;
    try {
      code = await this.deps.safeUpgrade(pod.id, a.image);
    } finally {
      this.upgrading.delete(pod.id);
    }
    const label = pod.name ?? pod.id;
    if (code === 0) {
      await this.deps.recordEvent(pod, { result: "upgraded", from, to }).catch(() => undefined);
      await this.email(pod, `${pod.app} updated ${from} → ${to}`, [
        `Podway updated ${pod.app} from ${from} to ${to}.`,
        "Podway took a snapshot first. The app passed its health check.",
      ]);
      return "upgraded";
    }
    if (code === 2) {
      console.log("app_auto_update_pull_failed", pod.id, a.image); // nothing changed; next week tries again
      return "pull_failed";
    }
    if (code === 3) {
      await this.deps.recordEvent(pod, { result: "rolled_back", from, to }).catch(() => undefined);
      await this.email(pod, `${pod.app} update to ${to} failed its health check — rolled back to ${from}, nothing lost`, [
        `Podway tried to update ${pod.app} from ${from} to ${to}.`,
        `The new version did not pass its health check. Podway put back ${from} and its data from the snapshot. Nothing is lost.`,
        pod.agentSignedIn
          ? "Your AI admin will look for the cause."
          : `You do not need to do anything. Podway will not try ${to} again, and updates when a newer safe version comes out.`,
      ]);
      if (pod.agentSignedIn) await this.deps
        .sendPodMessage(pod.id, pod.ownerId, `Podway automatic app update: ${pod.app} ${from} → ${to} failed its health check and was rolled back to ${from} (healthy). Read the app's logs to find out why, and tell the owner if they must act.`)
        .catch(() => undefined);
      return "rolled_back";
    }
    // 4 = rollback unhealthy; anything else (a timeout, a crash) = we do not know the state. Both need a person.
    const unknown = code !== 4;
    await this.deps.recordEvent(pod, { result: unknown ? "unknown" : "rollback_failed", from, to, code }).catch(() => undefined);
    await this.deps
      .notifyOps(
        opsText(
          `⚠️ app auto-update needs attention: ${opsPodLabel({ id: pod.id, name: label })}\n${pod.app} ${from} → ${to} (exit ${code})`,
          unknown
            ? "Open the pod and check the app: the update ended without a clear result."
            : "Open the pod and check the app: Podway put the old version back, but it is still not healthy. The owner was emailed.",
        ),
      )
      .catch(() => undefined);
    if (unknown) return `unknown_${code}`;
    await this.email(pod, `${pod.app} needs attention after an update`, [
      `Podway tried to update ${pod.app} from ${from} to ${to}. The new version did not pass its health check.`,
      `Podway put back ${from}, but the app is still not healthy. The snapshot from before the update is safe in the pod.`,
      pod.agentSignedIn ? "Your AI admin is working on it. The Podway team knows too." : "The Podway team knows and will help.",
    ]);
    if (pod.agentSignedIn) await this.deps
      .sendPodMessage(pod.id, pod.ownerId, `Podway automatic app update: ${pod.app} ${from} → ${to} failed, and the rollback is ALSO unhealthy. The pre-upgrade snapshot is the newest in ~/work/snapshots. Restore it (bin/app-admin.sh restore <dir>), find the cause, and tell the owner what you did.`)
      .catch(() => undefined);
    return "rollback_failed";
  }

  private async email(pod: AutoUpdatePod, subject: string, lines: string[]): Promise<void> {
    const o = await this.deps.owner(pod.ownerId).catch(() => null);
    if (!o?.email) return;
    await this.deps
      .sendEmail(o.email, subject, {
        name: o.name,
        heading: subject,
        paragraphs: [...lines, `Pod: ${pod.name ?? pod.id}.`],
        button: { label: "Open your pod", url: `${this.deps.appUrl}/dashboard/pods/${pod.id}` },
        footer: "Podway applies safe app versions once a week. Turn this off in the pod's Settings tab (Automatic app updates).",
      })
      .catch(() => undefined);
  }
}
