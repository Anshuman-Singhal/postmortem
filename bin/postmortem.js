#!/usr/bin/env node
// postmortem CLI: analyze a log file, run the fixture eval, or list fixtures.
//
// Usage:
//   node bin/postmortem.js analyze <log-file> [--json] [--out <file>]
//   node bin/postmortem.js eval [--json]
//   node bin/postmortem.js fixtures
//   node bin/postmortem.js help

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeText } from "../src/analyze.js";
import { runEval } from "../eval/run-eval.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function usage() {
  console.log([
    "postmortem: incident and log analysis agent",
    "",
    "Commands:",
    "  analyze <log-file> [--json] [--out <file>]   Analyze logs, print the postmortem",
    "  eval [--json]                                Run the labeled fixture eval",
    "  fixtures                                     List bundled fixture incidents and labels",
    "  help                                         Show this help",
    "",
    "Examples:",
    "  node bin/postmortem.js analyze fixtures/incidents/db-pool-exhaustion.jsonl",
    "  node bin/postmortem.js eval",
  ].join("\n"));
}

function cmdAnalyze(args) {
  const file = args.find((a) => !a.startsWith("--"));
  if (!file) { console.error("error: analyze needs a log file path"); process.exit(1); }
  const outIdx = args.indexOf("--out");
  const outFile = outIdx >= 0 ? args[outIdx + 1] : null;

  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (err) {
    console.error(`error: cannot read ${file}: ${err.message}`);
    process.exit(1);
  }

  const analysis = analyzeText(text, basename(file));
  if (!analysis.stats.parsedEvents) {
    console.error("error: no log events could be parsed from that file");
    process.exit(2);
  }

  if (args.includes("--json")) {
    const { report, ...rest } = analysis;
    console.log(JSON.stringify(rest, null, 2));
    return;
  }
  if (outFile) {
    writeFileSync(outFile, analysis.report);
    console.log(`Wrote postmortem to ${outFile} (root cause: ${analysis.rootCause ? analysis.rootCause.title : "none classified"})`);
    return;
  }
  console.log(analysis.report);
}

function cmdEval(args) {
  const results = runEval();
  if (args.includes("--json")) { console.log(JSON.stringify(results, null, 2)); return; }
  console.log("postmortem fixture eval (fixture-based, n = " + results.cases + ")");
  console.log("");
  for (const c of results.perCase) {
    const mark = c.top1 ? "top-1" : c.top3 ? `rank ${c.rankOfExpected}` : "miss";
    console.log(`  ${c.fixture.padEnd(30)} expected ${c.expected.padEnd(28)} predicted ${(c.predictedTop1 || "none").padEnd(28)} ${mark}`);
  }
  console.log("");
  console.log(`Top-1 accuracy: ${(results.top1Accuracy * 100).toFixed(1)} percent (${results.top1Hits} of ${results.cases}), fixture-based`);
  console.log(`Top-3 accuracy: ${(results.top3Accuracy * 100).toFixed(1)} percent (${results.top3Hits} of ${results.cases}), fixture-based`);
}

function cmdFixtures() {
  const labels = JSON.parse(readFileSync(join(root, "fixtures", "labels.json"), "utf8"));
  console.log("Bundled fixture incidents (labels are ground truth for the eval):");
  for (const fx of labels.fixtures) {
    console.log(`  fixtures/incidents/${fx.file.padEnd(30)} root cause: ${fx.expectedRootCause} (origin: ${fx.originService})`);
  }
}

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === "analyze") cmdAnalyze(rest);
else if (cmd === "eval") cmdEval(rest);
else if (cmd === "fixtures") cmdFixtures();
else if (cmd === "help" || cmd === "--help" || cmd === "-h" || !cmd) usage();
else { console.error(`error: unknown command "${cmd}"`); usage(); process.exit(1); }
