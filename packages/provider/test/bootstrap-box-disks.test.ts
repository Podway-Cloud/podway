import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

// bootstrap-box.sh's ZFS plan (multi-box-us 2.5), run for real in DRY_RUN with findmnt/lsblk/parted/zpool
// stubbed: the disks are found by what they hold, never by name (box 2's OS sits on nvme1n1).
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const script = path.join(repo, "scripts/incus/bootstrap-box.sh");

type Machine = { root: string; disks: Record<string, { parts: number; fstype?: string }>; lastFree?: string; pool?: boolean };

async function run(m: Machine, env: Record<string, string> = {}) {
  const bin = await fs.mkdtemp(path.join(os.tmpdir(), "bootstrap-"));
  const stub = async (name: string, body: string) => fs.writeFile(path.join(bin, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
  const rootDisk = m.root.startsWith("/dev/md") ? "" : m.root.replace(/^\/dev\//, "").replace(/p?\d+$/, "");
  await stub("findmnt", `echo ${m.root}`);
  await stub("zpool", m.pool ? "exit 0" : "exit 1");
  await stub(
    "parted",
    `echo 'BYT;'; echo '/dev/${rootDisk}:915715MiB:nvme:512:512:gpt:x:;'; echo '1:0.02MiB:1024MiB:1024MiB:ext3::;'; echo '${m.lastFree ?? "4:136193MiB:915715MiB:779522MiB:free;"}'`,
  );
  const disks = Object.entries(m.disks);
  await stub(
    "lsblk",
    `args="$*"
case "$args" in
  "-no PKNAME ${m.root}") echo ${rootDisk};;
  "-dnr -o NAME,TYPE") ${disks.map(([n]) => `echo "${n} disk";`).join(" ")} echo "zram0 disk-ish";;
${disks
  .map(
    ([n, d]) => `  "-nr -o NAME /dev/${n}") echo ${n}; for i in $(seq 1 ${d.parts}); do echo ${n}p$i; done;;
  "-dnr -o FSTYPE /dev/${n}") echo "${d.fstype ?? ""}";;
  "-nr -o TYPE /dev/${n}") echo disk; for i in $(seq 1 ${d.parts}); do echo part; done;;`,
  )
  .join("\n")}
esac`,
  );
  const r = spawnSync("bash", [script, "PUBKEY"], { env: { PATH: `${bin}:/usr/bin:/bin`, DRY_RUN: "1", ...env }, encoding: "utf8" });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

describe("bootstrap-box.sh disk plan (DRY_RUN)", () => {
  it("box 2: OS on nvme1n1 → p4 in its free space, mirrored with the whole empty nvme0n1", async () => {
    const r = await run({ root: "/dev/nvme1n1p3", disks: { nvme0n1: { parts: 0 }, nvme1n1: { parts: 3 } } });
    expect(r.code).toBe(0);
    expect(r.out).toContain("parted -s /dev/nvme1n1 unit MiB mkpart primary 136193MiB 100%");
    expect(r.out).toMatch(/zpool create .* podbay mirror \/dev\/nvme1n1p4 \/dev\/nvme0n1$/m);
  });

  it("the same with the disks the other way round (OS on nvme0n1)", async () => {
    const r = await run({ root: "/dev/nvme0n1p3", disks: { nvme0n1: { parts: 3 }, nvme1n1: { parts: 0 } } });
    expect(r.out).toMatch(/podbay mirror \/dev\/nvme0n1p4 \/dev\/nvme1n1$/m);
  });

  it("refuses a second disk that is not empty, and a missing free region", async () => {
    const used = await run({ root: "/dev/nvme1n1p3", disks: { nvme0n1: { parts: 1 }, nvme1n1: { parts: 3 } } });
    expect(used.code).not.toBe(0);
    expect(used.err).toMatch(/nvme0n1 is not empty/);
    const fs1 = await run({ root: "/dev/nvme1n1p3", disks: { nvme0n1: { parts: 0, fstype: "ext4" }, nvme1n1: { parts: 3 } } });
    expect(fs1.err).toMatch(/not empty/);
    const full = await run({ root: "/dev/nvme1n1p3", disks: { nvme0n1: { parts: 0 }, nvme1n1: { parts: 3 } }, lastFree: "4:900000MiB:915715MiB:15715MiB:free;" });
    expect(full.code).not.toBe(0);
    expect(full.err).toMatch(/no free region/);
  });

  it("box 1 (OS on md RAID1): the original both-NVMe p4 mirror", async () => {
    const r = await run({ root: "/dev/md2", disks: { nvme0n1: { parts: 3 }, nvme1n1: { parts: 3 } } });
    expect(r.out).toMatch(/podbay mirror \/dev\/nvme0n1p4 \/dev\/nvme1n1p4$/m);
  });

  it("an existing pool: no disk change", async () => {
    const r = await run({ root: "/dev/nvme1n1p3", disks: {}, pool: true });
    expect(r.out).toContain("pool podbay exists; no disk change");
  });
});
