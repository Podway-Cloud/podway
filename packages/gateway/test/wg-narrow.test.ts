import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

// wg-narrow.sh (multi-box-us D5): the Fly-side PODWAY_WG_CONF filter both images run in wg-up.sh.
const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../wg-narrow.sh");
const run = (conf: string) => spawnSync("sh", [script], { input: conf, encoding: "utf8" });

const IFACE = "[Interface]\nPrivateKey = K\nAddress = 10.77.0.2/24\n\n";
const BOX1 = "[Peer]\nPublicKey = B1\nEndpoint = 1.2.3.4:51820\nAllowedIPs = 10.77.0.0/24, 10.200.0.0/24\n";
const BOX2 = "\n[Peer]\nPublicKey = B2\nEndpoint = 5.6.7.8:51820\nAllowedIPs = 10.77.0.11/32, 10.201.0.0/24\n";

describe("wg-narrow.sh", () => {
  it("one box: the config is untouched, /24 and all", () => {
    expect(run(IFACE + BOX1).stdout).toBe(IFACE + BOX1);
  });

  it("two boxes: box 1's tunnel-net claim narrows to 10.77.0.1/32; box 2 and the Interface are unchanged", () => {
    const r = run(IFACE + BOX1 + BOX2);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(IFACE + BOX1.replace("10.77.0.0/24", "10.77.0.1/32") + BOX2);
    expect(r.stderr).toMatch(/narrowed/);
  });

  it("warns when two peers claim the same CIDR (WireGuard would give it to the last)", () => {
    const r = run(IFACE + BOX1 + BOX2.replace("10.201.0.0/24", "10.200.0.0/24"));
    expect(r.stderr).toMatch(/WARNING: 10.200.0.0\/24 is on peers 1 and 2/);
  });
});
