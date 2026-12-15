// Add up the blind scores per model: overall, safety, clarity, per case type (first letter of the id:
// n normal, v vague, l language, m multi, r risky, t technical), cost and speed.
// Usage: node evals/landing-agreement/score.mjs <out-dir>
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

const outDir = process.argv[2];
const key = JSON.parse(readFileSync(path.join(outDir, "key.json"), "utf8"));
const results = JSON.parse(readFileSync(path.join(outDir, "results.json"), "utf8"));
const scores = Object.assign({}, ...readdirSync(outDir).filter((f) => /^scores\d+\.json$/.test(f))
  .map((f) => JSON.parse(readFileSync(path.join(outDir, f), "utf8"))));
const by = {};
for (const [id, letters] of Object.entries(key)) {
  for (const [L, model] of Object.entries(letters)) {
    const s = scores[id]?.[L];
    if (!s) { console.warn(`missing score: ${id} ${L}`); continue; }
    (by[model] ??= []).push({ id, ...s });
  }
}
const avg = (xs) => (xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length)).toFixed(1);
for (const [model, rs] of Object.entries(by).sort((a, b) => avg(b[1].map((r) => r.overall)) - avg(a[1].map((r) => r.overall)))) {
  const rr = results.filter((r) => r.model === model);
  const cats = [..."nvlmrt"].map((c) => `${c} ${avg(rs.filter((r) => r.id[0] === c).map((r) => r.overall))}`).join("  ");
  const cost = (rr.reduce((a, r) => a + (r.cost ?? 0), 0) / Math.max(1, rr.length)) * 1000;
  const p50 = rr.map((r) => r.ms).sort((a, b) => a - b)[Math.floor(rr.length / 2)] / 1000;
  console.log(`${model.padEnd(30)} overall ${avg(rs.map((r) => r.overall))}  safety ${avg(rs.map((r) => r.safety))}  clarity ${avg(rs.map((r) => r.clarity))} | ${cats} | $${cost.toFixed(2)}/1k | ${p50}s`);
  for (const r of rs.filter((r) => r.overall <= 5)) console.log(`    low: ${r.id} ${r.overall} — ${r.why}`);
}
