#!/usr/bin/env node
// Post-build guard: every client chunk must PARSE on Safari 15 / iOS 15 (an iPad Air 2's ceiling).
// One SyntaxError in a shared chunk kills hydration on that device: the page renders, nothing is
// clickable (owner report, 2026-12-12 — a class `static {}` block in Next's app-router chunk).
// The fix is the `browserslist` in package.json; this script stops it regressing.
// Flags syntax newer than Safari 15: class static blocks (16.4), RegExp lookbehind (16.4),
// RegExp `v` flag (17), and runtime APIs iOS 15 lacks (Object.groupBy, Promise.withResolvers,
// Array.fromAsync, the ES2025 Set methods) outside the polyfills chunk.
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { parse } from "acorn";

const root = process.argv[2] ?? path.join(import.meta.dirname, "..", ".next", "static");
const files = [];
(function walk(d) {
  for (const n of readdirSync(d)) {
    const p = path.join(d, n);
    if (statSync(p).isDirectory()) walk(p);
    else if (p.endsWith(".js")) files.push(p);
  }
})(root);
if (!files.length) { console.error(`check-legacy-syntax: no .js under ${root} — build first`); process.exit(2); }

const API = /\b(Object\.groupBy|Map\.groupBy|Promise\.withResolvers|Array\.fromAsync)\b|\.(union|intersection|symmetricDifference|isSubsetOf|isSupersetOf|isDisjointFrom)\(/g;
const problems = [];
for (const f of files) {
  const src = readFileSync(f, "utf8");
  const rel = path.relative(root, f);
  const hit = (pos, what) => problems.push(`${rel}:${pos}  ${what}  …${src.slice(Math.max(0, pos - 40), pos + 40).replace(/\s+/g, " ")}…`);
  let ast;
  try { ast = parse(src, { ecmaVersion: "latest", sourceType: "script", allowHashBang: true }); }
  catch { ast = parse(src, { ecmaVersion: "latest", sourceType: "module", allowHashBang: true }); }
  (function visit(node) {
    if (!node || typeof node.type !== "string") return;
    if (node.type === "StaticBlock") hit(node.start, "class static block (Safari 16.4+)");
    if (node.regex) {
      if (/\(\?<[=!]/.test(node.regex.pattern)) hit(node.start, "RegExp lookbehind (Safari 16.4+)");
      if (node.regex.flags.includes("v")) hit(node.start, "RegExp v flag (Safari 17+)");
    }
    for (const k in node) {
      const v = node[k];
      if (Array.isArray(v)) v.forEach(visit); else if (v && typeof v === "object") visit(v);
    }
  })(ast);
  // ponytail: text match, not a type-aware check; a false hit (e.g. a custom .union() method) gets an allowlist when one shows up.
  // A call behind a feature-detect (`"intersection"in new Set`, as some libs ship) is fine on iOS 15.
  if (!/polyfills/.test(rel)) for (const m of src.matchAll(API)) {
    const name = m[0].replace(/^\.|\($/g, "").split(".").pop();
    if (!src.includes(`"${name}"in`)) hit(m.index, `runtime API ${m[0]} (not in iOS 15)`);
  }
}
if (problems.length) {
  console.error(`check-legacy-syntax: ${problems.length} problem(s) in ${files.length} chunks — iOS 15 Safari would fail to hydrate:\n  ${problems.join("\n  ")}`);
  process.exit(1);
}
console.log(`check-legacy-syntax: ${files.length} client chunks OK for Safari 15 / iOS 15`);
