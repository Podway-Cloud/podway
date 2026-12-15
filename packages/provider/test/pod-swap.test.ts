import { describe, it, expect, afterEach } from "vitest";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const run = promisify(execFile);

// Each run leaves a 4 GB (sparse) shim swapfile in its own tmp dir; 844 of them piled up in the CI
// runner's /tmp on the box (2026-11-10..25) because nothing removed them.
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
});
const PROVISION = new URL("../../../scripts/incus/provision-pod-base.sh", import.meta.url).pathname;

/** The podway-swap script and unit, as provision-pod-base.sh writes them into the image. */
async function heredoc(target: string, tag: string): Promise<string> {
  const src = await fs.readFile(PROVISION, "utf8");
  const start = src.indexOf(`${target} <<'${tag}'\n`);
  if (start < 0) throw new Error(`no ${target} heredoc`);
  const body = src.slice(src.indexOf("\n", start) + 1);
  return body.slice(0, body.indexOf(`\n${tag}\n`));
}

/** Runs podway-swap with shims that log each tool; `failFirstSwapon` makes swap refuse the fallocate file. */
async function swap(failFirstSwapon: boolean): Promise<string[]> {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), "swap-"));
  dirs.push(d);
  const log = path.join(d, "log");
  const shim = (name: string, body = "") =>
    fs.writeFile(path.join(d, name), `#!/bin/bash\necho ${name} >> '${log}'\n${body}\n`, { mode: 0o755 });
  await shim("fallocate", 'truncate -s "$2" "$3"');
  await shim("dd", "for a; do case $a in of=*) f=${a#of=};; count=*) c=${a#count=};; esac; done; truncate -s $((c*1024*1024)) \"$f\"");
  await shim("mkswap");
  await shim("swapoff");
  await shim("sysctl");
  await shim("swapon", failFirstSwapon ? `[ -e '${d}/once' ] && exit 0; touch '${d}/once'; exit 1` : "");
  await fs.writeFile(path.join(d, "podway-swap"), await heredoc("/usr/local/bin/podway-swap", "SWAP"), { mode: 0o755 });
  await run("bash", [path.join(d, "podway-swap")], {
    env: { ...process.env, PATH: `${d}:${process.env.PATH}`, PODWAY_SWAPFILE: path.join(d, "swapfile") },
  });
  return (await fs.readFile(log, "utf8")).trim().split("\n");
}

// A pod's FIRST boot wrote up to 4 GB of zeros with dd before pod-agent could start: 13-31 s of the
// 33-54 s before a new user saw the Claude sign-in link (2026-11-10).
describe("podway-swap (first boot)", () => {
  it("allocates the swapfile with fallocate, never dd, when swap accepts it", async () => {
    const calls = await swap(false);
    expect(calls).toContain("fallocate");
    expect(calls).not.toContain("dd");
  });

  it("falls back to dd when swap refuses the fallocate file", async () => {
    expect(await swap(true)).toContain("dd");
  });

  it("does not hold back pod-agent (the sign-in link) while the swapfile is made", async () => {
    const before = (await heredoc("/etc/systemd/system/podway-swap.service", "UNIT")).split("\n").find((l) => l.startsWith("Before="));
    expect(before).toBeDefined();
    expect(before).not.toContain("podway-agent");
  });
});
