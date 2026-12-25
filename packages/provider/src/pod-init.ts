import { promises as fs } from "node:fs";
import path from "node:path";
import type { ResolvedPod } from "@podway/shared";
/** One file injected into a guest at first boot: an absolute path plus base64 content.
 * Declared here rather than imported, so this module carries no provider dependency — the
 * Incus and Local providers both build their init files with it. */
export interface GuestFile {
  guest_path: string;
  raw_value: string; // base64
}

/**
 * The spec the in-pod init reads on first boot to seed config and run setup.
 * Deliberately carries NO credentials.
 */
export interface PodSpec {
  podId: string;
  /** The pod's memorable slug (== podId); the preview subdomain. */
  slug: string;
  /** User-chosen display name, or null (fall back to the slug). Used for the
   * remote-control session title so the app's session list matches the dashboard. */
  podName: string | null;
  /** `https://<slug>.<PODWAY_PREVIEW_BASE>`, or null when previews aren't configured. */
  previewUrl: string | null;
  /** This pod's cockpit page, e.g. `https://podway.cloud/pods/<slug>`, so the agent can
   * hand the owner a REAL link (resize, secrets, settings) instead of "go to the
   * dashboard". Null when the app origin is unknown (local/dev). */
  cockpitUrl: string | null;
  /** The PRODUCT origin (podway.io) — carried so the on-pod CLI never has to GUESS it by stripping
   * the preview label off an infrastructure host. That guess produced podway.cloud links on every
   * pod without a stored cockpitUrl (owner report, 2026-09-07). */
  appOrigin: string | null;
  /** Whether the preview is reachable by anyone (public) or owner-only. The env's
   * default; the `podway` CLI + agent read THIS instead of assuming "owner-only". */
  previewPublic: boolean;
  /** Sleep policy (auto/awake-hours/always-on/scheduled) so the agent can tell the
   * user what persists and whether the pod sleeps. */
  lifecycle: ResolvedPod["lifecycle"]["default"];
  envName: string;
  capabilities: ResolvedPod["capabilities"];
  agents: ResolvedPod["agents"];
  agentAuth: ResolvedPod["agentAuth"];
  permissions: ResolvedPod["permissions"];
  network: ResolvedPod["network"];
  setup: string[];
  repo: ResolvedPod["repo"];
  /** BYO-repo: the user's chosen "owner/name" to clone into ~/work (or undefined). */
  githubRepo?: string;
  kickoff: ResolvedPod["kickoff"];
  /**
   * The relentless switches, delivered to the pod rather than set on it.
   *
   * TWO switches, not one, because the halves cost differently: `hold` is the Stop hook, which
   * only ever REFUSES a stop and never starts a turn, so it is free; `wake` nudges an idle pod,
   * and every nudge is a BILLED agent turn. A single toggle would hide a bill behind what looks
   * like a behaviour setting.
   *
   * Delivered here because this file is rewritten on boot AND on every config refresh. Setting
   * the flag on the pod by hand does not survive: it was wiped mid-trial on 2026-09-06 and the
   * wall went OFF silently, which is the worst failure this mechanism has — indistinguishable
   * from a wall with nothing to block.
   */
  relentless: { hold: boolean; wake: boolean; autopick: boolean };
  /** false = start an agent's login at boot, as before 2026-12-22 (agentsOnConnectOff). Absent = the pod
   * starts an agent only when the owner connects it. */
  agentsOnConnect?: false;
  egress: ResolvedPod["egress"];
  claudeFiles: string[]; // guest-relative paths of injected .claude files
}

/** Rollback switch, no new image needed: with PODWAY_AGENTS_ON_CONNECT=0 on the control plane (web AND gateway;
 * self-host: the serve daemon), every pod it creates or updates starts its login at boot again. */
export const agentsOnConnectOff = (): boolean => process.env.PODWAY_AGENTS_ON_CONNECT === "0";

const b64 = (s: string | Buffer) => Buffer.from(s).toString("base64");

/**
 * Format app secrets as a bash-sourceable env file. Values are single-quoted
 * (embedded single quotes escaped `'\''`) so the file is safe to `. source`
 * under `set -a`. Keys are already validated UPPER_SNAKE by the env schema.
 */
export function toEnvFile(secrets: Record<string, string>): string {
  return (
    Object.keys(secrets)
      .sort()
      .map((k) => `${k}='${secrets[k].replace(/'/g, "'\\''")}'`)
      .join("\n") + "\n"
  );
}

/**
 * Build the Fly machine `files` to inject at boot: the pod-spec plus the
 * environment's `.claude/` layer (read from envDir if provided). The base
 * image's init reads /etc/podway/pod-spec.json and applies these once.
 */
export async function buildInitFiles(
  input: {
    id: string;
    resolved: ResolvedPod;
    envDir?: string;
    name?: string;
    secrets?: Record<string, string>;
    githubRepo?: string;
    /** Pod-level agent override (multi-agent-plan.md slice 3); falls back to the
     * env's declared agents when absent. */
    agents?: ResolvedPod["agents"];
    /** Per-pod relentless switches; both default OFF when the caller says nothing. */
    relentlessHold?: boolean;
    relentlessWake?: boolean;
    relentlessAutopick?: boolean;
    /** Pod-level auth-mode override; falls back to the env's default when absent. */
    agentAuth?: ResolvedPod["agentAuth"];
    /** Laid over the built spec last (CreatePodInput.specPatch). */
    specPatch?: Record<string, unknown>;
  },
): Promise<GuestFile[]> {
  const files: GuestFile[] = [];
  const claudeFiles: string[] = [];

  // App secrets (per-pod). Written as a bash-sourceable env file; init.sh locks
  // it to 0600 dev-owned and sources it from ~/.bashrc. Normally empty at launch
  // (secrets are set post-launch) — the control plane re-injects on wake.
  const secrets = input.secrets ?? {};
  if (Object.keys(secrets).length > 0) {
    files.push({ guest_path: "/etc/podway/secrets.env", raw_value: b64(toEnvFile(secrets)) });
  }

  if (input.envDir) {
    // The .claude layer = the SHARED buckets the env inherits (environments/_shared/
    // <bucket>/.claude, in declared order) merged with the env's own .claude, the
    // env winning on conflicts. Buckets let a generic env (byo-project → universal
    // only) skip the web-app kit while the web engines opt into it.
    // Keyed by relative path so a later layer overrides an earlier one.
    const claudeByRel = new Map<string, Buffer>();
    const walk = async (dir: string, rel: string) => {
      let entries: import("node:fs").Dirent[];
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) await walk(path.join(dir, e.name), r);
        else claudeByRel.set(r, await fs.readFile(path.join(dir, e.name)));
      }
    };
    const sharedRoot = path.join(path.dirname(input.envDir), "_shared");
    // Declared buckets, in order (default handled by the schema: ["universal"]).
    for (const bucket of input.resolved.shared ?? ["universal"]) {
      await walk(path.join(sharedRoot, bucket, ".claude"), "");
    }
    await walk(path.join(input.envDir, ".claude"), ""); // env layer wins

    // Capability-gated skills. The universal layer is copied wholesale, so
    // `capabilities.webFetch` was decorative: the skill shipped to every pod
    // regardless, while the registry advertised it as "GATED by env capabilities
    // (default OFF)" and the schema said a plain code env has no business fetching
    // the web unprompted. A flag that gates only the marketing copy is worse than
    // no flag — it makes the spec lie. Enabling it is now what puts the skill on
    // the pod (and, under a restricted policy, what allows its hosts through).
    if (!input.resolved.capabilities?.webFetch?.enabled) {
      for (const rel of [...claudeByRel.keys()]) {
        if (rel.startsWith("skills/web-fetch/")) claudeByRel.delete(rel);
      }
    }
    // The relentless rule + skill follow the hold switch (codex-first-class): OFF means neither agent
    // gets them. Until 2026-10-03 the switch only disarmed Claude's hooks.
    if (!input.relentlessHold) {
      for (const rel of [...claudeByRel.keys()]) {
        if (rel === "rules/relentless.md" || rel.startsWith("skills/relentless/")) claudeByRel.delete(rel);
      }
    }
    for (const [r, content] of [...claudeByRel].sort(([a], [b]) => a.localeCompare(b))) {
      files.push({ guest_path: `/etc/podway/claude/${r}`, raw_value: b64(content) });
      claudeFiles.push(`.claude/${r}`);
    }
  }

  // Preview URL: the provider computes it so the in-pod `podway` CLI hardcodes
  // nothing. Base comes from PODWAY_PREVIEW_BASE (e.g. "preview.podway.cloud");
  // unset (local/dev) → no preview URL.
  const previewBase = process.env.PODWAY_PREVIEW_BASE?.replace(/^\.+|\.+$/g, "");
  const previewUrl = previewBase ? `https://${input.id}.${previewBase}` : null;

  // The app origin: explicit override, else derived by stripping the preview label
  // (preview.podway.cloud → podway.cloud), same as the gateway does. Only the legacy 3-label base
  // derives this way; a 2-label base (podway.site) is NOT the app host (podway.io), so DON'T guess —
  // fall to null and let PODWAY_APP_ORIGIN be the source of truth.
  const appOrigin =
    process.env.PODWAY_APP_ORIGIN?.replace(/\/$/, "") ||
    (previewBase && previewBase.split(".").length > 2
      ? `https://${previewBase.split(".").slice(1).join(".")}`
      : null);
  // `/dashboard/pods/<slug>` is the COCKPIT (tabs: control/settings/secrets/stats/…).
  // `/pods/<slug>` is the bare web TERMINAL — a different page. This built the terminal URL and
  // called it the cockpit, so every "open your pod dashboard: …" link an agent handed the owner
  // dropped them into a terminal instead (owner report, 2026-08-27; verified in a live pod-spec).
  // One shared builder feeds Fly AND Incus, so this was wrong on every pod.
  const cockpitUrl = appOrigin ? `${appOrigin}/dashboard/pods/${input.id}` : null;

  const spec: PodSpec = {
    podId: input.id,
    slug: input.id,
    podName: input.name?.trim() || null,
    previewUrl,
    cockpitUrl,
    appOrigin,
    previewPublic: input.resolved.preview === "public",
    lifecycle: input.resolved.lifecycle.default,
    envName: input.resolved.name,
    capabilities: input.resolved.capabilities,
    // The pod's chosen agent(s) win over the env default (multi-agent-plan.md slice 3);
    // this is the single point where the per-pod choice overrides the resolved env.
    agents: input.agents ?? input.resolved.agents,
    agentAuth: input.agentAuth ?? input.resolved.agentAuth,
    permissions: input.resolved.permissions,
    network: input.resolved.network,
    setup: input.resolved.setup,
    // A public-project pod clones the user's link the same way an env's own `repo` is cloned (plain
    // https, no token, no push access) — so it needs no new pod image. BYO keeps the token path.
    repo:
      input.resolved.publicRepo && input.githubRepo
        ? { url: `https://github.com/${input.githubRepo}.git`, ref: null }
        : input.resolved.repo,
    // BYO-repo: the USER's chosen repo (distinct from the env's `repo`) to clone
    // into ~/work at first boot; init.sh uses the PODWAY_GH_CLONE_TOKEN secret.
    githubRepo: input.resolved.publicRepo ? undefined : input.githubRepo,
    kickoff: input.resolved.kickoff,
    // OFF unless the owner asks. A pod must never inherit an enforcement wall, and `wake` must
    // never start spending on its own.
    relentless: {
      hold: input.relentlessHold ?? false,
      wake: input.relentlessWake ?? false,
      autopick: input.relentlessAutopick ?? false,
    },
    ...(agentsOnConnectOff() ? { agentsOnConnect: false as const } : {}),
    egress: input.resolved.egress,
    claudeFiles: claudeFiles.sort(),
  };

  files.push({
    guest_path: "/etc/podway/pod-spec.json",
    raw_value: b64(JSON.stringify({ ...spec, ...input.specPatch }, null, 2)),
  });
  return files.sort((a, b) => a.guest_path.localeCompare(b.guest_path));
}
