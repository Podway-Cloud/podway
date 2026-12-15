#!/usr/bin/env node
// What a change can break (fast-ship-loop D7). Reads changed paths (one per line) on stdin and prints
// GITHUB_OUTPUT lines: code, e2e (unchanged semantics), packages, web, e2e_scope.
//   node scripts/ci/affected.mjs [--all] < changed.txt
// --all (push / nightly / manual): every package and the web checks run; e2e_scope still reports the
// diff's scope so `main` can run the FULL suite after a PR that ran only a subset.
// --hotfix (a PR labelled `hotfix`, fast-ship-loop D9): e2e_scope becomes `hotfix` and `hotfix_specs` lists
// ONLY the e2e spec files mapped to the changed area (AREAS below); main runs the full suite after merge.
// `node scripts/ci/affected.mjs --self-test` checks the rules on sample file lists (CI runs it first).
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");

// Root config that every package build/test reads: any change runs everything.
const ALL = /^(pnpm-lock\.yaml|package\.json|pnpm-workspace\.yaml|tsconfig[^/]*|\.github\/workflows\/ci\.yml|scripts\/ci\/)/;
// Today's `code` / `e2e` rules, kept as they were.
const CODE = /^(apps\/|packages\/|package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|tsconfig|playwright|\.github\/workflows\/ci\.yml)/;
const NO_E2E = /^(docs\/|openspec\/|evals\/|apps\/web\/test\/|packages\/[^/]+\/test\/|[^/]+\.md$)/;
// Marketing pages, landing components, blog/docs content and the @landing specs themselves. Anything
// else under apps/ or packages/ (dashboard, auth, gateway, e2e helpers, lib) means the full suite.
const LANDING = new RegExp(
  "^apps/web/(" +
    [
      "app/(business|blog|for|agent-computer|docs|privacy|terms|cookies)/",
      "app/api/landing/",
      "app/landing-[^/]+$",
      "app/page\\.tsx$",
      "components/landing-[^/]+$",
      "lib/landing-[^/]+$",
      "content/",
      "public/",
      "e2e/(blog|business-[^/]+|landing-[^/]+)\\.spec\\.ts$",
    ].join("|") +
    ")",
);

// Hotfix lane: changed-path pattern -> the e2e spec files (apps/web/e2e/<name>.spec.ts) that cover it.
// FLOOR (the core flows) ALWAYS runs too: an area's own specs can all skip in CI (custom-domains-ux needs an
// edge env CI lacks — the first real hotfix-lane run executed 0 browser tests, 2026-11-03).
// ponytail: a hand-kept map; a new spec or area must be added here, or it only runs on main/nightly.
const AREAS = [
  [/admin/, ["admin", "admin-pages", "admin-billing"]],
  [/custom-domain|cloudflare|\/domain\//, ["custom-domains-ux"]],
  [/agents-chat|chat-actions|\/dashboard\/chat\//, ["agents-chat"]],
  [/remote-signin|rfb-keys|connect-agent|onboarding|launch-configure|\/create\/|\/start\//, ["onboarding", "deeplink-onboarding", "launch-config"]],
  [/cockpit|update|bundle/, ["cockpit", "update", "fleet-update"]],
  [/terminal/, ["terminal", "terminal-links", "terminal-phone"]],
  [/secret/, ["secrets"]],
  [/billing|stripe|ram-budget|account-limits|nonpayment/, ["admin-billing", "ram-budget", "nonpayment-safety-net"]],
  [/github/, ["github"]],
  [/agent-wizard|provider-auth|agent-cards/, ["agent-wizard-flows"]],
  [/badge/, ["badge-script", "badge-toggle"]],
  [/access|signin|auth|session/, ["access", "signup-conversion"]],
  [/dashboard|pod-card/, ["dashboard", "dashboard-reorder", "dashboard-touch", "card-thumb-opens-preview"]],
  [/preview/, ["preview-refresh", "card-thumb-opens-preview"]],
  [/settings/, ["settings"]],
  [/multi-agent|codex/, ["multi-agent"]],
  [/rc-recovery|remote-control/, ["rc-recovery"]],
  [/notify|bug-report|reports/, ["notify-and-reports"]],
  [/packages\/(pod-agent|gateway|provider|control-plane)\//, ["cockpit", "terminal", "lifecycle", "pod-states"]],
];
const FLOOR = ["access", "dashboard", "onboarding"];

// Risk lanes (owner, 2026-11-06): a PR's lane decides how much runs BEFORE merge. low/medium narrow the e2e to
// the changed area (the hotfix map above) and main runs the full suite after merge; high runs everything, as
// before. HIGH is what a web rollback cannot undo: schema, auth/gates, money, pod-side code, CI/deploy itself.
// Docs/specs/unit-test files never raise the lane. An unknown path is high (safe default).
const HIGH = [
  [/^packages\/db\//, "database schema/migrations"],
  [/^packages\/auth\//, "auth"],
  [/billing|stripe|dunning|credit|nonpayment|payment/i, "billing"],
  [/^apps\/web\/(proxy\.ts|middleware\.ts|lib\/(session|access|auth|admin)[^/]*\.ts)$/, "auth/gate code"],
  [/^packages\/(pod-agent|provider|selfhost)\//, "pod-side / self-host code"],
  [/^(\.github\/|scripts\/)/, "CI / deploy scripts"],
];
const MEDIUM = [/^packages\/(control-plane|gateway|shared|relay)\//, /^environments\//];
const LOW = /^apps\/web\//;

/** The PR's risk lane and why: high wins, then medium, else low. */
export function lane(files) {
  for (const f of files) {
    if (NO_E2E.test(f)) continue;
    for (const [rx, why] of HIGH) if (rx.test(f)) return { lane: "high", reason: `${why}: ${f}` };
    if (!MEDIUM.some((rx) => rx.test(f)) && !LOW.test(f)) return { lane: "high", reason: `unclassified path: ${f}` };
  }
  const m = files.find((f) => !NO_E2E.test(f) && MEDIUM.some((rx) => rx.test(f)));
  return m ? { lane: "medium", reason: `gateway/control-plane/env: ${m}` } : { lane: "low", reason: "web UI, copy, tests or docs only" };
}

/** The e2e spec files a hotfix runs: FLOOR, every mapped area, and every changed spec itself. */
export function hotfixSpecs(files) {
  const out = new Set(FLOOR);
  for (const f of files) {
    const spec = f.match(/^apps\/web\/e2e\/(.+)\.spec\.ts$/);
    if (spec) { out.add(spec[1]); continue; }
    if (NO_E2E.test(f)) continue;
    if (LANDING.test(f)) for (const n of ["blog", "business-hero", "business-sign-and-hire", "landing-ab", "landing-demo", "landing-demo-timing", "landing-offer"]) out.add(n);
    for (const [rx, specs] of AREAS) if (rx.test(f)) for (const n of specs) out.add(n);
  }
  return [...out].sort().map((n) => `e2e/${n}.spec.ts`);
}

/** name -> { dir, deps } for every workspace package (packages/* and apps/*). */
function workspace(root = ROOT) {
  const ws = {};
  for (const top of ["packages", "apps"]) {
    for (const d of readdirSync(join(root, top))) {
      const f = join(root, top, d, "package.json");
      if (!existsSync(f)) continue;
      const j = JSON.parse(readFileSync(f, "utf8"));
      const deps = Object.keys({ ...j.dependencies, ...j.devDependencies }).filter((n) => n.startsWith("@podway/"));
      ws[j.name] = { dir: `${top}/${d}/`, deps };
    }
  }
  return ws;
}

export function classify(files, { all = false, hotfix = false, ws = workspace() } = {}) {
  files = files.filter(Boolean);
  const code = files.some((f) => CODE.test(f));
  const e2e = files.some((f) => !NO_E2E.test(f));
  const rootChange = files.some((f) => ALL.test(f));
  const everything = all || rootChange;

  // Changed workspace packages, then everything that depends on them (transitively).
  const hit = new Set(Object.keys(ws).filter((n) => files.some((f) => f.startsWith(ws[n].dir))));
  for (let grew = true; grew; ) {
    grew = false;
    for (const [n, { deps }] of Object.entries(ws)) if (!hit.has(n) && deps.some((d) => hit.has(d))) hit.add(n), (grew = true);
  }
  const pkgs = [...hit].filter((n) => ws[n].dir.startsWith("packages/")).sort();
  const web = everything || hit.has("@podway/web");

  const relevant = files.filter((f) => !NO_E2E.test(f));
  let e2eScope = !(code && e2e) ? "none" : relevant.every((f) => LANDING.test(f)) ? "landing" : "full";
  // A low/medium-lane PR (or one labelled `hotfix` — a manual override) narrows the browser suite to the
  // changed area. Not on push/nightly (`all`): main stays full. Never on a root-config change (lockfile,
  // workspace, tsconfig, CI files): those can break anything.
  const l = rootChange ? { lane: "high", reason: "root config (lockfile/workspace/tsconfig/CI) changed" } : lane(files);
  if (hotfix && l.lane === "high" && !rootChange) Object.assign(l, { lane: "low", reason: `hotfix label (overrides: ${l.reason})` });
  const narrow = !all && l.lane !== "high";
  const specs = narrow && e2eScope !== "none" && e2eScope !== "landing" ? hotfixSpecs(relevant) : [];
  if (specs.length) e2eScope = "hotfix";
  // On a push to main: did the PR that made this diff run a narrowed e2e? Then main runs the FULL suite once.
  const narrowed = all && l.lane !== "high" && e2eScope !== "none";
  return { code, e2e, packages: everything ? "all" : pkgs.join(" "), web, e2e_scope: e2eScope, hotfix_specs: specs.join(" "), lane: l.lane, lane_reason: l.reason, narrowed };
}

function selfTest() {
  const ws = {
    "@podway/shared": { dir: "packages/shared/", deps: [] },
    "@podway/pod-agent": { dir: "packages/pod-agent/", deps: ["@podway/shared"] },
    "@podway/gateway": { dir: "packages/gateway/", deps: ["@podway/pod-agent"] },
    "@podway/relay": { dir: "packages/relay/", deps: [] },
    "@podway/web": { dir: "apps/web/", deps: ["@podway/gateway", "@podway/shared"] },
  };
  const c = (files, o = {}) => classify(files, { ws, ...o });
  const cases = [
    ["docs-only", c(["docs/runbooks/x.md", "README.md"]), { code: false, packages: "", web: false, e2e_scope: "none" }],
    ["landing-only", c(["apps/web/app/business/business-hero.tsx", "apps/web/lib/landing-owner-asks.ts"]), { packages: "", web: true, e2e_scope: "landing" }],
    ["pod-agent-only", c(["packages/pod-agent/src/server.ts"]), { packages: "@podway/gateway @podway/pod-agent", web: true, e2e_scope: "full", lane: "high" }],
    ["relay-only: medium", c(["packages/relay/src/main.ts"]), { packages: "@podway/relay", web: false, e2e_scope: "hotfix", lane: "medium" }],
    ["web-dashboard: low lane narrows", c(["apps/web/components/pod-cockpit.tsx"]), { packages: "", web: true, e2e_scope: "hotfix", lane: "low", hotfix_specs: "e2e/access.spec.ts e2e/cockpit.spec.ts e2e/dashboard.spec.ts e2e/fleet-update.spec.ts e2e/onboarding.spec.ts e2e/update.spec.ts" }],
    ["landing + dashboard: low", c(["apps/web/app/business/x.tsx", "apps/web/app/dashboard/page.tsx"]), { e2e_scope: "hotfix", lane: "low" }],
    ["e2e helper: low", c(["apps/web/e2e/helpers.ts"]), { e2e_scope: "hotfix", lane: "low" }],
    ["control-plane: medium", c(["packages/control-plane/src/service.ts"], { ws: { ...ws, "@podway/control-plane": { dir: "packages/control-plane/", deps: [] } } }), { lane: "medium", e2e_scope: "hotfix" }],
    ["migration: high, full", c(["packages/db/drizzle/0090_x.sql", "apps/web/app/x.tsx"]), { lane: "high", lane_reason: "database schema/migrations: packages/db/drizzle/0090_x.sql", e2e_scope: "full", hotfix_specs: "" }],
    ["auth package: high", c(["packages/auth/src/index.ts"]), { lane: "high", lane_reason: "auth: packages/auth/src/index.ts", e2e_scope: "full" }],
    ["web gate file: high", c(["apps/web/lib/session.ts"]), { lane: "high", e2e_scope: "full" }],
    ["billing page: high", c(["apps/web/app/dashboard/billing/page.tsx"]), { lane: "high", e2e_scope: "full" }],
    ["workflow file: high", c([".github/workflows/deploy.yml"]), { lane: "high" }],
    ["unknown root script: high", c(["Makefile"]), { lane: "high" }],
    ["docs + web: docs never raise it", c(["docs/x.md", "apps/web/components/x.tsx"]), { lane: "low" }],
    ["push of a low diff: main runs full", c(["apps/web/components/pod-cockpit.tsx"], { all: true }), { e2e_scope: "full", narrowed: true, hotfix_specs: "" }],
    ["push of a high diff: not narrowed", c(["packages/auth/src/index.ts"], { all: true }), { narrowed: false }],
    ["web unit test only", c(["apps/web/test/foo.test.ts"]), { web: true, e2e_scope: "none" }],
    ["lockfile", c(["pnpm-lock.yaml"]), { packages: "all", web: true, e2e_scope: "full" }],
    ["push --all, landing diff", c(["apps/web/app/blog/page.tsx"], { all: true }), { packages: "all", web: true, e2e_scope: "landing" }],
    ["hotfix: custom domain", c(["apps/web/components/custom-domain-wizard.tsx"], { hotfix: true }), { e2e_scope: "hotfix", hotfix_specs: "e2e/access.spec.ts e2e/custom-domains-ux.spec.ts e2e/dashboard.spec.ts e2e/onboarding.spec.ts" }],
    ["hotfix: admin + its spec", c(["apps/web/lib/access.ts", "apps/web/e2e/admin.spec.ts"], { hotfix: true }), { e2e_scope: "hotfix", hotfix_specs: "e2e/access.spec.ts e2e/admin.spec.ts e2e/dashboard.spec.ts e2e/onboarding.spec.ts e2e/signup-conversion.spec.ts" }],
    ["hotfix: unmapped lib -> floor", c(["apps/web/lib/clipboard.ts"], { hotfix: true }), { e2e_scope: "hotfix", hotfix_specs: "e2e/access.spec.ts e2e/dashboard.spec.ts e2e/onboarding.spec.ts" }],
    ["hotfix: docs only stays none", c(["docs/x.md"], { hotfix: true }), { e2e_scope: "none", hotfix_specs: "" }],
    ["hotfix + lockfile stays full", c(["pnpm-lock.yaml", "apps/web/components/custom-domain-wizard.tsx"], { hotfix: true }), { e2e_scope: "full", hotfix_specs: "", lane: "high" }],
    ["hotfix label overrides high", c(["packages/pod-agent/src/server.ts"], { hotfix: true }), { lane: "low", e2e_scope: "hotfix" }],
        ["hotfix ignored on push (--all)", c(["apps/web/components/custom-domain-wizard.tsx"], { all: true, hotfix: true }), { e2e_scope: "full", hotfix_specs: "" }],
  ];
  let bad = 0;
  for (const [name, got, want] of cases) {
    for (const [k, v] of Object.entries(want)) {
      if (got[k] !== v) (bad++, console.error(`FAIL ${name}: ${k}=${JSON.stringify(got[k])}, want ${JSON.stringify(v)}`));
    }
    if (!bad) console.log(`ok   ${name}: ${JSON.stringify(got)}`);
  }
  // Every spec the map names must exist: a renamed spec would otherwise silently drop out of the lane.
  const e2eDir = join(ROOT, "apps/web/e2e");
  const names = new Set([...AREAS.flatMap(([, n]) => n), ...FLOOR]);
  for (const n of names) if (!existsSync(join(e2eDir, `${n}.spec.ts`))) (bad++, console.error(`FAIL hotfix map names a missing spec: ${n}`));
  if (bad) process.exit(1);
  console.log(`affected self-test: ${cases.length} cases pass; hotfix map: ${names.size} specs exist`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes("--self-test")) selfTest();
  else {
    const out = classify(readFileSync(0, "utf8").split("\n"), { all: process.argv.includes("--all"), hotfix: process.argv.includes("--hotfix") });
    for (const [k, v] of Object.entries(out)) console.log(`${k}=${v}`);
  }
}
