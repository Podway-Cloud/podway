import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, mkdirSync, chmodSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * A deploy whose first `compose up` failed (e.g. :3000 taken) leaves the app container in Docker's
 * `created` state with its network detached. A retry's plain `compose up -d` just STARTS that container:
 * no network, no DNS, never healthy (seen on test:2, 2026-11-16). The engine must remove half-created
 * containers before `up`, and an unhealthy deploy must say why (container state + recent logs).
 * Docker is faked: every call is logged; `compose ps … --status created` reports a leftover when told to.
 */
const engine = path.resolve(__dirname, "../../../environments/_shared/app-admin/app-admin.sh");

const FAKE_DOCKER = `#!/usr/bin/env bash
echo "docker $*" >> "$FAKE_LOG"
if [ "$1" = compose ] && [ "$2" = ps ]; then
  case "$*" in *"--status created"*) [ -n "$FAKE_CREATED" ] && echo deadbeef ;; *"--format"*) echo "app created Created" ;; esac
fi
if [ "$1" = compose ] && [ "$2" = up ] && [ -n "$FAKE_CONFLICT" ] && [ ! -f "$FAKE_LOG.conflict" ]; then
  touch "$FAKE_LOG.conflict"; echo 'Error response from daemon: Conflict. The container name "/t-app-1" is already in use' >&2; exit 1
fi
if [ "$1" = compose ] && [ "$2" = logs ]; then echo "listen EADDRINUSE"; fi
exit 0
`;

function setup(curlCode: string) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "appadmin-retry-"));
  const bin = path.join(dir, "fakebin");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "docker"), FAKE_DOCKER);
  writeFileSync(path.join(bin, "curl"), `#!/bin/sh\necho ${curlCode}\n`);
  writeFileSync(path.join(bin, "sleep"), "#!/bin/sh\n");
  for (const f of ["docker", "curl", "sleep"]) chmodSync(path.join(bin, f), 0o755);
  writeFileSync(path.join(dir, "app.manifest"), "APP_PROJECT=t\nAPP_SERVICE=app\nAPP_IMAGE_VAR=T_IMAGE\nAPP_HEALTH_RETRIES=1\n");
  writeFileSync(path.join(dir, ".env"), "T_IMAGE=example/app:1.0\n");
  const log = path.join(dir, "docker.log");
  const env = (extra: Record<string, string>) => ({
    ...process.env, PATH: `${bin}:${process.env.PATH}`, APP_ADMIN_DIR: dir, FAKE_LOG: log, HOME: dir, ...extra,
  });
  const run = (extra: Record<string, string> = {}) =>
    execFileSync("bash", [engine, "deploy"], { env: env(extra), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const dockerLog = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n") : []);
  return { run, dockerLog, done: () => rmSync(dir, { recursive: true, force: true }) };
}

describe("app-admin deploy retry", () => {
  it("removes a half-created container before compose up", () => {
    const t = setup("200");
    try {
      expect(t.run({ FAKE_CREATED: "1" })).toMatch(/DEPLOYED healthy/);
      const lines = t.dockerLog();
      const rm = lines.findIndex((l) => l === "docker rm -f deadbeef");
      const up = lines.findIndex((l) => l === "docker compose up -d");
      expect(rm).toBeGreaterThan(-1);
      expect(up).toBeGreaterThan(rm);
    } finally {
      t.done();
    }
  });

  it("a container name conflict with another compose up does not end the deploy", () => {
    const t = setup("200");
    try {
      expect(t.run({ FAKE_CONFLICT: "1" })).toMatch(/DEPLOYED healthy/);
      expect(t.dockerLog().filter((l) => l === "docker compose up -d")).toHaveLength(2);
    } finally {
      t.done();
    }
  });

  it("leaves containers alone when none is half-created", () => {
    const t = setup("200");
    try {
      t.run();
      expect(t.dockerLog().some((l) => l.startsWith("docker rm"))).toBe(false);
    } finally {
      t.done();
    }
  });

  it("DEPLOY UNHEALTHY prints the container state and recent logs", () => {
    const t = setup("000");
    try {
      let stderr = "";
      try {
        t.run();
      } catch (e) {
        stderr = String((e as { stderr?: string }).stderr);
      }
      expect(stderr).toMatch(/DEPLOY UNHEALTHY/);
      expect(stderr).toMatch(/app created Created/);
      expect(stderr).toMatch(/listen EADDRINUSE/);
      expect(t.dockerLog()).toContain("docker compose logs --no-color --tail 20");
    } finally {
      t.done();
    }
  });
});
