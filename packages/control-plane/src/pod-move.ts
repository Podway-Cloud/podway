/**
 * Pod move between Incus boxes (multi-box-us D8b, phase 6). Admin-only, driven from an operator machine by
 * `scripts/incus/move-pod.sh`, never by the web app: every command runs ON THE SOURCE BOX (box 1) as `builder`,
 * which reaches the target box as `builder@<host>` over SSH (both have passwordless sudo).
 *
 * Transfer = raw ZFS, not Incus migration: Incus 6.0.0's `--refresh` re-sends the whole disk, so the stop
 * would cost a full copy. Instead: snapshot `@move-pre` of the instance's datasets (config fs, root zvol, every
 * custom volume) while the pod runs → full `zfs send -c -p` piped over SSH, one stream per dataset in
 * parallel → mark the row `updating` with maintenanceKind "move" (cockpit full-page state; reconcile,
 * hung-update recovery, night update and wake keep out) → stop → `@move-<ms>` → incremental `zfs send -i`
 * (only what changed) → `incus admin recover` on the target registers the instance and its volumes from the
 * instance's own backup.yaml (same name, config, MAC, limits) → provider = target → start + health check →
 * rename the source `<id>-moved-<yyyymmdd>` (kept, stopped) → clear flags. A failure before the target is
 * healthy puts the pod back on the source. `rollbackMove` does the same later; `cleanupMove` deletes the kept
 * source after MOVE_KEEP_DAYS.
 *
 * The gateway needs nothing: it resolves `providerForPod` from the row on every request and each box's
 * provider caches IPs only for its own pods, so the next request after the provider flip goes to the new IP.
 */
import type { PodStore } from "./store.js";

/** Box 1's provider name — the only source for now (ponytail: box 1 → other boxes only; moving back needs a
 * key on the target that box 1 trusts, add when needed). */
export const MOVE_SOURCE_PROVIDER = "incus";
export const MOVE_KEEP_DAYS = 3;
const POOL = "podbay";
const PRE = "move-pre";
/** Pre-syncs land under `podbay/movein/…` on the target, where `incus admin recover` does not look: with several
 * pods pre-synced at once, recover would otherwise see (and want to import) all of them. The move renames its
 * own datasets into place right before recover. */
const staged = (d: string) => d.replace(`${POOL}/`, `${POOL}/movein/`);
const SAFE = /^[a-z0-9][a-z0-9-]{0,62}$/;

export interface MoveTarget {
  /** Box id (`phx`), as in boxes.txt and PODWAY_INCUS_BOXES. */
  id: string;
  /** Host the source box SSHes to (`builder@<host>`). */
  host: string;
}

export interface MoveDeps {
  /** Run a bash script on the source box; resolves stdout, rejects on a non-zero exit. */
  sh(script: string): Promise<string>;
  store: Pick<PodStore, "get" | "update">;
  log(line: string): void;
  now?: () => Date;
  /** Health check of the pod on the target: `pod-clone.sh check <id>` there (prints AGENT=… APP=… BIN=…). */
  check(podId: string): Promise<string>;
  /** SSH key on the source box for the target (default ~/.ssh/id_<id>_copy). */
  sshKey?: string;
}

export interface MovePlan {
  podId: string;
  target: MoveTarget;
  targetProvider: string;
  status: string;
  running: boolean;
  volumes: string[];
  /** ZFS datasets that make up the pod (instance fs + root zvol + custom volumes). */
  datasets: string[];
  /** An earlier pre-sync left `@move-pre` on the target: only the incremental send remains. */
  presynced: boolean;
  /** Datasets already on the target with `@move-pre` (an interrupted pre-sync): the full send skips them. */
  done: string[];
  /** Referenced bytes of all datasets (compressed, ≈ what `zfs send -c` sends), for the time estimate. */
  bytes: number;
  steps: string[];
}

export class MoveError extends Error {}

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const stamp = (d: Date) => d.toISOString().slice(0, 10).replace(/-/g, "");
function safe(name: string, what: string): string {
  if (!SAFE.test(name)) throw new MoveError(`bad ${what}: ${name}`);
  return name;
}
/** A command on the target box, from the source box. Its stdin is /dev/null unless it is a pipe's sink: these
 * scripts reach box 1 on `bash -s` stdin, so an ssh that reads stdin swallows the REST OF THE SCRIPT and bash
 * exits 0 having run nothing after it (2026-12-14: three moves skipped their final send and registered the
 * pre-sync state; rolled back). */
function on(deps: MoveDeps, t: MoveTarget, cmd: string, pipeSink = false): string {
  return `ssh -i ${deps.sshKey ?? `$HOME/.ssh/id_${t.id}_copy`} -o BatchMode=yes ${q(`builder@${t.host}`)} ${q(cmd)}${pipeSink ? "" : " </dev/null"}`;
}

interface Inst {
  name: string;
  status: string;
  config: Record<string, string>;
  devices: Record<string, Record<string, string>>;
}

async function query<T>(deps: MoveDeps, path: string, t?: MoveTarget): Promise<T | null> {
  const cmd = `incus query ${q(path)} </dev/null 2>/dev/null || true`;
  const out = await deps.sh(t ? on(deps, t, cmd) : cmd);
  return out.trim() ? (JSON.parse(out) as T) : null;
}

/** Custom volumes the instance uses (home, docker, …): disk devices with a pool + source, not the root. */
function volumesOf(inst: Inst): string[] {
  const vols: string[] = [];
  for (const d of Object.values(inst.devices ?? {})) {
    if (d.type !== "disk" || d.path === "/" || !d.source || !d.pool) continue;
    if (d.pool !== POOL) throw new MoveError(`volume ${d.source} is on pool ${d.pool}, not ${POOL}`);
    vols.push(safe(d.source, "volume"));
  }
  return vols;
}

/** Read-only: what a move of this pod would do. */
export async function planMove(deps: MoveDeps, podId: string, target: MoveTarget): Promise<MovePlan> {
  safe(podId, "pod id");
  safe(target.id, "box id");
  const rec = await deps.store.get(podId);
  if (!rec) throw new MoveError(`no pod ${podId}`);
  if (rec.provider !== MOVE_SOURCE_PROVIDER) throw new MoveError(`${podId} is on ${rec.provider}, not box 1`);
  if (rec.updatingSince || rec.maintenanceKind) throw new MoveError(`${podId} is in maintenance (${rec.maintenanceKind ?? rec.updateStage})`);
  if (rec.status !== "running" && rec.status !== "suspended") throw new MoveError(`${podId} is ${rec.status}`);
  const src = await query<Inst>(deps, `/1.0/instances/${podId}`);
  if (!src) throw new MoveError(`no instance ${podId} on box 1${rec.machineDroppedAt ? " (suspended, its machine was removed): resume it first" : ""}`);
  const volumes = volumesOf(src);
  const datasets = [
    `${POOL}/virtual-machines/${podId}`,
    `${POOL}/virtual-machines/${podId}.block`,
    ...volumes.map((v) => `${POOL}/custom/default_${v}`),
  ];
  // `used` would count the image the root is cloned from; `referenced` is what a send carries.
  const sizes = await deps.sh(`sudo zfs get -Hp -o value referenced ${datasets.join(" ")}`);
  const bytes = sizes.split("\n").reduce((a, l) => a + (Number(l) || 0), 0);
  if (await query<Inst>(deps, `/1.0/instances/${podId}`, target))
    throw new MoveError(`${podId} already exists on ${target.id} (an earlier move or rollback left it: delete it there first)`);
  const there = (await deps.sh(on(deps, target, `sudo zfs list -H -t all -o name -r ${POOL} 2>/dev/null || true`))).split("\n");
  const has = (n: string) => there.includes(n);
  const presynced = datasets.every((d) => has(`${staged(d)}@${PRE}`));
  const stray = datasets.filter((d) => has(d) || (has(staged(d)) && !has(`${staged(d)}@${PRE}`)));
  if (stray.length) throw new MoveError(`${stray.join(", ")} already on ${target.id} (not a finished pre-sync)`);
  const running = src.status === "Running";
  return {
    podId,
    target,
    targetProvider: `incus-${target.id}`,
    status: rec.status,
    running,
    volumes,
    datasets,
    presynced,
    done: datasets.filter((d) => has(`${staged(d)}@${PRE}`)),
    bytes,
    steps: [
      presynced
        ? `pre-sync already on ${target.id} (@${PRE})`
        : `pre-sync (pod ${running ? "running" : "stopped"}): @${PRE} + full zfs send of ${datasets.length} datasets → ${target.id}, in parallel`,
      `mark ${podId} updating (move)`,
      ...(running ? [`stop ${podId} on box 1`] : []),
      `@move-<ms> + incremental zfs send → ${target.id}; incus admin recover there`,
      `pods.provider = incus-${target.id}`,
      ...(running ? [`start on ${target.id}; check pod-agent /healthz + app`] : []),
      `rename box-1 source → ${podId}-moved-<date> (stopped, kept ${MOVE_KEEP_DAYS} d)`,
      "clear maintenance flags",
    ],
  };
}

/** One send stream per dataset, all at once (a single TCP stream over the 140 ms link tops out ≈ 5 MB/s). */
function sendScript(deps: MoveDeps, p: MovePlan, snap: string, from?: string): string {
  // A re-run full pre-sync keeps what an interrupted one already landed (it already has @move-pre).
  const todo = from ? p.datasets : p.datasets.filter((d) => !p.done.includes(d));
  const recv = (d: string) => on(deps, p.target, `sudo zfs recv -u ${from ? "-F " : ""}${staged(d)}`, true);
  return [
    "set -o pipefail",
    on(deps, p.target, `for d in ${POOL}/movein ${POOL}/movein/virtual-machines ${POOL}/movein/custom; do sudo zfs list -H $d >/dev/null 2>&1 || sudo zfs create -o mountpoint=none -o canmount=off $d; done`) + " || exit 1",
    `sudo zfs snapshot ${todo.map((d) => `${d}@${snap}`).join(" ")}`,
    "pids=",
    ...todo.map((d) => `{ sudo zfs send -c -p ${from ? `-i @${from} ` : ""}${d}@${snap} | ${recv(d)}; } & pids="$pids $!"`),
    "rc=0; for x in $pids; do wait $x || rc=1; done; exit $rc",
  ].join("\n");
}

/** `incus admin recover` on the target, refusing if it would import anything but this pod's volumes. */
function recoverScript(p: MovePlan): string {
  const ours = [p.podId, ...p.volumes].map((n) => `"${n}"`);
  return [
    "set -e",
    // Dry pass (answer no to the import) to read what it found.
    `found=$(printf 'no\\nyes\\nno\\n' | incus admin recover 2>&1 | grep '^ - ' | grep -v 'EXISTING\\|backend=' || true)`,
    `extra=$(printf '%s\\n' "$found" | grep -v ${ours.map((o) => `-e ${q(o)}`).join(" ")} | grep . || true)`,
    `[ -z "$extra" ] || { echo "refusing recover, unexpected volumes: $extra" >&2; exit 1; }`,
    "printf 'no\\nyes\\nyes\\n' | incus admin recover >/dev/null",
    `incus query /1.0/instances/${p.podId} >/dev/null`,
  ].join("\n");
}

/** Pre-sync only (`--presync-only`): the full send while the pod keeps running, hours before the quiet-hour move,
 * which then only sends the increment. Touches neither the row nor the pod. */
export async function presyncMove(deps: MoveDeps, p: MovePlan): Promise<number> {
  if (p.presynced) return 0;
  const t0 = (deps.now ?? (() => new Date()))().getTime();
  deps.log(`pre-sync ${p.podId} → ${p.target.id} (${(p.bytes / 1e9).toFixed(1)} GB)`);
  await deps.sh(sendScript(deps, p, PRE));
  return (deps.now ?? (() => new Date()))().getTime() - t0;
}

const clearFlags = { updatingSince: null, updateStage: null, maintenanceKind: null } as const;

/** Move one pod. Returns the downtime in ms (stop → healthy; 0 for a stopped pod). */
export async function movePod(deps: MoveDeps, p: MovePlan): Promise<{ downtimeMs: number; presyncMs: number }> {
  const now = deps.now ?? (() => new Date());
  const id = p.podId;
  const presyncMs = await presyncMove(deps, p);
  deps.log(`pre-sync done in ${Math.round(presyncMs / 1000)} s`);

  await deps.store.update(id, { updatingSince: now().toISOString(), updateStage: "moving", maintenanceKind: "move" });
  const down = now().getTime();
  let flipped = false;
  try {
    if (p.running) {
      deps.log(`stop ${id}`);
      await deps.sh(`incus stop ${id} --timeout 90 </dev/null || incus stop ${id} --force </dev/null`);
    }
    deps.log("incremental send");
    const fin = `move-${now().getTime()}`;
    await deps.sh(sendScript(deps, p, fin, PRE));
    deps.log(`recover on ${p.target.id}`);
    await deps.sh(on(deps, p.target, [
          "set -e",
          // Proof the final send landed: every dataset holds the final snapshot, or nothing is registered.
          ...p.datasets.map((d) => `sudo zfs list -H -o name ${staged(d)}@${fin} >/dev/null`),
          ...p.datasets.map((d) => `sudo zfs rename ${staged(d)} ${d}`),
          recoverScript(p),
        ].join("\n")));

    await deps.store.update(id, { provider: p.targetProvider });
    flipped = true;
    if (p.running) {
      deps.log(`start ${id} on ${p.target.id}`);
      await deps.sh(on(deps, p.target, `incus start ${id} </dev/null`));
      const health = await deps.check(id);
      deps.log(`health: ${health.trim()}`);
      if (!/AGENT=ok/.test(health) || /APP=fail/.test(health)) throw new MoveError(`not healthy on ${p.target.id}: ${health.trim()}`);
    }
  } catch (e) {
    deps.log(`move failed: ${(e as Error).message} — putting ${id} back on box 1`);
    await restoreSource(deps, p, flipped).catch((re) => deps.log(`ROLLBACK FAILED: ${(re as Error).message}`));
    throw e;
  }
  const downtimeMs = p.running ? now().getTime() - down : 0;
  const moved = `${id}-moved-${stamp(now())}`;
  await deps.sh(
    [
      "set -e",
      `incus rename ${id} ${moved} </dev/null`,
      `incus config set ${moved} boot.autostart=false user.podway.moved_to=${p.target.id} user.podway.moved_at=${now().toISOString()} </dev/null`,
    ].join("\n"),
  );
  await deps.store.update(id, { ...clearFlags });
  deps.log(`moved ${id} → ${p.target.id}; source kept as ${moved}; downtime ${Math.round(downtimeMs / 1000)} s`);
  return { downtimeMs, presyncMs };
}

/** Put the pod back on box 1: stop the target copy, provider back, start the source if the pod was running. */
async function restoreSource(deps: MoveDeps, p: MovePlan, flipped: boolean): Promise<void> {
  if (flipped) {
    await deps.sh(on(deps, p.target, `incus stop ${p.podId} --force </dev/null 2>/dev/null || true`));
    await deps.store.update(p.podId, { provider: MOVE_SOURCE_PROVIDER });
  }
  if (p.running) await deps.sh(`incus start ${p.podId} </dev/null`);
  await deps.store.update(p.podId, { ...clearFlags });
}

/** Undo a finished move while the source is still kept: the copy on the target is stopped (left in place; delete
 * it there before moving again), the source renamed back and started if the pod was running. Writes made on
 * the target since the move are NOT carried back. */
export async function rollbackMove(deps: MoveDeps, podId: string, target: MoveTarget): Promise<void> {
  safe(podId, "pod id");
  const rec = await deps.store.get(podId);
  if (!rec) throw new MoveError(`no pod ${podId}`);
  if (rec.provider !== `incus-${target.id}`) throw new MoveError(`${podId} is on ${rec.provider}, not incus-${target.id}`);
  const kept = await keptSource(deps, podId);
  const there = await query<Inst>(deps, `/1.0/instances/${podId}`, target);
  const running = there?.status === "Running";
  const now = deps.now ?? (() => new Date());
  await deps.store.update(podId, { updatingSince: now().toISOString(), updateStage: "moving", maintenanceKind: "move" });
  try {
    if (there) await deps.sh(on(deps, target, `incus stop ${podId} --timeout 90 </dev/null || incus stop ${podId} --force </dev/null || true`));
    await deps.sh(`set -e\nincus rename ${kept} ${podId} </dev/null\nincus config unset ${podId} user.podway.moved_to </dev/null`);
    await deps.store.update(podId, { provider: MOVE_SOURCE_PROVIDER });
    if (running) await deps.sh(`incus start ${podId} </dev/null`);
  } finally {
    await deps.store.update(podId, { ...clearFlags });
  }
  deps.log(`rolled back ${podId} to box 1 (${running ? "started" : "left stopped"}); the copy on ${target.id} is stopped`);
}

async function keptSource(deps: MoveDeps, podId: string): Promise<string> {
  const names = (await deps.sh(`incus list -f csv -c n </dev/null`)).split("\n").map((s) => s.trim());
  const kept = names.filter((n) => n.startsWith(`${podId}-moved-`)).sort().pop();
  if (!kept) throw new MoveError(`no kept source ${podId}-moved-* on box 1`);
  return kept;
}

/** Delete the kept source on box 1 (instance + its custom volumes) and the move snapshots on the target.
 * Refuses until the pod has run on the target MOVE_KEEP_DAYS, unless `force`. */
export async function cleanupMove(deps: MoveDeps, podId: string, target: MoveTarget, force = false): Promise<void> {
  safe(podId, "pod id");
  const rec = await deps.store.get(podId);
  if (!rec) throw new MoveError(`no pod ${podId}`);
  if (rec.provider !== `incus-${target.id}` || rec.maintenanceKind) throw new MoveError(`${podId} is not settled on ${target.id}`);
  const kept = await keptSource(deps, podId);
  const inst = await query<Inst>(deps, `/1.0/instances/${kept}`);
  if (!inst || inst.config["user.podway.moved_to"] !== target.id) throw new MoveError(`${kept} is not a move source for ${target.id}`);
  if (inst.status !== "Stopped") throw new MoveError(`${kept} is ${inst.status}`);
  const at = Date.parse(inst.config["user.podway.moved_at"] ?? "");
  const now = (deps.now ?? (() => new Date()))().getTime();
  if (!force && !(now - at >= MOVE_KEEP_DAYS * 86_400_000))
    throw new MoveError(`${kept} was moved less than ${MOVE_KEEP_DAYS} days ago (pass --force to delete now)`);
  const volumes = volumesOf(inst);
  await deps.sh(
    ["set -e", `incus delete ${kept} </dev/null`, ...volumes.map((v) => `incus storage volume delete ${POOL} ${v} </dev/null`)].join("\n"),
  );
  // The target's move snapshots only served the incremental send.
  const ds = [`${POOL}/virtual-machines/${podId}`, `${POOL}/virtual-machines/${podId}.block`, ...volumes.map((v) => `${POOL}/custom/default_${v}`)];
  await deps.sh(
    on(deps, target, `for s in $(sudo zfs list -H -t snapshot -o name ${ds.join(" ")} | grep '@move-'); do sudo zfs destroy "$s"; done`),
  );
  deps.log(`deleted ${kept} and its volumes (${volumes.join(", ")}) on box 1; move snapshots gone on ${target.id}`);
}
