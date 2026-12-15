/**
 * Incus watchdog (incident 2026-12-11). For ~20 min every Incus API call from the gateway hung until its
 * 30 s socket timeout — every preview and custom domain went dark — while incusd answered locally in
 * 50 ms and the WireGuard tunnel was up. Nothing alerted, and a manual `fly machine restart` fixed it
 * instantly. This automates that fix:
 *
 * - every tick, probe Incus (GET /1.0) with a hard deadline; a failure also gives the client a fresh
 *   connection pool, so a wedged pooled socket cannot outlive one tick;
 * - `failsToRestart` failures in a row in a process that HAD reached Incus → one ops alert, then exit(1)
 *   (Fly's on-failure policy restarts the machine, re-running wg-up = the manual fix);
 * - the same run in a process that NEVER reached Incus is the box or the tunnel being down, which a
 *   restart cannot fix → one ops alert, no exit (no crash loop through Fly's retry budget).
 * - `alertOnly` (every box but box 1, multi-box-us D7): a lost box only ever alerts. Restarting the one
 *   gateway because the Phoenix box is down would cut every Germany pod's terminals and previews too.
 */
export interface IncusWatchdogDeps {
  probe: () => Promise<unknown>;
  reset: () => void;
  alert: (text: string) => Promise<void>;
  exit: () => void;
  log: (event: string, data: Record<string, unknown>) => void;
  timeoutMs?: number;
  failsToRestart?: number;
  /** Never exit, only alert (a second box). */
  alertOnly?: boolean;
  /** Box label for the alert text (omitted for box 1, whose wording is unchanged). */
  box?: string;
}

export type WatchdogVerdict = "ok" | "failing" | "restart" | "down";

export function incusWatchdog(deps: IncusWatchdogDeps): () => Promise<WatchdogVerdict> {
  const timeoutMs = deps.timeoutMs ?? 10_000;
  const failsToRestart = deps.failsToRestart ?? 5;
  let fails = 0;
  let everOk = false;
  let alerted = false;
  const incus = deps.box ? `Incus on box ${deps.box}` : "Incus";
  return async () => {
    let timer: NodeJS.Timeout | undefined;
    const ok = await Promise.race([
      deps.probe().then(() => true, () => false),
      new Promise<false>((r) => {
        timer = setTimeout(() => r(false), timeoutMs);
        timer.unref?.();
      }),
    ]);
    clearTimeout(timer);
    if (ok) {
      if (alerted) await deps.alert(`✅ The gateway reaches ${incus} again.\nWhat to do: Nothing.`).catch(() => undefined);
      fails = 0;
      everOk = true;
      alerted = false;
      return "ok";
    }
    fails++;
    deps.reset();
    deps.log("incus_probe_failed", { fails, everOk });
    if (fails < failsToRestart) return "failing";
    if (deps.alertOnly) {
      if (!alerted) {
        alerted = true;
        await deps
          .alert(`🚨 The gateway cannot reach ${incus} (${fails} checks in a row). Pods on that box have no previews or terminals; other boxes are fine. Not restarting the gateway.\nWhat to do: Check that box (incusd, load) and its WireGuard peer (wg show on both ends).`)
          .catch(() => undefined);
      }
      return "down";
    }
    if (everOk) {
      deps.log("incus_wedged_restarting", { fails });
      await deps
        .alert(`🔁 The gateway could not reach Incus for ${fails} checks in a row (previews down). It is restarting itself.\nWhat to do: Nothing if previews answer within 2 min; otherwise check podway-gateway on Fly.`)
        .catch(() => undefined);
      deps.exit();
      return "restart";
    }
    if (!alerted) {
      alerted = true;
      await deps
        .alert(`🚨 The gateway has not reached Incus since it started (${fails} checks). Previews and terminals are down.\nWhat to do: Check the box (incusd, load) and the WireGuard tunnel (wg show on both ends).`)
        .catch(() => undefined);
    }
    return "down";
  };
}
