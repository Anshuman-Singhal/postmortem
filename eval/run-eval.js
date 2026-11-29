// run-eval.js: fixture eval for root-cause diagnosis.
//
// Runs the full analyze pipeline on every labeled fixture and checks
// whether the labeled root cause ranks first (top-1) or in the top
// three (top-3). Labels are read here only; the analysis pipeline
// never sees them. Results are written to eval/results/latest.json
// and printed as a table. All numbers are fixture-based (n = 6,
// simulated incidents authored for this project).

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeText } from "../src/analyze.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

export function runEval() {
  const labels = JSON.parse(readFileSync(join(root, "fixtures", "labels.json"), "utf8"));
  const cases = [];
  for (const fx of labels.fixtures) {
    const text = readFileSync(join(root, "fixtures", "incidents", fx.file), "utf8");
    const analysis = analyzeText(text, fx.file);
    const rankedIds = analysis.hypotheses.map((h) => h.id);
    const rank = rankedIds.indexOf(fx.expectedRootCause) + 1; // 0 when absent
    cases.push({
      fixture: fx.file,
      expected: fx.expectedRootCause,
      predictedTop1: rankedIds[0] || null,
      rankOfExpected: rank === 0 ? null : rank,
      top1: rank === 1,
      top3: rank >= 1 && rank <= 3,
      ranked: rankedIds.slice(0, 3),
      topScore: analysis.hypotheses.length ? analysis.hypotheses[0].score : 0,
    });
  }
  const n = cases.length;
  const top1Hits = cases.filter((c) => c.top1).length;
  const top3Hits = cases.filter((c) => c.top3).length;
  const mrr = n ? cases.reduce((sum, c) => sum + (c.rankOfExpected ? 1 / c.rankOfExpected : 0), 0) / n : 0;
  return {
    isFixtureBased: true,
    note: "Simulated incidents authored for this project (n = 6). Measures whether the system implements its stated reasoning, not real-world diagnostic accuracy.",
    cases: n,
    top1Accuracy: n ? top1Hits / n : 0,
    top3Accuracy: n ? top3Hits / n : 0,
    top1Hits, top3Hits,
    meanReciprocalRank: Math.round(mrr * 1000) / 1000,
    perCase: cases,
  };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const results = runEval();
  const outPath = join(root, "eval", "results", "latest.json");
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(results, null, 2) + "\n");

  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(results, null, 2));
  } else {
    console.log("postmortem fixture eval (fixture-based, n = " + results.cases + ")");
    console.log("");
    for (const c of results.perCase) {
      const mark = c.top1 ? "top-1" : c.top3 ? `rank ${c.rankOfExpected}` : "miss";
      console.log(`  ${c.fixture.padEnd(30)} expected ${c.expected.padEnd(28)} predicted ${(c.predictedTop1 || "none").padEnd(28)} ${mark}`);
    }
    console.log("");
    console.log(`Top-1 accuracy: ${(results.top1Accuracy * 100).toFixed(1)} percent (${results.top1Hits} of ${results.cases}), fixture-based`);
    console.log(`Top-3 accuracy: ${(results.top3Accuracy * 100).toFixed(1)} percent (${results.top3Hits} of ${results.cases}), fixture-based`);
    console.log(`Mean reciprocal rank: ${results.meanReciprocalRank}, fixture-based`);
    console.log(`Wrote ${outPath}`);
  }
}
