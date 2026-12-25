export interface TimelineEventLike {
  type: string;
  meta: Record<string, unknown> | null;
}

const short = (v: unknown): string =>
  typeof v === "string" && /^[0-9a-f]{16,}$/i.test(v) ? v.slice(0, 12) : String(v ?? "");

const agent = (v: unknown): string =>
  v === "codex" ? "Codex" : v === "claude-code" ? "Claude" : String(v ?? "an agent");

/**
 * One sentence a person can act on, from an event's type and meta.
 *
 * The timeline used to print the raw type ("update_stage") beside a list of meta
 * KEYS ("stage, agent") — which told a reader that data exists, not what happened.
 * A log nobody can read is a log nobody reads, and this one is the first place we
 * look when a pod misbehaves.
 *
 * Unknown types fall back to a de-underscored type rather than vanishing: a new
 * event should read awkwardly, never invisibly.
 */
export function eventSentence(e: TimelineEventLike): string {
  const m = e.meta ?? {};
  switch (e.type) {
    case "created":
      return `Pod created${m.environmentName ? ` from ${m.environmentName}` : ""}`;
    case "running":
      return m.reason === "reconciled" ? "Back online after a restart" : "Started running";
    case "sleeping": // legacy alias for "suspended" (pre-2026-08-02 rename)
    case "suspended":
      // A reconciled sleep is a platform restart observed, NOT the owner suspending.
      return m.reason === "reconciled"
        ? "Restarted (update or reboot)"
        : m.reason === "idle"
          ? "Running"
          : "Suspended";
    case "app_restarted":
      return "App restarted from the cockpit";
    case "app_opened":
      return "App opened for the first time";
    case "agent_first_message":
      return "First message to the agent";
    case "app_auto_update":
      return m.result === "upgraded"
        ? `App updated automatically ${String(m.from ?? "")} → ${String(m.to ?? "")}`
        : m.result === "rolled_back"
          ? `Automatic app update to ${String(m.to ?? "")} failed its health check — rolled back to ${String(m.from ?? "")}`
          : m.result === "rollback_failed"
            ? `Automatic app update to ${String(m.to ?? "")} needs attention — the rollback is not healthy`
            : `Automatic app update to ${String(m.to ?? "")} — result unknown, the Podway team is checking`;
    case "pod_crashed":
      return m.restarted ? "Stopped unexpectedly — Podway started it again" : "Stopped unexpectedly — not restarted";
    case "destroyed":
      return "Pod deleted";
    case "updated":
      return `Image changed${m.from ? ` from ${short(m.from)}` : ""}${m.to ? ` to ${short(m.to)}` : ""}`;
    case "update_started":
      return `Update started${m.to ? ` → ${short(m.to)}` : ""}`;
    case "update_stage":
      return `Updating: ${String(m.stage ?? "in progress")}`;
    case "update_failed":
      // Plain words only (meta.message); the raw provider error (meta.error) is for logs.
      return `Update failed${m.message ? ` — ${String(m.message)}` : ""}`;
    case "update_deferred":
      return "An automatic update did not go through — Podway will try again";
    case "update_attention":
      return "Podway emailed you about an update problem";
    case "resize_started":
      return `Resizing${m.size ? ` to ${String(m.size)}` : ""} — the pod restarts`;
    case "resized":
      return `Resized${m.size ? ` to ${String(m.size)}` : ""}`;
    case "resize_failed":
      return `Resize failed${m.error ? ` — ${String(m.error)}` : ""}`;
    case "machine_dropped":
      return "Suspended for 3 days — its machine was removed, its files are kept";
    case "machine_rebuilt":
      return "Resumed on a new machine";
    case "resume_failed":
      return "The pod did not start — its files are safe, click Resume to try again";
    case "error":
      return `Something went wrong${m.error ? ` — ${String(m.error)}` : ""}`;
    case "agent_added":
      return `${agent(m.agent)} added to this pod`;
    case "codex_rc_toggled":
      return `Codex remote control turned ${m.on ? "on" : "off"}`;
    case "claude_settings_changed": {
      const keys = Array.isArray(m.keys) ? m.keys : [];
      return keys.length ? `Claude settings updated (${keys.join(", ")})` : "Claude settings updated";
    }
    case "pod_repaired": {
      if (m.by === "doctor") {
        const fixed = Array.isArray(m.fixed) ? m.fixed : [];
        return `Doctor repaired ${fixed.length ? fixed.join(", ") : "an issue"}`;
      }
      const target = typeof m.target === "string" ? m.target : "";
      if (m.reason === "unstuck:rc-menu") return `${agent(target)} was stuck on the Remote Control menu — Podway closed it`;
      if (m.reason === "restarted:stalled") return `${agent(target)} froze mid-turn — Podway restarted it`;
      if (target === "startup:dev-server") return "Your app (dev server) was restarted automatically";
      if (target.startsWith("startup:")) return `Background job '${target.slice(8)}' was restarted automatically`;
      return target === "session"
        ? "The pod's session was restarted automatically"
        : `${agent(target)} was restarted automatically`;
    }
    case "uptime_down":
      return `${String(m.hostname ?? "Your custom domain")} is down${m.problem ? ` — ${String(m.problem)}` : ""}${m.emailed ? " — Podway emailed you" : ""}`;
    case "uptime_up":
      return `${String(m.hostname ?? "Your custom domain")} is back up${typeof m.minutes === "number" ? ` after ${m.minutes} min` : ""}`;
    case "agent_stuck":
      return `${String(m.title ?? "The agent is stuck")} — Podway told you`;
    case "repair_gave_up":
      return `Automatic repair gave up on ${agent(m.target)}`;
    case "secret_revealed":
      return m.key ? `Viewed ${String(m.key)}` : "Viewed a secret";
    case "secret_pushed":
      return `Pushed ${String(m.key ?? "a secret")} to ${String(m.toName ?? m.to ?? "another pod")}${m.replaced ? " (replaced its value)" : ""}`;
    case "secret_received":
      return `Received ${String(m.key ?? "a secret")} from ${String(m.fromName ?? m.from ?? "another pod")}${m.replaced ? " (replaced the old value)" : ""}`;
    case "secrets_exported":
      return m.count ? `Exported ${String(m.count)} secret${m.count === 1 ? "" : "s"}` : "Exported secrets";
    case "admin_action": {
      // Stored actions are a mix of bare verbs ("suspend") and phrases ("change the
      // pod's image"). Past-tense the verbs so the line reads as a sentence rather
      // than a log key: "Podway suspend" is not something a person would write.
      const raw = String(m.action ?? "changed something");
      const past: Record<string, string> = {
        suspend: "suspended this pod",
        resume: "resumed this pod",
        delete: "deleted this pod",
      };
      const phrase =
        past[raw] ??
        raw
          .replace(/^change /, "changed ")
          .replace(/^run /, "ran ")
          .replace(/^reinstall /, "reinstalled ");
      return `Podway ${phrase}`;
    }
    case "billing_item":
      return "Added to your monthly bill";
    default:
      // Readable-ish rather than raw: "some_new_event" → "Some new event".
      return e.type.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
  }
}
