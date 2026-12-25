import { createLogger } from "@podway/shared/log";
import type { PodResources, MetricsSnapshot, BoxStats, BoxPod, PodAgentState , PodIssue, PodUsageNow } from "@podway/shared";
import { swapReserveGb } from "@podway/shared";
import type {
  BaseImage,
  CreatePodInput,
  ExecResult,
  PodInfo,
  PodStatus,
  UpdateStage,
} from "../types.js";
import { ProviderError } from "../types.js";
import type { SandboxProvider, CodexPairing, DoctorReport, DoctorMode, PodHealth,
  DiagnosticReport, GithubRepo, CloneResult,
} from "../provider.js"
import { narrowSnapshot } from "../provider.js";
import type { FetchReport, BundleDelivery, BundleApplyResult } from "../provider.js";
import { agentsOnConnectOff, buildInitFiles, toEnvFile } from "../pod-init.js";
import { HOME_SNAPSHOTS, IncusApi, type IncusInstance } from "./http-client.js";

const log = createLogger("provider-incus");

/** Interface names that are NOT the pod's primary NIC — virtual bridges/veths a workload creates.
 * Docker (which app-pods run) adds `docker0` + `br-<hex>` per compose network, each with a global
 * 172.x IPv4 that is only reachable INSIDE the pod. The gateway must always probe the pod's real
 * interface (enp5s0/eth0), never one of these. */
const VIRTUAL_IFACE = /^(lo$|docker|br-|veth|virbr|cni|flannel|tap|cali|kube|podman|cbr)/;

/** Pick the pod's primary global IPv4 from an Incus instance's network state, skipping loopback and
 * virtual/bridge interfaces. Incus does NOT guarantee key order (a `br-<hex>` bridge sorts before
 * `enp5s0`), so an unfiltered "first global v4" can return a Docker bridge IP — unreachable from the
 * gateway — and every health probe then fails, leaving the pod stuck "waking". Exported for tests. */
export function pickPrimaryIpv4(
  network: Record<string, { addresses: { family: string; address: string; scope: string }[] }>,
): string | null {
  for (const [ifname, net] of Object.entries(network)) {
    if (VIRTUAL_IFACE.test(ifname)) continue;
    const v4 = net.addresses.find((a) => a.family === "inet" && a.scope === "global");
    if (v4) return v4.address;
  }
  return null;
}

/**
 * IncusProvider — pods as Incus KVM virtual machines on our own box
 * (docs/strategy/infra-strategy.md, decided 2026-07-20). M1 PREP: written ahead of the
 * box; compiles and is unit-testable with an injected IncusApi, but NOT wired
 * into any config until every flow passes the M0 verification checklist
 * (scripts/incus/README.md).
 *
 * Shape mirrors LocalProvider so the control plane can't tell them apart:
 * - instance name == pod id (the idempotency key; no eventually-consistent
 *   list-hunting — Incus names are unique, so the dedupe class of bugs is out).
 * - /home/dev lives on a SEPARATE custom volume (`<id>-home`) attached to the
 *   instance — exactly what the Fly volume holds — so updateImage can recreate
 *   the instance from a new image and reattach it (upgrade flow parity).
 * - sleep/wake map to STATEFUL stop/start (suspend-to-disk). In the 24/7 model
 *   these only serve the explicit user "suspend" verb, never an idle sweep.
 * - agent probes (/healthz) are identical to Fly's — same pod-agent, reached at
 *   the instance's bridge IP over WireGuard.
 */

export interface IncusConfig {
  /** Storage pool holding root disks + home volumes (ZFS on the box's NVMe). */
  pool: string;
  /** Image alias produced by scripts/incus/build-image.sh (e.g. "pod-base"). */
  imageAlias: string;
  /** Image identifier recorded on PodInfo for drift/update detection. Set to the
   * alias@fingerprint at image publish time (the box script prints it). */
  imageDigest: string;
  /** Label reported as the pod's region (e.g. "hetzner-fsn1"). */
  region: string;
  /** Port the pod-agent listens on inside the VM (same as Fly: 8080). */
  agentPort: number;
  /** Per-pod defaults until per-pod sizing ships (pricing-model.md). */
  cpus: number;
  memoryGb: number;
  homeVolumeGb: number;
  /** Root disk (OS + image) size, GiB. Default 20. Set explicitly on the instance's `root` device:
   * left to the box's `default` profile it is Incus's built-in 10 GiB, which the OS alone fills to 60–90 %. */
  rootDiskGb?: number;
  /** Where THIS box's pods fetch app bundles (multi-box-us D6: a box-2 pod must not cross the Atlantic for
   * every update). Unset (box 1) ⇒ the delivery's own baseUrl (PODWAY_BUNDLE_BASE_URL). */
  bundleBaseUrl?: string;
}

const SIZE_UNITS: Record<string, number> = {
  "": 1, b: 1, kb: 1e3, mb: 1e6, gb: 1e9, tb: 1e12, kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3, tib: 1024 ** 4,
};
/** An Incus size string ("20GiB", "10GB", "21474836480") in bytes; 0 when absent or unparseable. */
export function incusSizeBytes(size: string | undefined): number {
  const m = /^\s*(\d+(?:\.\d+)?)\s*([kmgt]i?b|b)?\s*$/i.exec(size ?? "");
  return m ? Number(m[1]) * (SIZE_UNITS[(m[2] ?? "").toLowerCase()] ?? 0) : 0;
}

/** Incus status → our PodStatus. Frozen/Stopped both read as "suspended" because
 * a stateful-stopped VM resumes with RAM intact — the user-facing suspend. */
function mapStatus(incusStatus: string): PodStatus {
  switch (incusStatus) {
    case "Running":
      return "running";
    case "Stopped":
    case "Frozen":
      return "suspended";
    case "Error":
      return "error";
    default:
      return "provisioning"; // Starting/Stopping and friends are transitional
  }
}

/**
 * Replace ONLY the `permissions` block of a preserved pod-spec with a freshly-resolved
 * one, keeping every other field (node_modules paths, kickoff, agents, …). updateImage
 * preserves the spec verbatim across a recreate, which froze the permission preset a pod
 * was created with — so a preset change (a fix, or a new security deny) never reached an
 * existing pod on update. Pure + total: a nullish `permissions` or an unparseable spec is
 * returned unchanged, because an image update must never fail over this.
 */
export function refreshSpecPermissions(
  specJson: string,
  permissions: unknown,
  name?: string | null,
  agentAuth?: string | null,
  relentless?: { hold: boolean; wake: boolean; autopick?: boolean; schedule?: unknown; questions?: unknown },
): string {
  try {
    const spec = JSON.parse(specJson) as unknown;
    if (spec && typeof spec === "object" && !Array.isArray(spec)) {
      const s = spec as Record<string, unknown>;
      let changed = false;
      if (permissions != null) {
        s.permissions = permissions;
        changed = true;
      }
      // Refresh the display name from the current pod record (DB `pods.name`). The spec is otherwise
      // preserved VERBATIM across an update, which froze a dashboard rename — the greeter re-applies
      // `podName` as the Claude-app session title on every fresh session, so a stale value reverted
      // the user's rename after each update (owner report 2026-08-30). `undefined` ⇒ caller didn't
      // pass it (e.g. live config-refresh) ⇒ leave podName untouched; `null` ⇒ cleared name, fall to slug.
      if (name !== undefined && JSON.stringify(s.podName ?? null) !== JSON.stringify(name ?? null)) {
        s.podName = name ?? null;
        changed = true;
      }
      // Refresh agentAuth from the pod record too. The spec is otherwise preserved VERBATIM, so a
      // spec that disagrees with the DB disagrees FOREVER — every update carries the wrong value
      // forward. t3tt sat on "subscription" while the DB (and the dashboard) said "setup-token":
      // claude therefore took the subscription boot path, found no credentials file, and parked on
      // a /login screen — with a perfectly good CLAUDE_CODE_OAUTH_TOKEN sitting in its secrets.env
      // the whole time (owner report, 2026-09-07).
      //
      // The divergence starts when enableT3's `patchPodSpec(... agentAuth ...)` fails: it is
      // best-effort and swallowed, so a pod unreachable at that instant keeps the old value and
      // nothing ever retries. Refreshing it here is the reconciliation that was missing — the same
      // reasoning as podName above, which was added after a dashboard rename kept reverting.
      if (
        agentAuth !== undefined &&
        agentAuth !== null &&
        s.agentAuth !== agentAuth
      ) {
        s.agentAuth = agentAuth;
        changed = true;
      }
      // The relentless switch, same reasoning: the dashboard (DB) is the source of truth, and a
      // best-effort patchPodSpec that missed (pod restarting) left the preserved spec on the old value
      // forever — podway dev kept hold:false while the owner had it ON (2026-10-06).
      if (relentless && JSON.stringify(s.relentless) !== JSON.stringify(relentless)) {
        s.relentless = relentless;
        changed = true;
      }
      if (agentsOnConnectOff() !== (s.agentsOnConnect === false)) {
        if (agentsOnConnectOff()) s.agentsOnConnect = false;
        else delete s.agentsOnConnect;
        changed = true;
      }
      if (healCockpitUrl(s)) changed = true;
      return changed ? JSON.stringify(spec) : specJson;
    }
  } catch {
    /* unparseable spec — push it unchanged rather than break the update */
  }
  return specJson;
}

/**
 * Repair a `cockpitUrl` that points at the bare web TERMINAL (`<origin>/pods/<slug>`) instead of the
 * COCKPIT (`<origin>/dashboard/pods/<slug>`). buildInitFiles wrote the terminal URL for every pod on
 * every provider until 2026-08-27; agents hand this link to the owner, so those pods keep stranding
 * them on the wrong page.
 *
 * Fixing the builder alone would never reach them: updateImage preserves the spec VERBATIM (that is
 * exactly why refreshSpecPermissions above had to exist), so a corrected value only ever landed on
 * newly-created pods. Healing it here means an existing pod picks up the right link on its next
 * update — the same "shipped but never delivered" trap the permissions preset already fell into.
 *
 * Deliberately narrow: rewrites ONLY the `/pods/<slug>` → `/dashboard/pods/<slug>` shape and leaves
 * anything else (already-correct, absent, or a URL we don't recognise) untouched, so it can't
 * clobber a value some other code path set intentionally. Mutates in place; returns whether it did.
 */
function healCockpitUrl(spec: Record<string, unknown>): boolean {
  let changed = false;
  const url = spec.cockpitUrl;
  if (typeof url === "string" && url !== "") {
    // Only the exact broken shape: an origin followed by /pods/<something>, never /dashboard/pods/.
    const fixed = url.replace(/^(https?:\/\/[^/]+)\/pods\/(?=[^/]+\/?$)/, "$1/dashboard/pods/");
    if (fixed !== url) {
      spec.cockpitUrl = fixed;
      changed = true;
    }
  }
  // The ORIGIN, not just the path. The dashboard moved to podway.io while previews and the gateway
  // stayed on podway.cloud, but a spec is preserved verbatim across an update — so 9 of 15 pods were
  // still handing their owner `https://podway.cloud/dashboard/pods/<slug>` (owner report,
  // 2026-09-07: "why do u show me links to cockpit via podway.cloud and not podway.io? This is
  // invalid"). It only appeared to work because the podway.cloud apex happens to redirect, which is
  // luck rather than design.
  //
  // PODWAY_APP_ORIGIN is the same source pod-init.ts builds a NEW pod's cockpitUrl from, so healing
  // against it makes an existing pod converge on what a fresh one would get. Untouched when the env
  // is unset (local/dev) or already correct.
  const appOrigin = process.env.PODWAY_APP_ORIGIN?.replace(/\/$/, "");
  if (appOrigin) {
    const cur = spec.cockpitUrl;
    if (typeof cur === "string" && cur !== "") {
      const rehomed = cur.replace(/^https?:\/\/[^/]+/, appOrigin);
      if (rehomed !== cur) {
        spec.cockpitUrl = rehomed;
        changed = true;
      }
    } else if (typeof spec.slug === "string" && spec.slug !== "") {
      // ADD it when absent. 6 of 15 pods predate the field entirely, and the on-pod CLI then fell
      // back to deriving the host from the preview URL — which is how they served podway.cloud.
      spec.cockpitUrl = `${appOrigin}/dashboard/pods/${spec.slug}`;
      changed = true;
    }
    // Carry the origin itself, so the CLI's fallback never has to guess again.
    if (spec.appOrigin !== appOrigin) {
      spec.appOrigin = appOrigin;
      changed = true;
    }
  }
  // The pre-rename URL heal that used to live here was removed 2026-09-06 (a no-op after the
  // podbay→podway flip). It's back for the preview-domain move (preview.podway.cloud → podway.site):
  // the on-pod `podway preview` CLI reads the STAMPED previewUrl, and a spec is preserved verbatim
  // across updates, so a pod created before the move keeps the dead host forever — and it fails at the
  // TLS handshake once podway.cloud is retired. Re-derive it exactly as pod-init.ts stamps a fresh pod
  // (`https://<slug>.<PODWAY_PREVIEW_BASE>`). Only rewrites an EXISTING previewUrl (never adds one to a
  // no-preview pod); untouched when the env is unset (local/dev).
  const previewBase = process.env.PODWAY_PREVIEW_BASE?.replace(/^\.+|\.+$/g, "");
  if (
    previewBase &&
    typeof spec.previewUrl === "string" &&
    spec.previewUrl !== "" &&
    typeof spec.slug === "string" &&
    spec.slug !== ""
  ) {
    const want = `https://${spec.slug}.${previewBase}`;
    if (spec.previewUrl !== want) {
      spec.previewUrl = want;
      changed = true;
    }
  }
  return changed;
}

/**
 * Sanitize a pod's self-reported `/healthz` at the trust boundary (pre-Alpha security M2).
 * The pod runs untrusted code and fully controls this response, and the raw strings/numbers
 * flow into persisted events, the owner+admin dashboards, the critical-alert pager, and the
 * OOM dedup key (`ktime`). Left raw, a hostile pod could inject control chars, bloat storage
 * with unbounded strings/arrays, or poison `ktime`/`rssMb`. Cap array sizes, cap+strip string
 * fields, coerce numerics into a sane finite range, and normalize timestamps. Never throws.
 */
const MAX_HEALTH_ITEMS = 50;
const MAX_HEALTH_STR = 300;
function cleanStr(s: unknown): string {
  return typeof s === "string" ? s.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, MAX_HEALTH_STR) : "";
}
function cleanNum(n: unknown, max: number): number {
  const v = typeof n === "number" && Number.isFinite(n) ? Math.floor(n) : 0;
  return v < 0 ? 0 : v > max ? max : v;
}
function cleanAt(s: unknown): string {
  const d = new Date(typeof s === "string" ? s.slice(0, 40) : "");
  return Number.isNaN(d.getTime()) ? "" : d.toISOString();
}
const MAX_DISK_MB = 1024 * 1024 * 1024; // 1 PB — far past any pod volume
function cleanUsage(u: unknown): PodUsageNow | null {
  const o = u as Partial<PodUsageNow> | null;
  if (!o || typeof o !== "object" || typeof o.cpuPct !== "number" || !Number.isFinite(o.cpuPct)) return null;
  const opt = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? cleanNum(n, MAX_DISK_MB) : null);
  return {
    cpuPct: Math.min(100, Math.max(0, Math.round(o.cpuPct))),
    homeUsedMb: cleanNum(o.homeUsedMb, MAX_DISK_MB),
    homeTotalMb: cleanNum(o.homeTotalMb, MAX_DISK_MB),
    rootUsedMb: opt(o.rootUsedMb),
    rootTotalMb: opt(o.rootTotalMb),
    memUsedMb: opt(o.memUsedMb),
    memTotalMb: opt(o.memTotalMb),
  };
}
export function sanitizePodHealth(h: PodHealth): PodHealth {
  const arr = <T,>(x: T[] | undefined): T[] => (Array.isArray(x) ? x.slice(0, MAX_HEALTH_ITEMS) : []);
  return {
    agents: arr(h.agents),
    issues: arr(h.issues),
    repairGaveUp: arr(h.repairGaveUp).map(cleanStr),
    repairs: arr(h.repairs).map((r) => ({
      target: cleanStr(r?.target),
      reason: cleanStr(r?.reason),
      at: cleanAt(r?.at),
      ...(r?.cause != null ? { cause: cleanStr(r.cause) } : {}),
    })),
    ooms: arr(h.ooms).map((o) => ({
      victim: cleanStr(o?.victim),
      rssMb: cleanNum(o?.rssMb, 1_000_000),
      victimIsAgent: o?.victimIsAgent === true,
      ktime: cleanNum(o?.ktime, Number.MAX_SAFE_INTEGER),
      at: cleanAt(o?.at),
    })),
    // Live-signal fields (dashboard cards). Pod-controlled — allowlist the status,
    // bound the free string, and keep tri-state semantics: undefined = the image
    // doesn't report it (unknown), never coerced to false.
    agentStatus: ["busy", "shell", "idle", "waiting"].includes(h.agentStatus as string)
      ? (h.agentStatus as string)
      : null,
    codexStatus: ["busy", "idle"].includes(h.codexStatus as string) ? (h.codexStatus as string) : null,
    agentWaitingFor: typeof h.agentWaitingFor === "string" ? cleanStr(h.agentWaitingFor) : null,
    agentBackgroundTasks: cleanNum(h.agentBackgroundTasks, 99),
    // Pod-controlled: only a well-formed bundle ID passes (it is compared and stored as identity).
    bundleId: typeof h.bundleId === "string" && /^([0-9a-f]{16}|image)$/.test(h.bundleId) ? h.bundleId : null,
    // The env's own deploy-progress marker (add-deploy-progress) — same free-string treatment
    // as agentWaitingFor: pod-controlled, so cap+strip at this trust boundary; anything that
    // isn't a live string (absent, done, wrong type) normalizes to null.
    setupProgress: typeof h.setupProgress === "string" ? cleanStr(h.setupProgress) : null,
    // Pod-controlled numbers → bounded here (a hostile pod must not put 1e300% CPU in the admin list).
    // memPressurePct used to be DROPPED by this allowlist, so the "under memory pressure" badge never
    // fired on cloud pods (found 2026-11-04 while adding usage).
    ...(typeof h.memPressurePct === "number" && Number.isFinite(h.memPressurePct)
      ? { memPressurePct: Math.min(100, Math.max(0, h.memPressurePct)) }
      : {}),
    ...(h.usage !== undefined ? { usage: cleanUsage(h.usage) } : {}),
    // Absent = an older pod-agent (callers treat that as UNKNOWN, never zero) — so only pass a real count.
    ...(typeof h.secretRequests === "number" && Number.isFinite(h.secretRequests)
      ? { secretRequests: cleanNum(h.secretRequests, MAX_HEALTH_ITEMS) }
      : {}),
    // Pod-controlled → bound it: a finite, non-negative number or null (unknown).
    idleMs: typeof h.idleMs === "number" && Number.isFinite(h.idleMs) && h.idleMs >= 0 ? h.idleMs : null,
    lastActivityMs:
      typeof h.lastActivityMs === "number" && Number.isFinite(h.lastActivityMs) && h.lastActivityMs >= 0
        ? h.lastActivityMs
        : null,
    firstOwnerTurnMs:
      typeof h.firstOwnerTurnMs === "number" && Number.isFinite(h.firstOwnerTurnMs) && h.firstOwnerTurnMs >= 0
        ? h.firstOwnerTurnMs
        : null,
    ...(typeof h.appListening === "boolean" ? { appListening: h.appListening } : {}),
    ...(typeof h.jobsOverdueMs === "number" && Number.isFinite(h.jobsOverdueMs) && h.jobsOverdueMs >= 0
      ? { jobsOverdueMs: h.jobsOverdueMs }
      : {}),
    ...(typeof h.reachable === "boolean" ? { reachable: h.reachable } : {}),
    ...(Array.isArray(h.updateHolds)
      ? { updateHolds: arr(h.updateHolds).map((x) => ({ reason: cleanStr(x?.reason), since: cleanAt(x?.since), until: cleanAt(x?.until) })) }
      : {}),
  };
}

/** Overlay the box's own memory numbers (published every minute by podway-mem-pressure as
 * `user.podway.hostmem`) on Incus's view. Incus counts guest RAM — a memfd — as reclaimable cache, so it
 * showed 81 GB free on a box with 28 GB available (2026-10-01). Stale (>5 min) or bad data is ignored. */
export function withHostMemory(stats: BoxStats, raw: string | undefined, nowMs: number): BoxStats {
  let h: { t?: number; totalMb?: number; availMb?: number; swapTotalMb?: number; swapFreeMb?: number; psi60?: number; load1?: number; cores?: number; arcMb?: number; ksmMb?: number; pods?: Record<string, number> };
  try {
    h = JSON.parse(raw ?? "");
  } catch {
    return stats;
  }
  if (!h.t || !h.totalMb || h.availMb == null || nowMs - h.t * 1000 > 5 * 60_000) return stats;
  const hp = h.pods ?? {};
  return {
    ...stats,
    hostMeasured: true,
    ramTotalMb: h.totalMb,
    ramUsedMb: h.totalMb - h.availMb,
    cacheMb: h.arcMb,
    ksmSavedMb: h.ksmMb,
    ...(h.swapTotalMb != null && h.swapFreeMb != null
      ? { swapTotalMb: h.swapTotalMb, swapUsedMb: Math.max(0, h.swapTotalMb - h.swapFreeMb) }
      : {}),
    ...(typeof h.psi60 === "number" ? { memPressure: h.psi60 } : {}),
    ...(typeof h.load1 === "number" && h.cores ? { loadPerCore: h.load1 / h.cores } : {}),
    pods: stats.pods.map((p) => (hp[p.id] != null ? { ...p, ramUsedMb: hp[p.id] } : p)),
  };
}

const ADDR_TTL_MS = 15_000;

export class IncusProvider implements SandboxProvider {
  constructor(
    private readonly incus: IncusApi,
    private readonly config: IncusConfig,
  ) {}

  private homeVolume(id: string): string {
    return `${id}-home`;
  }

  /** The `home` disk device for an instance. New volumes are BLOCK (native ext4,
   * mounted by podway-home-mount) and take NO path — Incus forbids a path on a
   * block custom volume. LEGACY pods created before the 9p→block switch have a
   * `filesystem` volume, which REQUIRES a path (the 9p share mountpoint); detect
   * that so recreating an old pod (updateImage) still works. */
  /** Guest RAM (box-memory-dedup): a block-home pod gets ANONYMOUS private RAM (`memory-backend-ram`,
   * `merge = "on"`) so KSM can merge pages that are identical across pods, instead of Incus's shared memfd,
   * which KSM cannot touch. NEVER `share = "off"` on the memfd: that kept a second copy of every page and
   * doubled pod memory (2026-09-27). A legacy filesystem home keeps the default backing (its share needs
   * shared memory). Free-page reporting on the balloon (guest-memory-return) returns what the guest frees.
   * raw.qemu.conf only takes effect on a stopped VM, so pods get it on the next create / resize / update. */
  private guestMemoryConfig(home: Record<string, string>): Record<string, string> {
    const balloon = '[device "qemu_balloon"]\nfree-page-reporting = "on"\n';
    const mem0 = '[object "mem0"]\nqom-type = "memory-backend-ram"\nshare = "off"\nmerge = "on"\n\n';
    return { "raw.qemu.conf": home.path ? balloon : mem0 + balloon };
  }

  private async homeDevice(id: string): Promise<Record<string, string>> {
    const vol = await this.incus.getVolume(this.config.pool, this.homeVolume(id));
    const base = { type: "disk", pool: this.config.pool, source: this.homeVolume(id) };
    return vol?.content_type === "filesystem" ? { ...base, path: "/home/dev" } : base;
  }

  /** The root device, sized explicitly. Grow-only: a pod whose root is already bigger (a manual
   * `incus config device override … root size=…`) keeps its size — Incus cannot shrink a block volume
   * and would fail the recreate. Without this an update re-clones root at the profile's 10 GiB. */
  private rootDevice(current?: Record<string, string>): Record<string, string> {
    const want = `${this.config.rootDiskGb ?? 20}GiB`;
    const cur = current?.size;
    const size = cur && incusSizeBytes(cur) > incusSizeBytes(want) ? cur : want;
    return { ...current, type: "disk", path: "/", pool: current?.pool ?? this.config.pool, size };
  }

  async createPod(input: CreatePodInput): Promise<PodInfo> {
    // Per-pod tier (falls back to the box defaults for the legacy path).
    const cpus = input.resources?.cpus ?? this.config.cpus;
    const memoryGb = input.resources?.memoryGb ?? this.config.memoryGb;
    const diskGb = input.resources?.diskGb ?? this.config.homeVolumeGb;
    const stage = (s: string) => { try { input.onStage?.(s); } catch { /* progress is best-effort */ } };

    // Idempotency: instance name == pod id. A retry ADOPTS the existing instance
    // (Incus names are unique) rather than building a second — then falls through
    // to the start + configure steps, which are guarded so a retry that adopts a
    // started-but-unconfigured instance still finishes the job.
    let inst = await this.incus.getInstance(input.id);
    if (!inst) {
      // Home volume first (survives instance recreation — the upgrade flow). Provision the swap
      // reserve ON TOP of the quota so the swapfile doesn't eat the user's advertised disk.
      if (!(await this.incus.getVolume(this.config.pool, this.homeVolume(input.id)))) {
        await this.incus.createVolume(
          this.config.pool,
          this.homeVolume(input.id),
          diskGb + swapReserveGb(memoryGb),
        );
      }
      const home = await this.homeDevice(input.id);
      await this.incus.createInstance({
        name: input.id,
        imageAlias: this.config.imageAlias,
        config: {
          "limits.cpu": String(cpus),
          "limits.memory": `${memoryGb}GiB`,
          // user.* keys are free-form metadata (keepAwake + our configure marker).
          "user.podway.owner": input.owner,
          "user.podway.keep_awake": "false",
          ...this.guestMemoryConfig(home),
        },
        devices: {
          root: this.rootDevice(),
          // Block volume — NO `path` (Incus forbids a path on a block custom
          // volume). It attaches as a raw device; podway-home-mount.service in the
          // guest formats ext4 (first boot) + mounts it at /home/dev before the
          // agent. This replaces the old 9p filesystem share (broken POSIX).
          home,
        },
      });
      await input.onMachineCreated?.(input.id); // machineId == instance name on Incus
      inst = await this.incus.getInstance(input.id);
      if (!inst) throw new ProviderError(`instance ${input.id} vanished after create`, "transient");
    }

    // The VM MUST be running before we inject init files. Incus's file API is
    // served by the in-guest agent, which only runs once the VM is started —
    // pushing to a STOPPED VM silently drops the files (verified on the box
    // 2026-07-21: the pod-spec never landed, so init.sh skipped the kickoff, so
    // the login→REPL respawn was disabled and the session wedged at "Press
    // Enter"). So: start → wait for the guest → push → reload the agent.
    stage("starting");
    if (inst.status !== "Running") await this.incus.setState(input.id, "start");

    // Configure once, idempotently (the marker survives a provision retry that
    // adopts a started-but-unconfigured instance).
    if (inst.config["user.podway.configured"] !== "true") {
      await this.waitGuestReady(input.id);
      // Init files (pod-spec, kickoff, .claude layer, secrets.env) — same builder
      // as Fly, pushed to the RUNNING guest.
      const files = await buildInitFiles({
        id: input.id,
        resolved: input.resolved,
        envDir: input.envDir,
        name: input.name,
        secrets: input.secrets,
        githubRepo: input.githubRepo,
        agents: input.agents,
        agentAuth: input.agentAuth,
        relentlessHold: input.relentlessHold,
        specPatch: input.specPatch,
      });
      // Incus's files API does NOT create parent dirs — a push to a missing dir
      // 404s (e.g. /etc/podway/claude/). Create the unique parents first.
      const dirs = [
        ...new Set(files.map((f) => f.guest_path.replace(/\/[^/]*$/, "")).filter(Boolean)),
      ];
      for (const d of dirs) await this.incus.exec(input.id, ["mkdir", "-p", d]);
      for (const f of files) {
        await this.incus.pushFile(input.id, f.guest_path, Buffer.from(f.raw_value, "base64"));
      }
      // Drop a seed marker written BEFORE this push. init.sh runs once at boot,
      // when the files above don't exist yet; older images then marked the pod
      // "seeded" on that empty pass, so the restart below skipped the .claude layer
      // and the env's skills/rules were silently dead in the pod (found via the
      // byo-project dogfood 2026-07-23 — /codebase-onboarding "not registered").
      // init.sh no longer writes the marker without a spec; this clears it for pods
      // still running the older base image.
      await this.incus
        .exec(input.id, ["rm", "-f", "/home/dev/.podway-seeded"])
        .catch(() => {});
      // Reload the agent so it processes the now-present spec: init.sh writes
      // ~/.podway-kickoff and main.ts re-reads the spec, which is what switches
      // on authedRespawn + the greeter (the login→REPL handoff).
      stage("restarting agent");
      await this.incus.exec(input.id, ["systemctl", "restart", "podway-agent"]);
      await this.incus.patchInstance(input.id, {
        config: { "user.podway.configured": "true" },
      });
      // Wait for the RESTARTED agent to serve /healthz again before returning.
      // Otherwise the pod is "running" (VM up) but its agent is briefly
      // unreachable, so liveStatus demotes it to "waking" — and the later
      // "running" (from: waking) is billed as a wake-from-sleep, so the whole
      // onboarding window shows as SUSPENDED time (seen live 2026-07-21).
      await this.waitAgentReady(input.id);
    }

    log.info("pod_created", { podId: input.id, pool: this.config.pool });
    return this.toPodInfo((await this.incus.getInstance(input.id)) ?? inst);
  }

  /** Poll the pod-agent's /healthz until it serves again (after a restart), so
   * the pod isn't reported "running" with an unreachable agent. Best-effort:
   * returns after the timeout rather than failing the whole provision. */
  private async waitAgentReady(id: string, timeoutMs = 90_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await this.agentReady(id).catch(() => false)) return;
      await new Promise((res) => setTimeout(res, 1500));
    }
    log.warn("pod_agent_not_ready_after_restart", { podId: id });
  }

  /** Poll the in-guest Incus agent until it accepts an exec (⇒ the files API is
   * also ready). Pushing before this lands nothing on a VM. */
  private async waitGuestReady(id: string, timeoutMs = 120_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    let lastErr: unknown;
    while (Date.now() < deadline) {
      try {
        const r = await this.incus.exec(id, ["true"]);
        if (r.exitCode === 0) return;
      } catch (e) {
        lastErr = e; // "Instance agent not usable yet" until the guest agent is up
      }
      await new Promise((res) => setTimeout(res, 2000));
    }
    throw new ProviderError(`pod ${id} guest agent not ready after start`, "transient", lastErr);
  }

  async getPod(id: string): Promise<PodInfo> {
    const inst = await this.incus.getInstance(id);
    if (!inst) {
      return { id, status: "gone", region: this.config.region, endpoint: null, keepAwake: false };
    }
    return this.toPodInfo(inst);
  }

  async listPods(): Promise<PodInfo[]> {
    return (await this.incus.listInstances()).map((i) => this.toPodInfo(i));
  }

  async exec(id: string, command: string[], opts?: { timeoutSecs?: number }): Promise<ExecResult> {
    return this.incus.exec(id, command, opts?.timeoutSecs);
  }

  /** The EXPLICIT user "suspend" verb (never an idle sweep). A PLAIN stop, not
   * stateful: it frees the box's RAM+CPU (so the user can reallocate), the data
   * persists on the separate /home/dev volume, and restore is a cold boot where
   * the agent resumes via `claude --continue` + the greeter nudge. Stateful stop
   * is deliberately NOT used — Incus forbids it alongside a shared-filesystem
   * volume (verified on the box), and network sessions (RC/webhooks) don't
   * survive suspend on any platform anyway, so RAM-freezing buys nothing here. */
  async sleep(id: string): Promise<PodInfo> {
    await this.incus.setState(id, "stop");
    return this.getPod(id);
  }

  async wake(id: string): Promise<PodInfo> {
    await this.incus.setState(id, "start");
    return this.getPod(id);
  }

  async setKeepAwake(id: string, keepAwake: boolean): Promise<PodInfo> {
    await this.incus.patchInstance(id, {
      config: {
        "user.podway.keep_awake": keepAwake ? "true" : "false",
      },
    });
    return this.getPod(id);
  }

  /**
   * Change reserved CPU/RAM and (grow-only) disk with a brief suspend. Incus
   * won't change `limits.*` on a running VM, so: stop → patch limits + grow the
   * home volume → start (if it was running). The disk grow is online on ZFS;
   * callers pass the high-water-mark diskGb (control-plane never shrinks).
   */
  /**
   * Stop a RUNNING pod for maintenance without destroying recent work.
   *
   * `force: true` on an Incus VM is a power cut. The guest never flushes, and ext4
   * delayed allocation then loses the DATA of anything written in the last commit
   * window while keeping its metadata — files come back the right name, the right
   * date, and ZERO BYTES.
   *
   * That is not theoretical: an owner's pod came back from an update with 20 of 23
   * `node_modules/.bin` shims zeroed, timestamped minutes before the update
   * (2026-07-29). A `pnpm install` had just written them. We tell people their
   * files survive an update, so this is the one promise we cannot break.
   *
   * So: sync inside the guest, ask it to shut down properly, and force only if it
   * will not go. A pod that refuses to stop still has to stop — but by then the
   * sync has already made the damage window small.
   */
  private async stopForMaintenance(id: string, why: string): Promise<void> {
    // Best-effort: a wedged guest may not run this, which is exactly why the
    // graceful stop below matters too.
    await this.incus.exec(id, ["sync"]).catch(() => {});
    try {
      await this.incus.setState(id, "stop");
      return;
    } catch (err) {
      log.warn("pod_graceful_stop_failed", { podId: id, why, err: String(err) });
    }
    try {
      await this.incus.setState(id, "stop", { force: true });
    } catch (err) {
      // ALREADY STOPPED IS SUCCESS. This function's contract is "the instance is not running when
      // you return", so an instance that is already down has met it. Rethrowing aborted the caller's
      // update and left the pod OFF: a half-dead instance (its qemu monitor socket gone) failed the
      // graceful stop, was already down by the time we forced it, and threw "The instance is already
      // stopped" — so the update failed and nothing ever started the pod again. The owner's pod sat
      // stopped until someone noticed (life-architect, 2026-09-06).
      const status = await this.incus
        .getInstance(id)
        .then((i) => String(i?.status ?? "").toLowerCase())
        .catch(() => "");
      if (status === "stopped") {
        log.info("pod_stop_already_stopped", { podId: id, why });
        return;
      }
      throw err;
    }
  }

  async resize(id: string, resources: PodResources, onStage?: (stage: string) => void): Promise<PodInfo> {
    const stage = (s: string) => { try { onStage?.(s); } catch { /* progress is best-effort */ } };
    const inst = await this.incus.getInstance(id);
    if (!inst) throw new ProviderError(`pod ${id} not found`, "not_found");
    const wasRunning = inst.status === "Running";

    await this.protectHome(id, "resize");
    if (wasRunning) {
      stage("stopping");
      await this.stopForMaintenance(id, "resize");
    }
    stage("resizing");
    await this.incus.patchInstance(id, {
      config: {
        "limits.cpu": String(resources.cpus),
        "limits.memory": `${resources.memoryGb}GiB`,
        ...this.guestMemoryConfig(await this.homeDevice(id)), // also replaces a leftover mem0 override
      },
    });
    // Grow-only. The swap reserve tracks RAM, so a RAM-DOWN resize computes a smaller target — but
    // this is a BLOCK volume and Incus rejects a shrink, and the existing (larger) volume already
    // fits the now-smaller swapfile. So never resize below the current size.
    const wantGb = resources.diskGb + swapReserveGb(resources.memoryGb);
    const vol = await this.incus.getVolume(this.config.pool, this.homeVolume(id));
    const currentGb = Number.parseInt(vol?.config?.size ?? "", 10) || 0; // "60GiB" -> 60
    await this.incus.resizeVolume(this.config.pool, this.homeVolume(id), Math.max(wantGb, currentGb));
    if (wasRunning) {
      stage("starting");
      await this.incus.setState(id, "start");
      // Done means the agent is back (honest-pod-progress): returning right after `start` let the
      // cockpit leave the progress screen 1.5 min before the pod was usable (2026-11-04).
      stage("waiting for agent");
      await this.waitAgentReady(id);
    }
    log.info("pod_resized", { podId: id, ...resources, wasRunning });
    return this.getPod(id);
  }

  /** Volume snapshot — the archive/backup primitive rides on this. */
  async snapshot(id: string): Promise<{ snapshotId: string }> {
    const snapshotId = `snap-${Date.now()}`;
    await this.incus.snapshotVolume(this.config.pool, this.homeVolume(id), snapshotId);
    return { snapshotId };
  }

  async destroy(id: string): Promise<void> {
    const inst = await this.incus.getInstance(id);
    if (inst) {
      // Force is right HERE and nowhere else: the volume is deleted below, so there
      // is no data left to flush and a graceful stop would only make delete slower.
      if (inst.status === "Running") await this.incus.setState(id, "stop", { force: true });
      await this.incus.deleteInstance(id);
    }
    // Volume last — it holds the user's work.
    if (await this.incus.getVolume(this.config.pool, this.homeVolume(id))) {
      await this.incus.deleteVolume(this.config.pool, this.homeVolume(id));
    }
  }

  /** Suspend-archive step 1: see SandboxProvider.dropMachine. NEVER touches a volume. An Incus custom volume
   * outlives its instance, so the user's data is safe exactly when the home IS a custom volume: both are
   * checked here, right before the delete. */
  async dropMachine(id: string): Promise<boolean> {
    const inst = await this.incus.getInstance(id);
    if (!inst) return Boolean(await this.incus.getVolume(this.config.pool, this.homeVolume(id)));
    const refuse = (why: string) => {
      log.warn("machine_drop_refused", { podId: id, why });
      return false;
    };
    if (inst.status !== "Stopped") return refuse(`the machine is ${inst.status}`);
    const home = inst.devices?.home;
    if (home?.type !== "disk" || home.source !== this.homeVolume(id) || home.pool !== this.config.pool)
      return refuse("the home is not on its own volume");
    if (!(await this.incus.getVolume(this.config.pool, this.homeVolume(id)))) return refuse("no home volume");
    // An extra disk (added by hand) would not be attached to the rebuilt machine.
    const extra = Object.entries(inst.devices).filter(([k, d]) => k !== "home" && d.type === "disk" && d.path !== "/");
    if (extra.length) return refuse(`extra disk ${extra.map(([k]) => k).join(", ")}`);
    // A copy left by an interrupted update: someone has to look first.
    if (await this.incus.getInstance(`${id}-prev`)) return refuse("an update left a second machine");
    // Incus itself refuses to delete a running instance, so a resume that starts it now wins.
    await this.incus.deleteInstance(id);
    log.info("machine_dropped", { podId: id });
    return true;
  }

  async rebuildPod(input: CreatePodInput): Promise<PodInfo> {
    const { id } = input;
    try { input.onStage?.("recreating"); } catch { /* progress is best-effort */ }
    // createPod makes an EMPTY home when there is none; a resume must never do that.
    const home = async () => {
      const v = await this.incus.getVolume(this.config.pool, this.homeVolume(id));
      if (!v) throw new ProviderError(`home volume of ${id} not found; no machine was built`, "not_found");
      return v;
    };
    const vol = await home();
    await this.protectHome(id, "resume");
    // A resize while there was no machine only changed the record: grow the disk now (grow-only).
    if (input.resources) {
      const wantGb = input.resources.diskGb + swapReserveGb(input.resources.memoryGb);
      if (wantGb > (Number.parseInt(vol.config?.size ?? "", 10) || 0))
        await this.incus.resizeVolume(this.config.pool, this.homeVolume(id), wantGb);
    }
    for (let retry = false; ; retry = true) {
      const leftover = await this.incus.getInstance(id);
      try {
        return await this.createPod(input);
      } catch (e) {
        log.error("pod_rebuild_failed", { podId: id, err: e });
        // Back to "suspended, no machine", so the next resume starts clean. Through dropMachine, so its checks
        // (stopped, home on its own volume) hold here too.
        await this.stopForMaintenance(id, "resume").catch(() => undefined);
        await this.dropMachine(id).catch((err) => log.warn("pod_rebuild_cleanup_failed", { podId: id, err: String(err) }));
        // A machine that was already there (a delete still in flight, a crashed build) gets one fresh build.
        if (!leftover || retry) throw e;
        await home(); // the pod may have been deleted meanwhile
      }
    }
  }

  /** Published base images in the incus store (image-manifest prune). */
  async listBaseImages(): Promise<BaseImage[]> {
    return (await this.incus.listImages()).map((i) => ({
      fingerprint: i.fingerprint,
      aliases: (i.aliases ?? []).map((a) => a.name),
      sizeBytes: i.size,
      createdAt: i.created_at,
    }));
  }

  async deleteBaseImage(fingerprint: string): Promise<void> {
    await this.incus.deleteImage(fingerprint);
  }

  /**
   * Upgrade = recreate-keeping-volume (Incus has no in-place image swap like
   * `fly machine update --image`): stop → delete instance (home volume is a
   * separate custom volume, untouched) → create from the new image alias →
   * reattach → start. Same outcome as Fly's flow: ~/work + the Claude login
   * survive; the live conversation ends; `claude --continue` resumes.
   */
  /** Before a risky op on a pod (update, resize): make sure its home volume has the daily snapshot policy,
   * then take a snapshot kept 7 days. A failed snapshot ABORTS the op — "snapshot, then act". */
  private async protectHome(id: string, why: string): Promise<void> {
    const vol = this.homeVolume(id);
    await this.incus.patchVolumeConfig(this.config.pool, vol, { ...HOME_SNAPSHOTS });
    const stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 13);
    try {
      await this.incus.snapshotVolume(this.config.pool, vol, `pre-${why}-${stamp}`, new Date(Date.now() + 7 * 86_400_000));
    } catch (e) {
      throw new ProviderError(`could not snapshot ${vol} before ${why}; nothing was changed: ${(e as Error).message}`, "transient");
    }
    log.info("pod_home_snapshotted", { podId: id, why });
  }

  /** Undo a parked update: give `<id>-prev` its devices (home) back, rename it to `id`, and start it if
   * it was running. Used on a failed swap and to heal a crash that left only `<id>-prev`. */
  private async restorePrev(
    id: string,
    prev: string,
    start: boolean,
    devices?: Record<string, Record<string, string>>,
  ): Promise<void> {
    const cur = await this.incus.getInstance(prev);
    const want = devices ?? { ...(cur?.devices ?? {}), home: await this.homeDevice(id) };
    await this.incus.setDevices(prev, want);
    await this.incus.renameInstance(prev, id);
    if (start) await this.incus.setState(id, "start");
    log.warn("pod_update_restored_prev", { podId: id });
  }

  async updateImage(
    id: string,
    image: string,
    onStage?: UpdateStage,
    opts?: {
      claudeFiles?: { guest_path: string; raw_value: string }[];
      permissions?: unknown;
      name?: string | null;
      /** DB `pods.agentAuth`. Refreshed into the preserved spec — see refreshSpecPermissions. */
      agentAuth?: string | null;
      relentless?: { hold: boolean; wake: boolean; autopick?: boolean; schedule?: unknown; questions?: unknown };
    },
  ): Promise<PodInfo> {
    const stage = (s: string) => { try { onStage?.(s); } catch { /* progress is best-effort */ } };
    const prev = `${id}-prev`;
    // A crash mid-swap can leave ONLY `<id>-prev`. Put it back instead of answering "not found" — the
    // 2026-09-29 outage: podway dev was gone 3.5 h and every retry said "not found".
    if (!(await this.incus.getInstance(id)) && (await this.incus.getInstance(prev))) {
      log.warn("pod_update_restoring_prev", { podId: id });
      await this.restorePrev(id, prev, false);
    }
    const inst = await this.incus.getInstance(id);
    if (!inst) throw new ProviderError(`pod ${id} not found`, "not_found");
    const wasRunning = inst.status === "Running";
    const keepAwake = inst.config["user.podway.keep_awake"] === "true";
    const owner = inst.config["user.podway.owner"] ?? "";
    // Preserve the pod's CURRENT sizing across the recreate — a resized pod must
    // not silently snap back to the box defaults on an image update.
    const cpu = inst.config["limits.cpu"] ?? String(this.config.cpus);
    const memory = inst.config["limits.memory"] ?? `${this.config.memoryGb}GiB`;

    // The `image` param is provider-agnostic and, from the web action, is Fly's
    // PODWAY_BASE_IMAGE (a docker digest) — meaningless to Incus, which caused
    // "Image not provided for instance creation". Incus's image identity is its
    // OWN published alias (config.imageAlias, e.g. "pod-base"), which the box's
    // build-image.sh re-points to the newest build — so recreating from it is
    // exactly "update to latest". Use the caller's value only if it looks like an
    // Incus alias (no docker "/" or ":"), else fall back to our alias.
    const looksLikeIncusAlias = image && !image.includes("/") && !image.includes(":");
    const sourceAlias = looksLikeIncusAlias ? image : this.config.imageAlias;

    // Preserve the pod-spec across the recreate. The fresh root fs wipes
    // /etc/podway/pod-spec.json, and WITHOUT it the new boot's init.sh skips the
    // node_modules bind-mount (the app reinstalls from scratch — slow) AND the
    // permission preset (the agent then asks to run every command). Read it now,
    // while the pod is still up, and re-push it after the recreate. (secrets are
    // re-injected by the control plane; kickoff + ~/.claude live on the volume.)
    const preservedSpec = wasRunning
      ? await this.incus
          .exec(id, ["cat", "/etc/podway/pod-spec.json"])
          .then((r) => (r.exitCode === 0 && r.stdout ? r.stdout : null))
          .catch(() => null)
      : null;

    await this.protectHome(id, "update");
    stage("stopping");
    if (wasRunning) await this.stopForMaintenance(id, "update");
    // Never delete before the new VM runs. Park the old one as `<id>-prev` (home detached — Incus will not
    // attach a block volume to two VMs), build + start the new one, and on ANY failure put the old one
    // back exactly as it was. 2026-09-29: delete-then-create on a broken image left podway dev GONE.
    if (await this.incus.getInstance(prev)) await this.incus.deleteInstance(prev); // stale; `id` is live
    await this.incus.renameInstance(id, prev);
    const { home: _oldHome, ...devicesWithoutHome } = inst.devices ?? {};
    await this.incus.setDevices(prev, devicesWithoutHome);
    stage("recreating");
    const home = await this.homeDevice(id);
    try {
      await this.incus.createInstance({
        name: id,
        imageAlias: sourceAlias,
        config: {
          "limits.cpu": cpu,
          "limits.memory": memory,
          "user.podway.owner": owner,
          "user.podway.keep_awake": keepAwake ? "true" : "false",
          ...this.guestMemoryConfig(home),
        },
        // Same home volume, re-attached. homeDevice() picks block (no path) vs a
        // legacy filesystem volume (path) so recreating an OLD pod still works.
        // Root sized explicitly (grow-only, from the OLD instance's local root device; a profile-inherited
        // root has none, i.e. 10 GiB) so the recreate never resets it to the profile default.
        devices: { root: this.rootDevice(inst.devices?.root), home },
      });
      if (wasRunning) {
        stage("starting");
        await this.incus.setState(id, "start");
      }
    } catch (e) {
      log.error("pod_update_failed_rolling_back", { podId: id, err: e });
      await this.incus.deleteInstance(id).catch(() => undefined); // the half-made VM, if any
      await this.restorePrev(id, prev, wasRunning, inst.devices);
      throw new ProviderError(
        `Update failed; the pod was restored on its previous image. ${(e as Error).message}`,
        "transient",
      );
    }
    await this.incus
      .deleteInstance(prev)
      .catch((e) => log.warn("pod_update_prev_cleanup_failed", { podId: id, err: e }));
    // Suspended pods stay stopped — "applies on next start", same as Fly.
    if (wasRunning) {
      // Re-push the pod-spec and RELOAD the agent so init.sh re-runs with the
      // env config present (mirrors createPod). Without this, the update strips
      // node_modules + permissions. First boot ran init.sh without the spec; the
      // agent restart re-runs it correctly.
      if (preservedSpec) {
        stage("booting");
        await this.waitGuestReady(id);
        await this.incus.exec(id, ["mkdir", "-p", "/etc/podway"]);
        // Refresh the permission preset from the freshly-resolved env before re-pushing:
        // the spec is otherwise preserved verbatim, which FROZE the preset a pod was
        // created with — a preset fix (or a new security deny) never reached it on update
        // (git-push prompt lingered on pre-2026-08-01 pods). Everything else in the spec
        // is preserved. See refreshSpecPermissions.
        const specToPush = refreshSpecPermissions(
          preservedSpec,
          opts?.permissions,
          opts?.name,
          opts?.agentAuth,
          opts?.relentless,
        );
        await this.incus.pushFile(id, "/etc/podway/pod-spec.json", Buffer.from(specToPush, "utf8"));
        // Deliver the CURRENT env .claude layer with the update. The recreate wiped
        // /etc/podway/claude (ephemeral rootfs) and the home volume still carries
        // ~/.podway-seeded, so without this an update NEVER refreshed skills/rules —
        // a skill shipped after pod-creation was unreachable by update (live find,
        // 2026-07-28). Push the fresh layer, clear the marker, and the agent restart
        // below re-runs init.sh, which re-seeds (same mechanism as createPod).
        // Best-effort: a failed layer push must not fail the whole update.
        const claudeFiles = opts?.claudeFiles ?? [];
        if (claudeFiles.length > 0) {
          try {
            const dirs = [
              ...new Set(
                claudeFiles.map((f) => f.guest_path.replace(/\/[^/]*$/, "")).filter(Boolean),
              ),
            ];
            for (const d of dirs) await this.incus.exec(id, ["mkdir", "-p", d]);
            for (const f of claudeFiles) {
              await this.incus.pushFile(id, f.guest_path, Buffer.from(f.raw_value, "base64"));
            }
            await this.incus.exec(id, ["rm", "-f", "/home/dev/.podway-seeded"]);
            log.info("pod_update_claude_layer_pushed", { podId: id, files: claudeFiles.length });
          } catch (e) {
            log.warn("pod_update_claude_layer_failed", { podId: id, err: e });
          }
        }
        stage("restarting agent");
        await this.incus.exec(id, ["systemctl", "restart", "podway-agent"]);
      }
      // The control plane re-injects secrets after this returns; kickoff + ~/.claude
      // survive on the /home/dev volume, so login/RC still work.
      stage("waiting for agent");
      await this.waitAgentReady(id);
    }
    stage("finishing");
    log.info("pod_image_updated", { podId: id, image, sourceAlias, wasRunning });
    return this.getPod(id);
  }

  /** Add an agent to a live pod — POSTs to the pod-agent, which spawns it in a new
   * tmux window. No recreate: the running agent keeps its session. */
  async addAgent(id: string, agent: string): Promise<{ window: number }> {
    const ip = await this.instanceIp(id);
    if (!ip) throw new ProviderError(`pod ${id} has no address (not running?)`, "transient");
    const res = await fetch(`http://${ip}:${this.config.agentPort}/agent/add`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agent }),
      signal: AbortSignal.timeout(30_000),
    });
    if (res.status === 404) {
      throw new ProviderError(
        "This pod needs updating before a second agent can be added — click Update in Settings, then try again.",
        "invalid",
      );
    }
    const body = (await res.json().catch(() => null)) as { window?: number; error?: string } | null;
    if (!res.ok || typeof body?.window !== "number") {
      throw new ProviderError(body?.error ?? "could not add the agent", "transient");
    }
    log.info("pod_agent_added", { podId: id, agent, window: body.window });
    // Persist the add into the POD's spec, not just the DB. The spec is what a
    // recreate preserves and what boot rebuilds windows from — leaving it stale
    // meant an image update silently dropped the added agent (live find, pod
    // "ttt", 2026-07-29: spec said ['codex'], Claude's window vanished on update).
    // Best-effort: the add already succeeded; a spec-patch failure must not fail it.
    try {
      const cur = await this.incus.exec(id, ["cat", "/etc/podway/pod-spec.json"]);
      if (cur.exitCode === 0 && cur.stdout) {
        const spec = JSON.parse(cur.stdout) as { agents?: string[] };
        const agents = Array.isArray(spec.agents) ? spec.agents : [];
        if (!agents.includes(agent)) {
          spec.agents = [...agents, agent];
          await this.incus.pushFile(
            id,
            "/etc/podway/pod-spec.json",
            Buffer.from(JSON.stringify(spec, null, 2), "utf8"),
          );
        }
      }
    } catch (e) {
      log.warn("pod_spec_agent_patch_failed", { podId: id, agent, err: String(e) });
    }
    return { window: body.window };
  }

  /** Merge `patch` into the pod's /etc/podway/pod-spec.json (same cat→splice→push the
   * agent add uses). Best-effort: a suspended/unreachable pod just leaves the DB as the
   * source of truth for the next attempt. */
  async patchPodSpec(id: string, patch: Record<string, unknown>): Promise<void> {
    try {
      const cur = await this.incus.exec(id, ["cat", "/etc/podway/pod-spec.json"]);
      if (cur.exitCode !== 0 || !cur.stdout) return;
      const spec = JSON.parse(cur.stdout) as Record<string, unknown>;
      let changed = false;
      for (const [k, v] of Object.entries(patch)) {
        if (JSON.stringify(spec[k]) !== JSON.stringify(v)) {
          spec[k] = v;
          changed = true;
        }
      }
      if (!changed) return;
      await this.incus.pushFile(
        id,
        "/etc/podway/pod-spec.json",
        Buffer.from(JSON.stringify(spec, null, 2), "utf8"),
      );
      log.info("pod_spec_patched", { podId: id, keys: Object.keys(patch) });
    } catch (e) {
      log.warn("pod_spec_patch_failed", { podId: id, keys: Object.keys(patch), err: String(e) });
    }
  }

  /** App bundle update (fast-ship-loop D4) — see SandboxProvider.applyBundle. The big archives travel from
   * the build box to the pod over the box LAN (`curl` in the pod); only the SHA256SUMS cross the trusted
   * Incus channel, and the pod's apply script refuses anything that does not match them. The bundle's OWN
   * `podway-bundle-apply` runs (taken from its checked core), so an image without the script can take
   * its first bundle. pod-agent restarts (sessions resume with --continue, design D5 option A). */
  async applyBundle(id: string, delivery: BundleDelivery, opts: { waitMs?: number } = {}): Promise<BundleApplyResult> {
    const b = this.config.bundleBaseUrl ? { ...delivery, baseUrl: this.config.bundleBaseUrl } : delivery;
    // Every field reaches a shell or a URL: allow only the shapes the manifest can produce.
    if (!/^[0-9a-f]{16}$/.test(b.id) || !/^[0-9a-f]{64}$/.test(b.coreSha256) || !/^https?:\/\/[\w.:-]+(\/[\w./-]*)?$/.test(b.baseUrl))
      return { ok: false, reason: "refused", detail: "malformed bundle delivery" };
    for (const p of b.parts)
      if (!/^[a-z0-9-]+-[0-9][0-9a-z.-]*$/.test(p.name) || !/^[0-9a-f]{64}$/.test(p.sha256))
        return { ok: false, reason: "refused", detail: `malformed part ${p.name}` };
    const dir = `/var/tmp/podway-bundle/${b.id}`;
    const tool = `${dir}/core/bin/podway-bundle-apply`;
    const base = b.baseUrl.replace(/\/$/, "");
    const fetchTo = (file: string, url: string) =>
      this.incus.exec(id, ["curl", "-fsS", "--retry", "3", "--max-time", "1800", "-o", `${dir}/${file}`, url], 1900);
    // A refusal leaves nothing behind: the staged archives are ~530 MB on the root disk (test:2 kept a refused
    // 0.8.142's until the next attempt, 2026-11-30).
    const refuse = async (detail: string): Promise<BundleApplyResult> => {
      await this.incus.exec(id, ["rm", "-rf", "/var/tmp/podway-bundle"]).catch(() => null);
      return { ok: false, reason: "refused", detail };
    };
    const sums = (files: { sha: string; file: string }[]) =>
      this.incus.pushFile(id, `${dir}/SHA256SUMS`, Buffer.from(files.map((f) => `${f.sha}  ${f.file}\n`).join(""), "utf8"));
    try {
      // Wipe ALL older staging dirs, not just this id's: a run that stopped after the switch left ~260 MB
      // each in /var/tmp/podway-bundle (519 MB on ogo.co.il dev, root disk 89%, 2026-11-26).
      const mk = await this.incus.exec(id, ["sh", "-c", `rm -rf /var/tmp/podway-bundle && mkdir -p ${dir}/parts ${dir}/core`]);
      if (mk.exitCode !== 0) return { ok: false, reason: "unreachable", detail: mk.stderr.slice(0, 200) };
      // 1. The core, checked BEFORE its apply script is trusted.
      const core = { sha: b.coreSha256, file: "core.tar.gz" };
      if ((await fetchTo(core.file, `${base}/${b.id}/core.tar.gz`)).exitCode !== 0)
        return refuse("could not download the bundle core");
      await sums([core]);
      const chk = await this.incus.exec(id, ["sh", "-c", `cd ${dir} && sha256sum --quiet -c SHA256SUMS && tar -xzf core.tar.gz -C core`]);
      if (chk.exitCode !== 0) return refuse("bundle core checksum mismatch");
      // 2. Only the CLI parts the pod does not have yet (a pod-agent-only bundle pushes none).
      const have = new Set((await this.incus.exec(id, [tool, "parts"])).stdout.split("\n").map((l) => l.trim()).filter(Boolean));
      const missing = b.parts.filter((p) => !have.has(p.name));
      for (const p of missing)
        if ((await fetchTo(`parts/${p.name}.tar.gz`, `${base}/parts/${p.name}.tar.gz`)).exitCode !== 0)
          return refuse(`could not download part ${p.name}`);
      await sums([core, ...missing.map((p) => ({ sha: p.sha256, file: `parts/${p.name}.tar.gz` }))]);
      // 3. Switch (refuses on checksum / disk / missing part, changing nothing).
      const inst = await this.incus.exec(id, [tool, "install", dir], 600);
      if (inst.exitCode !== 0) return refuse(inst.stderr.trim().slice(0, 300));
      await this.incus.exec(id, ["podway-refresh"]).catch(() => null); // rules + hooks; older images lack it
      await this.incus.exec(id, ["systemctl", "restart", "podway-agent"]);
      // 4. pod-agent must come back on the new bundle, or the pod goes back to the previous one.
      if (await this.waitForBundle(id, b.id, opts.waitMs ?? 60_000)) {
        await this.incus.exec(id, ["sh", "-c", `${tool} gc; rm -rf ${dir}`]).catch(() => null);
        log.info("bundle_applied", { podId: id, bundle: b.id, pushedParts: missing.length });
        return { ok: true, bundleId: b.id, pushedParts: missing.map((p) => p.name) };
      }
      const back = await this.incus.exec(id, [tool, "rollback"]);
      await this.incus.exec(id, ["systemctl", "restart", "podway-agent"]);
      log.warn("bundle_rolled_back", { podId: id, bundle: b.id, rollbackExit: back.exitCode });
      return back.exitCode === 0
        ? { ok: false, reason: "rolled_back", detail: "pod-agent did not come back on the new bundle; switched back" }
        : { ok: false, reason: "failed", detail: `switch-back failed: ${back.stderr.trim().slice(0, 200)}` };
    } catch (e) {
      log.warn("bundle_apply_failed", { podId: id, bundle: b.id, err: String(e) });
      return { ok: false, reason: "failed", detail: String(e).slice(0, 200) };
    }
  }

  /** Poll /healthz until it reports `bundleId` (true) or `waitMs` runs out (false). */
  private async waitForBundle(id: string, bundleId: string, waitMs: number): Promise<boolean> {
    const until = Date.now() + waitMs;
    for (;;) {
      const h = (await this.fetchHealth(id).catch(() => null)) as { bundleId?: unknown } | null;
      if (h?.bundleId === bundleId) return true;
      if (Date.now() >= until) return false;
      await new Promise((r) => setTimeout(r, Math.min(2000, Math.max(50, waitMs / 20))));
    }
  }

  /** Live config-refresh: deliver the CURRENT env `.claude` layer + refreshed spec permissions into
   * the running instance and re-apply them via `/usr/local/bin/podway-refresh` — WITHOUT recreating the
   * instance or restarting the agent (contrast updateImage, which recreates + `systemctl restart
   * podway-agent`). settings/hooks/permissions + skills reach the live agent via Claude's file watcher
   * / next skill use; CLAUDE.md prose lands at the next compaction. An image that predates the refresh
   * script returns `refreshed:false` + a note (the layer was still delivered). Best-effort: never
   * throws. */
  async refreshConfig(
    id: string,
    opts: { claudeFiles?: { guest_path: string; raw_value: string }[]; permissions?: unknown; relentless?: { hold: boolean; wake: boolean; autopick?: boolean; schedule?: unknown; questions?: unknown } },
  ): Promise<{ refreshed: boolean; note?: string }> {
    try {
      // Refresh the permission preset in the live spec (same freshening as updateImage).
      const cur = await this.incus.exec(id, ["cat", "/etc/podway/pod-spec.json"]);
      if (cur.exitCode === 0 && cur.stdout) {
        const specToPush = refreshSpecPermissions(cur.stdout, opts.permissions, undefined, undefined, opts.relentless);
        if (specToPush !== cur.stdout)
          await this.incus.pushFile(id, "/etc/podway/pod-spec.json", Buffer.from(specToPush, "utf8"));
      }
      // Deliver the current .claude layer (skills/rules/settings source) into /etc/podway/claude.
      const claudeFiles = opts.claudeFiles ?? [];
      if (claudeFiles.length > 0) {
        const dirs = [
          ...new Set(claudeFiles.map((f) => f.guest_path.replace(/\/[^/]*$/, "")).filter(Boolean)),
        ];
        for (const d of dirs) await this.incus.exec(id, ["mkdir", "-p", d]);
        for (const f of claudeFiles)
          await this.incus.pushFile(id, f.guest_path, Buffer.from(f.raw_value, "base64"));
      }
      // Re-apply IN PLACE — re-runs the idempotent refresh blocks, NO agent restart. A pod on an
      // image without the script degrades gracefully: the layer is delivered, apply awaits an update.
      const r = await this.incus.exec(id, ["podway-refresh"]);
      if (r.exitCode !== 0)
        return {
          refreshed: false,
          note: "delivered; this pod's image predates in-place refresh — update it to apply",
        };
      log.info("pod_config_refreshed", { podId: id, files: claudeFiles.length });
      return { refreshed: true };
    } catch (e) {
      log.warn("pod_config_refresh_failed", { podId: id, err: String(e) });
      return { refreshed: false, note: `refresh failed: ${String(e).slice(0, 120)}` };
    }
  }

  async endpoint(id: string): Promise<string> {
    return this.podAddress(id, this.config.agentPort);
  }

  /** Every preview request and WS upgrade lands here, so a fresh Incus state fetch per call was a
   * WireGuard round-trip + a large JSON parse on the gateway's hot path (2026-12-04 CPU profile).
   * A running pod keeps its bridge IP, so a short TTL is safe; a miss/no-address is never cached.
   * Past the TTL a KNOWN IP still answers at once while one refresh per pod runs in the background:
   * on 2026-12-11 every Incus /state call hung 30 s for ~20 min and, because the preview awaited the
   * refresh, every preview and custom domain went dark with it although the pods were fine.
   * ponytail: no invalidation on restart — a changed IP costs one failed request, then the refresh lands. */
  private readonly addrCache = new Map<string, { ip: string; at: number }>();
  private readonly addrRefresh = new Map<string, Promise<string | null>>();
  async podAddress(id: string, port: number): Promise<string> {
    const hit = this.addrCache.get(id);
    if (hit && Date.now() - hit.at < ADDR_TTL_MS) return `http://${hit.ip}:${port}`;
    const refresh = this.refreshAddr(id);
    if (hit) {
      refresh.catch(() => undefined); // keep serving the last known IP; the next call retries
      return `http://${hit.ip}:${port}`;
    }
    const ip = await refresh;
    if (!ip) throw new ProviderError(`pod ${id} has no address (not running?)`, "transient");
    return `http://${ip}:${port}`;
  }

  /** One in-flight state fetch per pod, however many requests are waiting on it. */
  private refreshAddr(id: string): Promise<string | null> {
    let p = this.addrRefresh.get(id);
    if (!p) {
      p = this.instanceIp(id)
        .then((ip) => {
          if (ip) this.addrCache.set(id, { ip, at: Date.now() });
          else this.addrCache.delete(id);
          return ip;
        })
        .finally(() => this.addrRefresh.delete(id));
      this.addrRefresh.set(id, p);
    }
    return p;
  }

  async agentReady(id: string): Promise<boolean> {
    return (await this.fetchHealth(id)) !== null;
  }

  async agentIdleMs(id: string): Promise<number | null> {
    const h = await this.fetchHealth(id);
    return typeof h?.idleMs === "number" ? h.idleMs : null;
  }

  async agentSessionUrl(id: string): Promise<string | null> {
    const h = await this.fetchHealth(id);
    return typeof h?.sessionUrl === "string" ? h.sessionUrl : null;
  }

  async codexRcActive(id: string): Promise<boolean> {
    const h = await this.fetchHealth(id).catch(() => null);
    return (h as { codexRcActive?: boolean } | null)?.codexRcActive === true;
  }

  async sendAgentInput(id: string, agent: string, text: string): Promise<void> {
    const ip = await this.instanceIp(id);
    if (!ip) throw new ProviderError(`pod ${id} has no address (not running?)`, "transient");
    const res = await fetch(`http://${ip}:${this.config.agentPort}/agent/input`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agent, text }),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 404)
      throw new ProviderError(
        "This pod needs updating before the cockpit can sign this agent in — click Update in Settings.",
        "invalid",
      );
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      throw new ProviderError(body?.error || "couldn't send the code to the agent", "transient");
    }
  }

  async podHealth(id: string, opts: { timeoutMs?: number } = {}): Promise<PodHealth> {
    const h = (await this.fetchHealth(id, opts.timeoutMs).catch(() => null)) as Partial<PodHealth> | null;
    // The pod controls this response and it feeds events, dashboards, the alert pager, and
    // the OOM dedup key — sanitize at the boundary (M2). sanitizePodHealth also array-checks.
    return sanitizePodHealth({
      agents: (h?.agents as PodHealth["agents"]) ?? [],
      issues: (h?.issues as PodHealth["issues"]) ?? [],
      repairs: (h?.repairs as PodHealth["repairs"]) ?? [],
      repairGaveUp: (h?.repairGaveUp as string[]) ?? [],
      ooms: (h?.ooms as PodHealth["ooms"]) ?? [],
      agentStatus: h?.agentStatus ?? null,
      codexStatus: h?.codexStatus ?? null,
      agentWaitingFor: h?.agentWaitingFor ?? null,
      agentBackgroundTasks: typeof h?.agentBackgroundTasks === "number" ? h.agentBackgroundTasks : 0,
      memPressurePct: typeof h?.memPressurePct === "number" ? h.memPressurePct : undefined,
      idleMs: h?.idleMs ?? null,
      lastActivityMs: h?.lastActivityMs ?? null,
      firstOwnerTurnMs: h?.firstOwnerTurnMs ?? null,
      appListening: h?.appListening,
      setupProgress: h?.setupProgress ?? null,
      jobsOverdueMs: h?.jobsOverdueMs,
      updateHolds: h?.updateHolds,
      bundleId: h?.bundleId ?? null,
      ...(h?.usage !== undefined ? { usage: h.usage } : {}),
      ...(typeof h?.secretRequests === "number" ? { secretRequests: h.secretRequests } : {}),
      reachable: h != null,
    });
  }

  async runDoctor(id: string, mode: DoctorMode): Promise<DoctorReport> {
    const ip = await this.instanceIp(id);
    if (!ip) throw new ProviderError(`pod ${id} has no address (not running?)`, "transient");
    const res = await fetch(`http://${ip}:${this.config.agentPort}/doctor`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode }),
      signal: AbortSignal.timeout(150_000),
    });
    if (res.status === 404)
      throw new ProviderError("This pod needs updating before doctor can run here.", "invalid");
    const body = (await res.json().catch(() => null)) as (DoctorReport & { error?: string }) | null;
    if (!res.ok || !body || !Array.isArray(body.issues))
      throw new ProviderError(body?.error || "doctor didn't complete", "transient");
    return { checked: body.checked ?? body.issues.length, issues: body.issues };
  }
  async podReport(id: string): Promise<DiagnosticReport> {
    const ip = await this.instanceIp(id);
    if (!ip) throw new ProviderError(`pod ${id} has no address (not running?)`, "transient");
    const res = await fetch(`http://${ip}:${this.config.agentPort}/report`, {
      method: "POST",
      signal: AbortSignal.timeout(90_000),
    });
    if (res.status === 404)
      throw new ProviderError("This pod needs updating before diagnostics can run here.", "invalid");
    const body = (await res.json().catch(() => null)) as (DiagnosticReport & { error?: string }) | null;
    if (!res.ok || !body || !Array.isArray(body.sections))
      throw new ProviderError(body?.error || "diagnostics didn't complete", "transient");
    return { collectedAt: body.collectedAt ?? new Date().toISOString(), sections: body.sections };
  }
  async drainFetchReports(id: string): Promise<FetchReport[]> {
    const ip = await this.instanceIp(id);
    if (!ip) return [];
    const res = await fetch(`http://${ip}:${this.config.agentPort}/fetch-memory`, {
      signal: AbortSignal.timeout(8000),
    }).catch(() => null);
    if (!res?.ok) return [];
    const body = (await res.json().catch(() => null)) as { reports?: FetchReport[] } | null;
    return Array.isArray(body?.reports) ? body.reports : [];
  }

  async pushFetchPlan(id: string, plan: unknown): Promise<void> {
    const ip = await this.instanceIp(id);
    if (!ip) return;
    await fetch(`http://${ip}:${this.config.agentPort}/fetch-memory`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(plan),
      signal: AbortSignal.timeout(8000),
    }).catch(() => undefined);
  }



  async setCodexRc(id: string, on: boolean): Promise<void> {
    const ip = await this.instanceIp(id);
    if (!ip) throw new ProviderError(`pod ${id} has no address (not running?)`, "transient");
    const res = await fetch(`http://${ip}:${this.config.agentPort}/codex/rc`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ on }),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 404)
      throw new ProviderError(
        "This pod needs updating before remote control can be switched here — click Update in Settings.",
        "invalid",
      );
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      throw new ProviderError(body?.error || "couldn't switch remote control", "transient");
    }
  }

  async codexPair(id: string): Promise<CodexPairing> {
    const ip = await this.instanceIp(id);
    if (!ip) throw new ProviderError(`pod ${id} has no address (not running?)`, "transient");
    const res = await fetch(`http://${ip}:${this.config.agentPort}/codex/pair`, {
      method: "POST",
      signal: AbortSignal.timeout(30_000),
    });
    if (res.status === 404) {
      throw new ProviderError(
        "This pod needs updating before it can pair with the Codex app — click Update in Settings, then try again.",
        "invalid",
      );
    }
    const body = (await res.json().catch(() => null)) as
      | (CodexPairing & { error?: string })
      | null;
    // 503 = daemon still coming up (or standalone missing) — transient, let the UI retry.
    if (!res.ok || !body || !body.manualPairingCode) {
      throw new ProviderError(
        body?.error || "Codex pairing isn't ready yet on this pod",
        "transient",
      );
    }
    return {
      manualPairingCode: body.manualPairingCode,
      pairingCode: body.pairingCode || "",
      expiresAt: Number(body.expiresAt) || 0,
      deviceName: body.deviceName || id,
    };
  }


  /**
   * Read the pod's metrics, optionally narrowed to a window.
   *
   * The window is sent as a query param, which pods running an OLDER pod-agent
   * cannot route — they match the path EXACTLY and answer 404. That regressed the
   * Stats tab to "metrics aren't available yet" on every pod that hadn't been
   * updated yet: the data was there, the request just didn't parse. So a 404 with a
   * window falls back to the plain endpoint and narrows the series here. A client
   * must not require the fleet to update before it works again.
   */
  async fetchMetrics(id: string, windowMs?: number): Promise<MetricsSnapshot | null> {
    const ip = await this.instanceIp(id);
    if (!ip) return null;
    const get = async (url: string): Promise<Response | null> => {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 4000);
      try {
        return await fetch(url, { signal: ctrl.signal }).finally(() => clearTimeout(t));
      } catch {
        return null;
      }
    };
    const base = `http://${ip}:${this.config.agentPort}/metrics`;
    let res = await get(windowMs ? `${base}?windowMs=${windowMs}` : base);
    let narrow = false;
    if (windowMs && res && !res.ok) {
      res = await get(base);
      narrow = true; // the old agent gave us everything it has
    }
    if (!res?.ok) return null;
    const snap = (await res.json().catch(() => null)) as MetricsSnapshot | null;
    if (!snap) return null;
    return narrow && windowMs ? narrowSnapshot(snap, windowMs) : snap;
  }

  async previewShot(id: string): Promise<Buffer | null> {
    const ip = await this.instanceIp(id);
    if (!ip) return null;
    const ctrl = new AbortController();
    // A capture can take ~1-3s (Chromium launch + load), so allow more than the /metrics budget.
    const t = setTimeout(() => ctrl.abort(), 12_000);
    try {
      const res = await fetch(`http://${ip}:${this.config.agentPort}/preview-shot`, {
        signal: ctrl.signal,
      });
      if (!res.ok) return null; // 204 (nothing serving) / 5xx → no thumbnail
      return Buffer.from(await res.arrayBuffer());
    } catch {
      return null;
    } finally {
      clearTimeout(t);
    }
  }


  /** Host-level box stats for the backoffice (docs/plans/box-observability-plan.md):
   * CPU/RAM/disk from the Incus API + each instance's live RAM usage. Pod display
   * names are filled by the control plane (this knows only instance ids). */
  async hostHealth(): Promise<{ availMb: number | null; loadPerCore: number | null }> {
    // One GET /1.0: its own latency is the "is incusd slow" signal; the caller times it.
    const raw = (await this.incus.serverConfig())["user.podway.hostmem"];
    const s = withHostMemory({ ramTotalMb: 0, ramUsedMb: 0, pods: [] } as unknown as BoxStats, raw, Date.now());
    return { availMb: s.hostMeasured ? s.ramTotalMb - s.ramUsedMb : null, loadPerCore: s.loadPerCore ?? null };
  }

  async forceRestart(id: string): Promise<void> {
    // A frozen guest cannot sync or shut down; force is the only way out (what ops did by hand, 2026-12-01).
    await this.incus.setState(id, "restart", { force: true });
  }

  async boxStats(): Promise<BoxStats> {
    const MB = 1024 * 1024;
    const unreachable: BoxStats = {
      name: this.config.region,
      region: this.config.region,
      reachable: false,
      cpuCores: 0,
      ramUsedMb: 0,
      ramTotalMb: 0,
      diskUsedMb: 0,
      diskTotalMb: 0,
      pods: [],
    };
    try {
      const [res, pool, instances, server] = await Promise.all([
        this.incus.hostResources(),
        this.incus.poolResources(this.config.pool),
        this.incus.listInstances(),
        Promise.resolve()
          .then(() => this.incus.serverConfig())
          .catch(() => ({}) as Record<string, string>),
      ]);
      const pods: BoxPod[] = await Promise.all(
        instances.map(async (inst) => {
          const memGb = Number((inst.config["limits.memory"] ?? "").replace(/GiB?$/i, "")) || 4;
          const st = await this.incus.instanceState(inst.name).catch(() => null);
          return {
            id: inst.name,
            name: null,
            size: memGb >= 16 ? "l" : memGb >= 8 ? "m" : "s",
            slots: Math.max(1, Math.round(memGb / 4)),
            status: mapStatus(inst.status),
            ramUsedMb: st?.memory?.usage != null ? Math.round(st.memory.usage / MB) : null,
            memoryGb: memGb,
            startedAt: inst.status === "Running" ? (inst.last_used_at ?? null) : null,
          };
        }),
      );
      return withHostMemory(
        {
          name: this.config.region,
          region: this.config.region,
          reachable: true,
          cpuCores: res.cpu?.total ?? 0,
          ramUsedMb: Math.round((res.memory?.used ?? 0) / MB),
          ramTotalMb: Math.round((res.memory?.total ?? 0) / MB),
          diskUsedMb: Math.round((pool.space?.used ?? 0) / MB),
          diskTotalMb: Math.round((pool.space?.total ?? 0) / MB),
          pods,
        },
        server["user.podway.hostmem"],
        Date.now(),
      );
    } catch {
      return unreachable;
    }
  }

  async agentStatus(id: string): Promise<string | null> {
    const h = await this.fetchHealth(id);
    return typeof h?.agentStatus === "string" ? h.agentStatus : null;
  }

  async githubStatus(id: string): Promise<{ connected: boolean; login: string | null; workRepo?: string | null }> {
    const ip = await this.instanceIp(id);
    if (!ip) return { connected: false, login: null };
    try {
      const res = await fetch(`http://${ip}:${this.config.agentPort}/gh/status`, {
        signal: AbortSignal.timeout(8000),
      });
      return res.ok
        ? ((await res.json()) as { connected: boolean; login: string | null; workRepo?: string | null })
        : { connected: false, login: null };
    } catch {
      return { connected: false, login: null };
    }
  }

  async secretRequests(id: string): Promise<{ key: string; description: string; at: string }[]> {
    const ip = await this.instanceIp(id);
    if (!ip) return [];
    try {
      const res = await fetch(`http://${ip}:${this.config.agentPort}/secret-requests`, {
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return [];
      const body = (await res.json()) as { requests?: { key: string; description: string; at: string }[] };
      return Array.isArray(body.requests) ? body.requests : [];
    } catch {
      return [];
    }
  }

  async removeSecretRequest(id: string, key: string): Promise<void> {
    const ip = await this.instanceIp(id);
    if (!ip) throw new ProviderError(`pod ${id} has no address (not running?)`, "transient");
    const res = await fetch(
      `http://${ip}:${this.config.agentPort}/secret-request/${encodeURIComponent(key)}`,
      { method: "DELETE", signal: AbortSignal.timeout(8000) },
    );
    // 404 = pod-agent predates the DELETE route; the request stays until the pod is updated.
    if (res.status === 404) {
      throw new ProviderError(
        "This pod needs updating before a secret request can be dismissed — click Update in Settings, then try again.",
        "invalid",
      );
    }
    if (!res.ok) throw new ProviderError("dismissing the secret request failed on the pod", "transient");
  }

  async clearGithubToken(id: string): Promise<void> {
    const ip = await this.instanceIp(id);
    if (!ip) throw new ProviderError(`pod ${id} has no address (not running?)`, "transient");
    const res = await fetch(`http://${ip}:${this.config.agentPort}/gh/token`, {
      method: "DELETE",
      signal: AbortSignal.timeout(30_000),
    });
    // 404 = pod-agent predates the route; the pod keeps its login until updated.
    if (res.status === 404) {
      throw new ProviderError(
        "This pod needs updating before it can disconnect from GitHub — click Update in Settings, then try again.",
        "invalid",
      );
    }
    if (!res.ok) throw new ProviderError("GitHub disconnect failed on the pod", "invalid");
  }

  async setGithubToken(id: string, token: string): Promise<{ login: string }> {
    const ip = await this.instanceIp(id);
    if (!ip) throw new ProviderError(`pod ${id} has no address (not running?)`, "transient");
    const res = await fetch(`http://${ip}:${this.config.agentPort}/gh/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
      signal: AbortSignal.timeout(30_000),
    });
    // 404 = the pod-agent predates the /gh/token route: the OAuth flow worked,
    // the pod just can't accept the token yet. Tell the user how to fix it.
    if (res.status === 404) {
      throw new ProviderError(
        "This pod needs updating before it can connect to GitHub — click Update in Settings, then try again.",
        "invalid",
      );
    }
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; login?: string; error?: string };
    if (!res.ok || !data.ok || !data.login) {
      throw new ProviderError(data.error || "GitHub login failed on the pod", "invalid");
    }
    return { login: data.login };
  }

  async listRepos(id: string): Promise<GithubRepo[]> {
    const ip = await this.instanceIp(id);
    if (!ip) throw new ProviderError(`pod ${id} has no address (not running?)`, "transient");
    const res = await fetch(`http://${ip}:${this.config.agentPort}/gh/repos`, {
      signal: AbortSignal.timeout(30_000),
    });
    if (res.status === 404) {
      throw new ProviderError("This pod needs updating before it can list your repos.", "invalid");
    }
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; repos?: GithubRepo[]; error?: string };
    if (!res.ok || !data.ok || !Array.isArray(data.repos)) {
      throw new ProviderError(data.error || "Couldn't list repos on the pod", "invalid");
    }
    return data.repos;
  }

  async cloneRepo(id: string, repo: string, force = false): Promise<CloneResult> {
    const ip = await this.instanceIp(id);
    if (!ip) throw new ProviderError(`pod ${id} has no address (not running?)`, "transient");
    const res = await fetch(`http://${ip}:${this.config.agentPort}/gh/clone`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repo, force }),
      signal: AbortSignal.timeout(180_000),
    });
    if (res.status === 404) {
      throw new ProviderError("This pod needs updating before it can clone a repo.", "invalid");
    }
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      dest?: string;
      reason?: "not-empty" | "invalid";
      error?: string;
    };
    if (res.ok && data.ok && data.dest) return { ok: true, dest: data.dest };
    if ((res.status === 409 || res.status === 400) && data.reason) return { ok: false, reason: data.reason };
    throw new ProviderError(data.error || "Clone failed on the pod", "invalid");
  }

  async injectSecrets(id: string, secrets: Record<string, string>): Promise<void> {
    // Same contract as Fly: replace /etc/podway/secrets.env on the running pod.
    await this.incus.pushFile(
      id,
      "/etc/podway/secrets.env",
      Buffer.from(toEnvFile(secrets), "utf8"),
      "0600",
      1000,
      1000,
    );
  }

  // --- internals ---

  private toPodInfo(inst: IncusInstance): PodInfo {
    return {
      id: inst.name,
      status: mapStatus(inst.status),
      region: this.config.region,
      endpoint: null, // resolved lazily via endpoint(); needs the state call
      keepAwake: inst.config["user.podway.keep_awake"] === "true",
      machineId: inst.name, // one instance per pod, named by pod id
      imageDigest: this.config.imageDigest,
    };
  }

  async usageCounters(id: string): Promise<{ cpuNs: number; txBytes: number } | null> {
    const st = await this.incus.instanceState(id, 5_000).catch(() => null);
    const cpuNs = st?.cpu?.usage;
    if (!st || typeof cpuNs !== "number") return null;
    // The guest's uplink NIC(s) only — skip loopback and the in-guest Docker bridges (docker0 / veth* /
    // br-*), whose traffic is the app's own containers talking to each other. ponytail: VM network
    // counters come from the in-guest incus-agent (a root user could hide them); CPU time above is
    // host-measured and cannot be faked. Upgrade path: read the host tap's counters on the box.
    const txBytes = Object.entries(st.network ?? {})
      .filter(([nic]) => !VIRTUAL_IFACE.test(nic))
      .reduce((sum, [, n]) => sum + (n.counters?.bytes_sent ?? 0), 0);
    return { cpuNs, txBytes };
  }

  /** The VM's bridge IPv4 (reachable from the gateway over WireGuard). */
  private async instanceIp(id: string, timeoutMs?: number): Promise<string | null> {
    const state = await this.incus.instanceState(id, timeoutMs);
    return state?.network ? pickPrimaryIpv4(state.network) : null;
  }

  private async fetchHealth(id: string, timeoutMs?: number): Promise<{
    idleMs?: number;
    lastActivityMs?: number;
    sessionUrl?: string;
    agentStatus?: string;
    codexStatus?: string;
  } | null> {
    const ip = await this.instanceIp(id, timeoutMs);
    if (!ip) return null;
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), Math.min(timeoutMs ?? 3000, 3000));
    try {
      const res = await fetch(`http://${ip}:${this.config.agentPort}/healthz`, {
        signal: ctrl.signal,
      }).finally(() => clearTimeout(t));
      if (!res.ok) return null;
      return (await res.json()) as {
        idleMs?: number;
        lastActivityMs?: number;
        sessionUrl?: string;
        agentStatus?: string;
      };
    } catch {
      return null;
    }
  }
}
