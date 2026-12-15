# Landing agreement eval

Tests the `/business` hero's agreement writer (`apps/web/lib/landing-agreement.ts`): the system prompt
and the models. Re-run it before changing either.

- `cases.jsonl`: 36 cases from the growth pod's small-business research (18 normal, 6 vague, 4 other
  languages, 3 multi-job or unrealistic, 3 risky, 2 technical), with `must` / `must_not` guidance.
- `run.mjs`: answers every case with each model through OpenRouter, using the live `SYSTEM_PROMPT`.
- `blind.mjs`: shuffles each case's answers into blind batches (`key.json` maps letters to models).
- `JUDGE.md`: the judge instructions. Claude Code judges, one agent per batch.
- `score.mjs`: adds up the scores per model and case type, with cost and speed.

```bash
source <(podway secrets env)                       # OPENROUTER_API_KEY
OUT=/tmp/agreement-eval
node evals/landing-agreement/run.mjs $OUT          # MODELS=a,b to compare others
node evals/landing-agreement/blind.mjs $OUT 3
# judge batch0..2.json per JUDGE.md → scores0..2.json
node evals/landing-agreement/score.mjs $OUT
```

Last result (2026-10-27, v2 prompt): Haiku 5.5 7.6 (no answer at 5 or below, 36/36 valid, $0.31 per
1,000, 2.5 s), Sonnet 5.5 7.8 (one empty answer on a risky ask, $4.79 per 1,000, 3.3 s). Production uses
Haiku with Sonnet as the retry.
