import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

// promote-image.sh across boxes (multi-box-us 2.2 + 3.8), the REAL script with incus/ssh/rsync/docker/the boot
// gate stubbed. Each other box is reached as builder@<host> over SSH: export here → rsync → import there (same
// fingerprint) → verified there; promote refuses unless the image is on every box, and only then does
// `pod-base` move — on every box. `ssh` runs the remote command locally in a per-host fake home with HOST set,
// so the stub `incus` keeps per-box state.
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const FP = "f".repeat(64);

async function promote(boxes: string, opts: { importWorks?: boolean; noAccess?: boolean; dry?: boolean; preHave?: string } = {}) {
  const { importWorks = true, noAccess = false, dry = false, preHave } = opts;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "promote-"));
  const w = (n: string, body: string) => fs.writeFile(path.join(dir, n), body, { mode: 0o755 });
  await fs.copyFile(path.join(repo, "scripts/incus/promote-image.sh"), path.join(dir, "promote-image.sh"));
  await fs.copyFile(path.join(repo, "scripts/incus/boxes.sh"), path.join(dir, "boxes.sh"));
  await w("boxes.txt", boxes);
  await w("golden-path-check.sh", `echo gate >> "${dir}/log"\n`);
  await w("docker", "#!/bin/sh\nexit 0\n");
  await w("nice", '#!/bin/sh\nshift 2; exec "$@"\n');
  if (preHave) await fs.writeFile(path.join(dir, "state"), `have ${preHave}\n`);
  await w(
    "ssh",
    `#!/bin/bash
while [ $# -gt 0 ]; do case "$1" in builder@*) h="\${1#builder@}"; shift; break;; -o|-i) shift 2;; *) shift;; esac; done
mkdir -p "${dir}/home-$h"; cd "${dir}/home-$h"; HOST="$h" HOME="${dir}/home-$h" bash -c "$*"
`,
  );
  await w("rsync", `#!/bin/bash\nfor a; do src="$dst"; dst="$a"; done; h="\${dst#builder@}"; r="\${h#*:}"; h="\${h%%:*}"\necho "rsync $h" >> "${dir}/log"; mkdir -p "${dir}/home-$h/$r"; cp -r "$src". "${dir}/home-$h/$r"\n`);
  await w(
    "incus",
    `#!/bin/bash
echo "\${HOST:+\$HOST }$*" >> "${dir}/log"
case "$1 $2" in
  "image list") ${noAccess ? "exit 1" : `grep -q "^have $HOST$" "${dir}/state" 2>/dev/null && echo ${FP}; exit 0`};;
  "image export") echo x > "$4/${FP}.tar";;
  "image import") ${importWorks ? `[ -f "${FP}.tar" ] && echo "have $HOST" >> "${dir}/state"` : "exit 1"};;
esac
`,
  );
  const r = spawnSync("bash", [path.join(dir, "promote-image.sh"), FP], {
    env: { PATH: `${dir}:/usr/bin:/bin`, HOME: path.join(dir, "home"), ...(dry ? { DRY_RUN: "1" } : {}) },
    encoding: "utf8",
  });
  const log = await fs.readFile(path.join(dir, "log"), "utf8").catch(() => "");
  return { code: r.status, out: r.stdout + r.stderr, log };
}

describe("promote-image.sh on every box", () => {
  it("one box (empty boxes.txt): no copy, pod-base moves on box 1 only — as before", async () => {
    const r = await promote("# none\n");
    expect(r.code).toBe(0);
    expect(r.log).not.toMatch(/image export|rsync/);
    expect(r.log).toMatch(new RegExp(`^image alias create pod-base ${FP}$`, "m"));
  });

  it("a second box gets the image over SSH (export → rsync → import, same fingerprint) and its pod-base moves too", async () => {
    const r = await promote("phx 216.106.184.218\n");
    expect(r.code).toBe(0);
    expect(r.log).toMatch(new RegExp(`^image export ${FP} `, "m"));
    expect(r.log).toMatch(/^rsync 216\.106\.184\.218$/m);
    expect(r.log).toMatch(new RegExp(`^216\\.106\\.184\\.218 image import ${FP}\\.tar$`, "m"));
    expect(r.log).toMatch(new RegExp(`^216\\.106\\.184\\.218 image alias create pod-base ${FP}$`, "m"));
    expect(r.out).toMatch(/PROMOTED: .*also on: phx/);
  });

  it("is idempotent: a box that already has the fingerprint is not copied to again", async () => {
    const r = await promote("phx 216.106.184.218\n", { preHave: "216.106.184.218" });
    expect(r.code).toBe(0);
    expect(r.log).not.toMatch(/image export|rsync|image import/);
    expect(r.log).toMatch(new RegExp(`^216\\.106\\.184\\.218 image alias create pod-base ${FP}$`, "m"));
  });

  it("refuses — and moves pod-base nowhere — when the image is not on every box", async () => {
    const r = await promote("phx 216.106.184.218\n", { importWorks: false });
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/PROMOTE_FAILED: .* not on box phx/);
    expect(r.log).not.toMatch(/alias create/);
  });

  it("refuses up front when it cannot ask a box's Incus (no SSH key / no incus-admin)", async () => {
    const r = await promote("phx 216.106.184.218\n", { noAccess: true });
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/PROMOTE_FAILED: cannot query Incus on box phx/);
    expect(r.log).not.toMatch(/image export|alias create/);
  });

  it("DRY_RUN prints the plan and changes nothing: no boot, no copy, no alias move", async () => {
    const r = await promote("phx 216.106.184.218\n", { dry: true });
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/box phx \(216\.106\.184\.218\) lacks f{12} — would export/);
    expect(r.log).not.toMatch(/^gate$|image export|rsync|image import|alias/m);
  });
});
