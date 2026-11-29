// integration.test.js: end-to-end over every fixture, plus the eval.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeText } from "../src/analyze.js";
import { runEval } from "../eval/run-eval.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const labels = JSON.parse(readFileSync(join(root, "fixtures", "labels.json"), "utf8"));

test("analyze runs end to end on every fixture with a ranked root cause", () => {
  for (const fx of labels.fixtures) {
    const text = readFileSync(join(root, "fixtures", "incidents", fx.file), "utf8");
    const a = analyzeText(text, fx.file);
    assert.ok(a.stats.parsedEvents >= 50, `${fx.file} has at least 50 events`);
    assert.ok(a.stats.services.length >= 3, `${fx.file} is multi-service`);
    assert.ok(a.hypotheses.length >= 1, `${fx.file} ranks a hypothesis`);
    assert.ok(a.timeline.errorCount > 0, `${fx.file} has errors`);
    assert.ok(a.clusters.length >= 3, `${fx.file} clusters errors`);
    assert.ok(a.report.length > 1000, `${fx.file} report is substantial`);
  }
});

test("determinism: two runs on one fixture produce identical JSON and report", () => {
  const text = readFileSync(join(root, "fixtures", "incidents", "upstream-outage.jsonl"), "utf8");
  const a = analyzeText(text, "upstream-outage.jsonl");
  const b = analyzeText(text, "upstream-outage.jsonl");
  assert.equal(a.report, b.report);
  assert.equal(JSON.stringify(a.hypotheses), JSON.stringify(b.hypotheses));
  assert.equal(JSON.stringify(a.timeline), JSON.stringify(b.timeline));
});

test("eval reproduces the measured fixture accuracy", () => {
  const results = runEval();
  assert.equal(results.cases, 6);
  assert.equal(results.isFixtureBased, true);
  // These assertions lock the numbers the README reports. If a scoring
  // change moves them, update the README and note it in the Build Log.
  assert.equal(results.top1Accuracy, 1);
  assert.equal(results.top3Accuracy, 1);
  for (const c of results.perCase) assert.equal(c.rankOfExpected, 1, `${c.fixture} ranks its label first`);
});

test("timeline first error belongs to the labeled origin or an upstream service for each fixture", () => {
  // A weaker, structural check: the first error should never be in the
  // api-gateway for these fixtures, because the gateway is always a
  // downstream symptom in the authored stories.
  for (const fx of labels.fixtures) {
    const text = readFileSync(join(root, "fixtures", "incidents", fx.file), "utf8");
    const a = analyzeText(text, fx.file);
    assert.notEqual(a.timeline.firstErrorService, "api-gateway", `${fx.file} first error is not the gateway`);
  }
});
