import { describe, it, expect } from "vitest";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const run = promisify(execFile);
const PODWAY = new URL("../pod-base/podway", import.meta.url).pathname;

// test:2 (2026-11-09): an EMPTY startup.json made `podway startup add` print "registered" but save nothing.
describe("podway startup add", () => {
  for (const [name, content] of [["empty", ""], ["broken", "{not json"]] as const) {
    it(`saves the command when startup.json is ${name}`, async () => {
      const home = await fs.mkdtemp(path.join(os.tmpdir(), "startup-"));
      const file = path.join(home, "startup.json");
      await fs.writeFile(file, content);
      await run("bash", [PODWAY, "startup", "add", "--slug", "x", "--do", "echo hi"], {
        env: { ...process.env, HOME: home, PODWAY_STARTUP_JSON: file },
      });
      expect(JSON.parse(await fs.readFile(file, "utf8")).commands).toEqual([{ slug: "x", command: "echo hi", enabled: true }]);
    });
  }
});
