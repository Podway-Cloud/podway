import { chownSync, lchownSync, lstatSync, mkdirSync, readdirSync } from "node:fs";
import path from "node:path";

// The pod-agent runs as ROOT but everything under ~/.podway belongs to the pod user: a plain
// mkdirSync({recursive}) as root left ~/.podway/jobs root-owned, and every `podway job start` (run as dev)
// then died on Permission denied writing ~/.podway/jobs/current (emailprices.com, 2026-11-23).

/** `mkdir -p dir`, then chown every directory it CREATED (not pre-existing ones) to uid:gid. */
export function mkdirOwned(dir: string, uid?: number, gid?: number): void {
  const first = mkdirSync(dir, { recursive: true });
  if (first === undefined || uid === undefined) return;
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    try {
      chownSync(d, uid, gid ?? uid);
    } catch {
      /* best-effort */
    }
    if (d === first || d === path.dirname(d)) break;
  }
}

/**
 * Self-heal at boot: chown everything under `root` that is not uid:gid (root-owned leftovers from older
 * pod-agents). Symlinks are chowned themselves, never followed. Returns how many entries it fixed.
 */
export function healOwnership(root: string, uid: number, gid: number): number {
  let fixed = 0;
  const walk = (p: string, top: boolean): void => {
    let st;
    try {
      st = lstatSync(p);
    } catch {
      return;
    }
    if (st.uid !== uid || st.gid !== gid) {
      try {
        lchownSync(p, uid, gid);
        fixed++;
      } catch {
        /* best-effort */
      }
    }
    if (!st.isDirectory()) return;
    let entries: string[] = [];
    try {
      entries = readdirSync(p);
    } catch {
      return;
    }
    // ponytail: ~/.podway/trash can hold whole node_modules trees the pod user moved there; skipped so the
    // boot walk stays fast. `podway doctor --fix` still covers it if it ever matters.
    for (const e of entries) if (!(top && e === "trash")) walk(path.join(p, e), false);
  };
  walk(root, true);
  return fixed;
}
