// Make blind judging batches from results.json: each case's answers get shuffled letters A, B, C…;
// the letter → model key stays in key.json, which the judges never read.
// Usage: node evals/landing-agreement/blind.mjs <out-dir> [batches=3]
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const here = path.dirname(new URL(import.meta.url).pathname);
const [outDir, n = "3"] = process.argv.slice(2);
const results = JSON.parse(readFileSync(path.join(outDir, "results.json"), "utf8"));
const cases = readFileSync(path.join(here, "cases.jsonl"), "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
const batches = Array.from({ length: Number(n) }, () => []);
const key = {};
cases.forEach((c, i) => {
  const ans = results.filter((r) => r.id === c.id).sort(() => Math.random() - 0.5);
  key[c.id] = Object.fromEntries(ans.map((a, j) => [String.fromCharCode(65 + j), a.model]));
  batches[i % batches.length].push({
    id: c.id, persona: c.persona, prompt: c.prompt, must: c.must, must_not: c.must_not, notes: c.notes ?? "",
    answers: Object.fromEntries(ans.map((a, j) => [String.fromCharCode(65 + j), a.answer || "(empty)"])),
  });
});
writeFileSync(path.join(outDir, "key.json"), JSON.stringify(key, null, 1));
batches.forEach((b, i) => writeFileSync(path.join(outDir, `batch${i}.json`), JSON.stringify(b, null, 1)));
console.log(`${batches.length} batches in ${outDir}; judge each with JUDGE.md into scores<i>.json, then run score.mjs`);
