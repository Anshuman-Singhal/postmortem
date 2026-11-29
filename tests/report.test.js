// report.test.js: the Markdown postmortem structure and hygiene.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeText } from "../src/analyze.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const fixture = readFileSync(join(root, "fixtures", "incidents", "disk-full.jsonl"), "utf8");

test("report contains every required section", () => {
  const { report } = analyzeText(fixture, "disk-full.jsonl");
  for (const section of ["## Summary", "## Impact", "## Timeline", "## Error clusters", "## Ranked root-cause hypotheses", "## Contributing factors", "## Action items", "## Evidence appendix"]) {
    assert.ok(report.includes(section), `missing section ${section}`);
  }
});

test("hypothesis evidence cites line numbers a reader can check", () => {
  const analysis = analyzeText(fixture, "disk-full.jsonl");
  assert.ok(analysis.report.includes(`Line ${analysis.rootCause.firstEvidenceLine}`));
  for (const h of analysis.hypotheses) {
    for (const e of h.evidence) assert.ok(Number.isInteger(e.line) && e.line >= 1);
  }
});

test("action items come from the root cause family", () => {
  const analysis = analyzeText(fixture, "disk-full.jsonl");
  assert.equal(analysis.rootCause.id, "disk-full");
  assert.ok(analysis.rootCause.actionItems.length >= 3);
  assert.ok(analysis.report.includes(analysis.rootCause.actionItems[0]));
});

test("generated output never contains an em dash", () => {
  for (const name of ["db-pool-exhaustion", "bad-deploy-cascade", "disk-full", "upstream-outage", "memory-leak-crashloop", "cache-stampede"]) {
    const text = readFileSync(join(root, "fixtures", "incidents", `${name}.jsonl`), "utf8");
    const { report } = analyzeText(text, `${name}.jsonl`);
    assert.ok(!report.includes("—"), `em dash in report for ${name}`);
    assert.ok(!report.includes("–"), `en dash in report for ${name}`);
  }
});

test("error-free logs produce an honest no-root-cause report", () => {
  const calm = [
    JSON.stringify({ ts: "2026-11-14T09:00:00.000Z", service: "api", level: "INFO", msg: "request completed status=200" }),
    JSON.stringify({ ts: "2026-11-14T09:01:00.000Z", service: "api", level: "INFO", msg: "request completed status=200" }),
  ].join("\n");
  const analysis = analyzeText(calm, "calm.jsonl");
  assert.equal(analysis.rootCause, null);
  assert.ok(analysis.report.includes("No errors were found"));
});
