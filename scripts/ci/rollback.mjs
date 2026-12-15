#!/usr/bin/env node
// After-deploy safety (owner, 2026-11-06): when the post-deploy smoke fails, deploy-app.sh asks this whether
// to roll back to the release that was live before. Pure, so the rule is testable.
//   node scripts/ci/rollback.mjs decide <web|gateway> <prevImage> <migrating 0|1> <disabled 0|1>
// prints one of: rollback | skip:<reason>
//   node scripts/ci/rollback.mjs --self-test
import { fileURLToPath } from "node:url";

/** Roll back unless: turned off, nothing to roll back to, or a gateway deploy that applied a migration —
 * old code on a migrated schema is not a safe "undo" (the schema stays migrated), so a human decides. */
export function decide({ app, prevImage, migrating, disabled }) {
  if (disabled) return "skip:auto-rollback turned off (PODWAY_NO_AUTO_ROLLBACK=1)";
  if (!prevImage) return "skip:no previous release image recorded";
  if (app === "gateway" && migrating) return "skip:this gateway deploy applied (or may have applied) a DB migration";
  return "rollback";
}

function selfTest() {
  const cases = [
    [{ app: "web", prevImage: "img:1", migrating: false, disabled: false }, "rollback"],
    [{ app: "gateway", prevImage: "img:1", migrating: false, disabled: false }, "rollback"],
    [{ app: "gateway", prevImage: "img:1", migrating: true, disabled: false }, "skip:"],
    // web never runs migrations (only the gateway's release_command does), so web still rolls back
    [{ app: "web", prevImage: "img:1", migrating: true, disabled: false }, "rollback"],
    [{ app: "web", prevImage: "", migrating: false, disabled: false }, "skip:"],
    [{ app: "web", prevImage: "img:1", migrating: false, disabled: true }, "skip:"],
  ];
  let bad = 0;
  for (const [input, want] of cases) {
    const got = decide(input);
    if (!got.startsWith(want)) (bad++, console.error(`FAIL ${JSON.stringify(input)}: ${got}, want ${want}…`));
  }
  if (bad) process.exit(1);
  console.log(`rollback self-test: ${cases.length} cases pass`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, app, prevImage, migrating, disabled] = process.argv.slice(2);
  if (cmd === "--self-test") selfTest();
  else if (cmd === "decide") console.log(decide({ app, prevImage, migrating: migrating === "1", disabled: disabled === "1" }));
  else (console.error("usage: rollback.mjs decide <web|gateway> <prevImage> <migrating 0|1> <disabled 0|1> | --self-test"), process.exit(2));
}
