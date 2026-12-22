import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, mkdirSync, readdirSync, chmodSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * app-admin snapshots BIND-MOUNTED app dirs (APP_DATA_DIRS, OpenClaw's ./data) next to named volumes,
 * and APP_SNAPSHOT_STOP stops the app while they are copied (live SQLite files can be torn). Docker is
 * faked: `docker run … -v SRC:/v -v SNAP:/b alpine <cmd>` runs <cmd> locally with /v and /b rewritten,
 * so the real tar commands the engine builds are exercised; `compose ps/stop/start` are logged.
 */
const engine = path.resolve(__dirname, "../../../environments/_shared/app-admin/app-admin.sh");

const FAKE_DOCKER = `#!/usr/bin/env bash
echo "docker $*" >> "$FAKE_LOG"
if [ "$1" = run ]; then
  shift; v=""; b=""
  while [ "$1" != alpine ]; do
    if [ "$1" = -v ]; then shift; case "$1" in *:/v) v="\${1%:/v}" ;; *:/b) b="\${1%:/b}" ;; esac; fi
    shift
  done
  shift
  args=()
  for a in "$@"; do a="\${a//\\/b\\//$'\\001'}"; a="\${a//\\/v/$v}"; a="\${a//$'\\001'/$b/}"; args+=("$a"); done
  exec "\${args[@]}"
fi
if [ "$1" = compose ] && [ "$2" = ps ]; then [ -n "$FAKE_RUNNING" ] && echo abc123; fi
if [ "$1" = compose ] && [ "$2" = pull ] && [ -n "$FAKE_PULL_FAIL" ]; then exit 1; fi
exit 0
`;

function setup(manifestExtra: string) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "appadmin-dirs-"));
  const bin = path.join(dir, "fakebin");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "docker"), FAKE_DOCKER);
  writeFileSync(path.join(bin, "curl"), "#!/bin/sh\necho 200\n");
  chmodSync(path.join(bin, "docker"), 0o755);
  chmodSync(path.join(bin, "curl"), 0o755);
  writeFileSync(path.join(dir, "app.manifest"), `APP_PROJECT=t\nAPP_SERVICE=app\nAPP_IMAGE_VAR=T_IMAGE\nAPP_HEALTH_RETRIES=1\n${manifestExtra}`);
  writeFileSync(path.join(dir, ".env"), "T_IMAGE=example/app:1.0\n");
  mkdirSync(path.join(dir, "data/state"), { recursive: true });
  writeFileSync(path.join(dir, "data/state/db.sqlite"), "ORIGINAL");
  const log = path.join(dir, "docker.log");
  const run = (args: string[], extra: Record<string, string> = {}) =>
    execFileSync("bash", [engine, ...args], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, APP_ADMIN_DIR: dir, FAKE_LOG: log, HOME: dir, ...extra },
      encoding: "utf8",
    });
  const snaps = () => readdirSync(path.join(dir, "snapshots")).map((s) => path.join(dir, "snapshots", s));
  const dockerLog = () => (existsSync(log) ? readFileSync(log, "utf8") : "");
  return { dir, run, snaps, dockerLog, done: () => rmSync(dir, { recursive: true, force: true }) };
}

describe("app-admin bind-mounted data dirs", () => {
  it("snapshots APP_DATA_DIRS and restore brings the files back", () => {
    const t = setup('APP_DATA_DIRS="data"\n');
    try {
      t.run(["snapshot"]);
      const [snap] = t.snaps();
      expect(existsSync(path.join(snap, "dir-data.tgz"))).toBe(true);
      writeFileSync(path.join(t.dir, "data/state/db.sqlite"), "CHANGED");
      writeFileSync(path.join(t.dir, "data/state/new-file"), "x");
      const out = t.run(["restore", snap]);
      expect(out).toMatch(/RESTORED healthy/);
      expect(readFileSync(path.join(t.dir, "data/state/db.sqlite"), "utf8")).toBe("ORIGINAL");
      expect(existsSync(path.join(t.dir, "data/state/new-file"))).toBe(false);
    } finally {
      t.done();
    }
  });

  it("APP_SNAPSHOT_STOP stops a running app around the copy and starts it again", () => {
    const t = setup('APP_DATA_DIRS="data"\nAPP_SNAPSHOT_STOP=1\n');
    try {
      t.run(["snapshot"], { FAKE_RUNNING: "1" });
      const lines = t.dockerLog().split("\n");
      const stop = lines.findIndex((l) => l === "docker compose stop app");
      const tar = lines.findIndex((l) => l.startsWith("docker run") && l.includes("dir-data.tgz"));
      const start = lines.findIndex((l) => l === "docker compose start app");
      expect(stop).toBeGreaterThanOrEqual(0);
      expect(tar).toBeGreaterThan(stop);
      expect(start).toBeGreaterThan(tar);
    } finally {
      t.done();
    }
  });

  it("does not start an app that was not running", () => {
    const t = setup('APP_DATA_DIRS="data"\nAPP_SNAPSHOT_STOP=1\n');
    try {
      t.run(["snapshot"]);
      expect(t.dockerLog()).not.toMatch(/compose (stop|start) app/);
    } finally {
      t.done();
    }
  });

  it("leaves apps without APP_DATA_DIRS / APP_SNAPSHOT_STOP as before (no dir archive, no stop)", () => {
    const t = setup("");
    try {
      t.run(["snapshot"], { FAKE_RUNNING: "1" });
      const [snap] = t.snaps();
      expect(readdirSync(snap).sort()).toEqual(["env"]);
      expect(t.dockerLog()).not.toMatch(/compose (stop|start)/);
    } finally {
      t.done();
    }
  });

  it("a safe-upgrade whose pull fails changes nothing: no snapshot, no stop, .env untouched (exit 2)", () => {
    const t = setup('APP_DATA_DIRS="data"\nAPP_SNAPSHOT_STOP=1\n');
    try {
      let code = 0;
      try {
        t.run(["safe-upgrade", "example/app:nope"], { FAKE_RUNNING: "1", FAKE_PULL_FAIL: "1" });
      } catch (e) {
        code = (e as { status?: number }).status ?? 1;
      }
      expect(code).toBe(2);
      expect(existsSync(path.join(t.dir, "snapshots"))).toBe(false);
      expect(t.dockerLog()).not.toMatch(/compose stop app/);
      expect(readFileSync(path.join(t.dir, ".env"), "utf8")).toBe("T_IMAGE=example/app:1.0\n");
    } finally {
      t.done();
    }
  });
});

/** DB_TYPE=mongo (LibreChat): a snapshot is a mongodump of the app's database, and a restore drops that
 * database first (like postgres) so collections a failed release added go too, then loads the dump. */
describe("app-admin mongo adapter", () => {
  it("snapshot dumps the database and restore drops it before mongorestore", () => {
    const t = setup("DB_TYPE=mongo\nDB_SERVICE=mongodb\nDB_NAME=LibreChat\n");
    try {
      t.run(["snapshot"]);
      const [snap] = t.snaps();
      expect(existsSync(path.join(snap, "db.dump"))).toBe(true);
      expect(t.dockerLog()).toContain("docker compose exec -T mongodb mongodump --quiet --archive --db LibreChat");
      expect(t.run(["restore", snap])).toMatch(/RESTORED healthy/);
      const lines = t.dockerLog().split("\n");
      const drop = lines.findIndex((l) => l.includes("mongosh --quiet LibreChat --eval db.dropDatabase()"));
      const load = lines.findIndex((l) => l.includes("mongorestore --quiet --archive --nsInclude=LibreChat.*"));
      expect(drop).toBeGreaterThanOrEqual(0);
      expect(load).toBeGreaterThan(drop);
    } finally {
      t.done();
    }
  });
});

/** Multi-service apps (Dify, SigNoz): a second postgres database, a sibling image on the same tag, and a
 * list of services to stop while volumes are copied. */
describe("app-admin multi-service knobs", () => {
  it("DB_EXTRA_NAMES dumps every database and restore rebuilds each from its own dump", () => {
    const t = setup('DB_TYPE=postgres\nDB_SERVICE=db\nDB_USER=postgres\nDB_NAME=dify\nDB_EXTRA_NAMES="dify_plugin"\n');
    try {
      t.run(["snapshot"]);
      const [snap] = t.snaps();
      expect(readdirSync(snap).sort()).toEqual(["db-dify_plugin.dump", "db.dump", "env"]);
      expect(t.dockerLog()).toContain("docker compose exec -T db pg_dump -U postgres -Fc dify\n");
      expect(t.dockerLog()).toContain("docker compose exec -T db pg_dump -U postgres -Fc dify_plugin\n");
      expect(t.run(["restore", snap])).toMatch(/RESTORED healthy/);
      expect(t.dockerLog()).toContain("pg_restore -U postgres -d dify --no-owner --exit-on-error");
      expect(t.dockerLog()).toContain("pg_restore -U postgres -d dify_plugin --no-owner --exit-on-error");
    } finally {
      t.done();
    }
  });

  it("APP_TAG_VARS moves a sibling image to the upgrade's tag, and a failed pull touches neither", () => {
    const t = setup('APP_TAG_VARS="W_IMAGE"\n');
    try {
      writeFileSync(path.join(t.dir, ".env"), "T_IMAGE=example/app:1.0\nW_IMAGE=example/web:1.0\n");
      expect(() => t.run(["safe-upgrade", "example/app:nope"], { FAKE_PULL_FAIL: "1" })).toThrow();
      expect(readFileSync(path.join(t.dir, ".env"), "utf8")).toBe("T_IMAGE=example/app:1.0\nW_IMAGE=example/web:1.0\n");
      expect(t.run(["safe-upgrade", "example/app:2.0"])).toMatch(/UPGRADE OK/);
      expect(readFileSync(path.join(t.dir, ".env"), "utf8")).toBe("T_IMAGE=example/app:2.0\nW_IMAGE=example/web:2.0\n");
      // the whole stack is pulled (both images), not just the app service
      expect(t.dockerLog()).toMatch(/^docker compose pull\s*$/m);
      // the pre-upgrade snapshot carries BOTH old tags, so a rollback brings them back together
      const [snap] = t.snaps();
      expect(readFileSync(path.join(snap, "env"), "utf8")).toBe("T_IMAGE=example/app:1.0\nW_IMAGE=example/web:1.0\n");
    } finally {
      t.done();
    }
  });

  it("APP_SNAPSHOT_STOP can name the services to stop around the copy", () => {
    const t = setup('APP_DATA_DIRS="data"\nAPP_SNAPSHOT_STOP="ingester app store"\n');
    try {
      t.run(["snapshot"], { FAKE_RUNNING: "1" });
      const lines = t.dockerLog().split("\n");
      const stop = lines.indexOf("docker compose stop ingester app store");
      const tar = lines.findIndex((l) => l.startsWith("docker run") && l.includes("dir-data.tgz"));
      const start = lines.indexOf("docker compose start ingester app store");
      expect(stop).toBeGreaterThanOrEqual(0);
      expect(tar).toBeGreaterThan(stop);
      expect(start).toBeGreaterThan(tar);
    } finally {
      t.done();
    }
  });
});

/** DB_EXTRA_NAMES (Formbricks: SpiceDB's permission graph lives in its own `spicedb` database on the same
 * Postgres): a snapshot dumps every listed database next to db.dump, and a restore rebuilds and loads each,
 * so the graph rolls back WITH the app's data instead of staying on the failed release's state. */
describe("app-admin postgres extra databases", () => {
  it("snapshot dumps DB_NAME and each DB_EXTRA_NAMES database; restore rebuilds both", () => {
    const t = setup("DB_TYPE=postgres\nDB_SERVICE=postgres\nDB_USER=postgres\nDB_NAME=formbricks\nDB_EXTRA_NAMES=spicedb\n");
    try {
      t.run(["snapshot"]);
      const [snap] = t.snaps();
      expect(readdirSync(snap).sort()).toEqual(["db-spicedb.dump", "db.dump", "env"]);
      expect(t.dockerLog()).toContain("docker compose exec -T postgres pg_dump -U postgres -Fc formbricks");
      expect(t.dockerLog()).toContain("docker compose exec -T postgres pg_dump -U postgres -Fc spicedb");
      expect(t.run(["restore", snap])).toMatch(/RESTORED healthy/);
      const lines = t.dockerLog().split("\n");
      for (const db of ["formbricks", "spicedb"]) {
        const drop = lines.findIndex((l) => l.includes(`drop database if exists "${db}"`));
        const load = lines.findIndex((l) => l.includes(`pg_restore -U postgres -d ${db} `));
        expect(drop).toBeGreaterThanOrEqual(0);
        expect(load).toBeGreaterThan(drop);
      }
    } finally {
      t.done();
    }
  });
});
