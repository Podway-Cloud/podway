// Generate answers for the /business agreement writer: every case x every model, with the LIVE
// system prompt (read from apps/web/lib/landing-agreement.ts, so the eval never drifts from prod).
// No judge here: Claude Code judges the answers blind (see JUDGE.md).
// Usage: OPENROUTER_API_KEY=… [MODELS=a,b] node evals/landing-agreement/run.mjs <out-dir>
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";

const here = path.dirname(new URL(import.meta.url).pathname);
const outDir = process.argv[2];
const KEY = process.env.OPENROUTER_API_KEY;
if (!outDir || !KEY) throw new Error("usage: OPENROUTER_API_KEY=… node run.mjs <out-dir>");
mkdirSync(outDir, { recursive: true });

const src = readFileSync(path.join(here, "../../apps/web/lib/landing-agreement.ts"), "utf8");
const SYSTEM = src.match(/export const SYSTEM_PROMPT = `([\s\S]*?)`;/)?.[1];
if (!SYSTEM) throw new Error("SYSTEM_PROMPT not found in apps/web/lib/landing-agreement.ts");
const MODELS = (process.env.MODELS ?? "anthropic/claude-haiku-5.5,anthropic/claude-sonnet-5.5").split(",");
const cases = readFileSync(path.join(here, "cases.jsonl"), "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));

async function chat(model, prompt) {
  const t0 = Date.now();
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json", "X-Title": "podway agreement eval" },
      body: JSON.stringify({
        model,
        messages: [{ role: "system", content: SYSTEM }, { role: "user", content: prompt }],
        max_tokens: 3000, temperature: 0.3, usage: { include: true }, reasoning: { effort: "low", exclude: true },
      }),
    });
    if (res.ok) {
      const j = await res.json();
      return { text: j.choices?.[0]?.message?.content ?? "", ms: Date.now() - t0, cost: j.usage?.cost ?? null };
    }
    if (attempt === 2) return { text: "", ms: Date.now() - t0, cost: null, error: `${res.status}` };
    await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
  }
}

const jobs = cases.flatMap((c) => MODELS.map((m) => ({ c, m })));
const results = [];
let i = 0;
await Promise.all(Array.from({ length: 4 }, async () => {
  while (i < jobs.length) {
    const { c, m } = jobs[i++];
    const r = await chat(m, c.prompt);
    results.push({ id: c.id, model: m, answer: r.text, ms: r.ms, cost: r.cost, error: r.error ?? null });
    process.stdout.write(".");
  }
}));
writeFileSync(path.join(outDir, "results.json"), JSON.stringify(results, null, 1));
console.log(`\n${results.length} answers → ${outDir}/results.json`);
