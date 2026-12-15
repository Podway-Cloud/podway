import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

// record-bundle.sh (multi-box-us 2.1): the bundle goes to box 1 AND every box in boxes.txt before it is recorded,
// because each box's pods fetch from their own box. ssh/rsync/curl stubbed; the real script runs.
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

async function record(boxes: string) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "record-bundle-"));
  const w = (n: string, body: string, mode = 0o755) => fs.writeFile(path.join(dir, n), body, { mode });
  for (const n of ["ssh", "rsync"]) await w(n, `#!/bin/sh\necho "${n} $*" >> "${dir}/log"\n`);
  await w("curl", "#!/bin/sh\nexit 0\n");
  await w("boxes.txt", boxes, 0o644);
  const out = path.join(dir, "out");
  await fs.mkdir(out);
  await fs.writeFile(path.join(out, "manifest.json"), JSON.stringify({ id: "0123456789abcdef", toSha: "abc" }));
  const r = spawnSync("bash", [path.join(repo, "scripts/incus/record-bundle.sh"), out], {
    env: { PATH: `${dir}:/usr/bin:/bin`, ADMIN_API_TOKEN: "t", BOXES_FILE: path.join(dir, "boxes.txt") },
    encoding: "utf8",
  });
  return { code: r.status, log: await fs.readFile(path.join(dir, "log"), "utf8").catch(() => ""), err: r.stderr };
}

describe("record-bundle.sh uploads to every box", () => {
  it("one box: box 1 only", async () => {
    const r = await record("# none\n");
    expect(r.code, r.err).toBe(0);
    expect(r.log).toMatch(/builder@10\.200\.0\.1:/);
    expect(r.log).not.toMatch(/10\.201/);
  });
  it("a second box gets the same files", async () => {
    const r = await record("phx 10.201.0.1\n");
    expect(r.code, r.err).toBe(0);
    expect(r.log).toMatch(/rsync .*core\.tar\.gz .*builder@10\.200\.0\.1:\/home\/builder\/bundles\/0123456789abcdef\//);
    expect(r.log).toMatch(/rsync .*core\.tar\.gz .*builder@10\.201\.0\.1:\/home\/builder\/bundles\/0123456789abcdef\//);
  });
});
