/**
 * App watch (owner, 2026-10-12): Podway itself — not the agent — checks every app pod every few minutes.
 * Two failed checks in a row = an incident: Podway restarts the app the safe way, re-checks, emails the
 * owner once (what broke, what it did, whether it is back), and wakes the agent to find the root cause.
 * A recovery email closes an incident that the restart did not fix. A full disk is a warning: no
 * restart (it would not help), one email + agent message per day.
 *
 * Pure of I/O: every side effect is a dependency, so the rules are tested without a pod or a database.
 * An open incident and the last disk warning are durable (pods.app_down_since / app_disk_warned_at): when
 * they lived only in memory, each gateway deploy during a long outage restarted the app again and re-sent
 * "down", and a full disk re-warned per deploy (2026-11-16). The failed-check count stays in memory (a
 * restart between two checks only delays the action by one check).
 */

export interface WatchedPod {
  id: string;
  name: string | null;
  ownerId: string;
  /** The app's title, e.g. "Uptime Kuma". */
  app: string;
  /** An open incident (the restart did not fix it) since this time — pods.app_down_since. */
  downSince?: Date | null;
  /** Last full-disk warning — pods.app_disk_warned_at. */
  diskWarnedAt?: Date | null;
  /** Claude (or Codex) is signed in: only then do the emails mention the AI admin. */
  agentSignedIn?: boolean;
}

/** A sentence about the AI admin, only for a pod whose agent is signed in (most app pods have none). */
const ai = (pod: WatchedPod, sentence: string) => (pod.agentSignedIn ? ` ${sentence}` : "");

/** One check. `down` = the app is not serving (why, in plain words); `warn` = it serves, but act soon. */
export interface Health {
  down: string | null;
  warn: string | null;
  /** The app's first setup has not finished: nothing to report, and nothing may restart or upgrade it. */
  settingUp?: boolean;
}

export interface WatchEmail {
  name?: string | null;
  heading: string;
  paragraphs: (string | { label: string; url: string })[];
  button?: { label: string; url: string };
  footer: string;
}

export interface AppWatchDeps {
  listPods: () => Promise<WatchedPod[]>;
  /** Persist an incident opening (a time) or closing (null). Absent = memory only. */
  markDown?: (podId: string, since: Date | null) => Promise<void>;
  /** Persist "disk warned at <at>" BEFORE the email; false = already warned within a day → skip. */
  claimDiskWarn?: (podId: string, at: Date) => Promise<boolean>;
  check: (podId: string) => Promise<Health>;
  /** The safe fix: restart the app's containers (data volumes are kept). false = not done, the app's first
   * setup never finished (starting it could serve an app without its admin). */
  restart: (podId: string) => Promise<boolean | void>;
  sendPodMessage: (podId: string, ownerId: string, body: string) => Promise<void>;
  owner: (ownerId: string) => Promise<{ name: string | null; email: string | null } | null>;
  sendEmail: (to: string, subject: string, content: WatchEmail) => Promise<void>;
  appUrl: string;
  /** Wait for the app to come back after a restart before re-checking. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export const FAILS_TO_ACT = 2;
export const RESTART_SETTLE_MS = 60_000;
const WARN_EVERY_MS = 24 * 60 * 60_000;

interface State {
  fails: number;
  /** An incident the restart did not fix: the next healthy check sends the recovery email. */
  open: boolean;
  lastWarnAt: number;
}

export class AppWatchService {
  private state = new Map<string, State>();
  constructor(private deps: AppWatchDeps) {}

  async sweep(): Promise<{ checked: number; restarted: string[] }> {
    const pods = await this.deps.listPods();
    const restarted: string[] = [];
    for (const pod of pods) {
      const r = await this.checkOne(pod).catch((e) => (console.error("app_watch_failed", pod.id, e), false));
      if (r) restarted.push(pod.id);
    }
    // Forget pods that are no longer watched (switched off, suspended, deleted).
    const ids = new Set(pods.map((p) => p.id));
    for (const id of this.state.keys()) if (!ids.has(id)) this.state.delete(id);
    return { checked: pods.length, restarted };
  }

  /** The app failed its last check (or an incident is open): automatic app updates wait. */
  isDown(podId: string): boolean {
    const s = this.state.get(podId);
    return !!s && (s.fails > 0 || s.open);
  }

  /** true when this check restarted the app. */
  private async checkOne(pod: WatchedPod): Promise<boolean> {
    // A fresh gateway starts from what the last one persisted.
    const s = this.state.get(pod.id) ?? { fails: 0, open: !!pod.downSince, lastWarnAt: pod.diskWarnedAt?.getTime() ?? 0 };
    this.state.set(pod.id, s);
    const h = await this.deps.check(pod.id);
    const now = (this.deps.now ?? Date.now)();

    if (h.warn && now - s.lastWarnAt >= WARN_EVERY_MS) {
      s.lastWarnAt = now;
      if (!this.deps.claimDiskWarn || (await this.deps.claimDiskWarn(pod.id, new Date(now)).catch(() => true)))
        await this.notify(pod, `${pod.app} needs attention`, [`${h.warn}.`, `Nothing is down yet.${ai(pod, "Your AI admin is looking at it.")}`],
        `Podway health check: ${pod.app} — ${h.warn}. Nothing is down yet. Find what is using the space and fix it if it is safe; tell the owner what you did.`);
    }

    if (!h.down) {
      if (s.open) {
        s.open = false;
        await this.deps.markDown?.(pod.id, null).catch(() => undefined);
        await this.notify(pod, `${pod.app} is back up`, [`${pod.app} is serving again.`, ...(pod.agentSignedIn ? ["Your AI admin has the details in your Claude chat."] : [])], null);
      }
      s.fails = 0;
      return false;
    }

    s.fails++;
    if (s.fails !== FAILS_TO_ACT || s.open) return false;

    if ((await this.deps.restart(pod.id)) === false) {
      s.open = true;
      await this.deps.markDown?.(pod.id, new Date(now)).catch(() => undefined);
      await this.notify(
        pod,
        `${pod.app} is down`,
        [`${pod.app} is not running: ${h.down}.`, "Restart the pod to run the setup again. We will email you when the app is up."],
        `Podway health check: ${pod.app} is down (${h.down}). Podway did NOT start it: setup stops an app whose admin account it could not create, so that no stranger becomes the admin. ` +
          "Do not start it by hand before its admin account is safe. Read ~/.podway-setup.log and tell the owner; a pod restart runs the setup again.",
      );
      return false;
    }
    await (this.deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(RESTART_SETTLE_MS);
    const after = await this.deps.check(pod.id);
    const back = !after.down;
    s.open = !back;
    if (back) s.fails = 0;
    else await this.deps.markDown?.(pod.id, new Date(now)).catch(() => undefined);
    await this.notify(
      pod,
      back ? `${pod.app} was down — Podway restarted it` : `${pod.app} is down`,
      back
        ? [`${pod.app} stopped working: ${h.down}.`, `Podway restarted it, and it is serving again.${ai(pod, "Your AI admin is now looking for the cause.")}`]
        : [`${pod.app} stopped working: ${h.down}.`, `Podway restarted it, but it is still down (${after.down}).${ai(pod, "Your AI admin is working on it.")} We will email you when it is back.`],
      `Podway health check: ${pod.app} was down (${h.down}). Podway restarted the app; it is ${back ? "serving again" : `STILL DOWN (${after.down})`}. ` +
        "Read the app's logs, find the root cause, fix it if it is safe (snapshot first), and tell the owner what happened and what you did.",
    );
    return true;
  }

  private async notify(pod: WatchedPod, subject: string, lines: string[], agentBody: string | null): Promise<void> {
    if (agentBody) await this.deps.sendPodMessage(pod.id, pod.ownerId, agentBody).catch(() => undefined);
    const o = await this.deps.owner(pod.ownerId).catch(() => null);
    if (!o?.email) return;
    const url = `${this.deps.appUrl}/dashboard/pods/${pod.id}`;
    await this.deps
      .sendEmail(o.email, subject, {
        name: o.name,
        heading: subject,
        paragraphs: [...lines, `Pod: ${pod.name ?? pod.id}.`],
        button: { label: "Open your pod", url },
        footer: "Podway checks your app every 5 minutes. Turn this off in the pod's Settings tab (Watch app).",
      })
      .catch(() => undefined);
  }
}

/** Read the in-pod probe's output (`http=<code>`, `bad=<svc>(<state>)` lines, `disk=<pct>`; `setup=failed`
 * when the app's first setup failed). No probe line at all = no app here, or its setup still runs: healthy. */
export function parseAppHealth(out: string): Health {
  if (/^setup=failed/m.test(out)) return { down: "its first setup did not finish", warn: null };
  if (/^setup=/m.test(out)) return { down: null, warn: null, settingUp: true };
  if (!/^http=/m.test(out)) return { down: null, warn: null };
  const http = /^http=(\d{3})/m.exec(out)?.[1] ?? "000";
  const bad = [...out.matchAll(/^bad=(\S+)/gm)].map((m) => m[1]!);
  const disk = Number(/^disk=(\d+)/m.exec(out)?.[1] ?? 0);
  const code = Number(http);
  const down =
    code === 0 ? "the app page does not answer"
    : code >= 500 ? `the app page returns an error (HTTP ${code})`
    : bad.length ? `a container stopped: ${bad.join(", ")}`
    : null;
  return { down, warn: disk >= 90 ? `the disk is ${disk}% full` : null };
}
