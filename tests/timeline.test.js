// timeline.test.js: chronological milestones.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseLogText } from "../src/parser.js";
import { buildTimeline } from "../src/timeline.js";

function ev(ts, service, level, msg) {
  return JSON.stringify({ ts, service, level, msg });
}

test("first error, first warning, and duration are identified", () => {
  const text = [
    ev("2026-11-14T09:00:00.000Z", "api", "INFO", "request completed status=200"),
    ev("2026-11-14T09:01:00.000Z", "db", "WARN", "slow query"),
    ev("2026-11-14T09:02:00.000Z", "db", "ERROR", "query failed"),
    ev("2026-11-14T09:05:00.000Z", "api", "INFO", "request completed status=200"),
  ].join("\n");
  const tl = buildTimeline(parseLogText(text).events);
  assert.equal(tl.durationSec, 300);
  assert.equal(tl.firstErrorService, "db");
  assert.ok(tl.firstWarnId);
  assert.equal(tl.errorCount, 1);
});

test("escalation fires when a second service starts erroring", () => {
  const text = [
    ev("2026-11-14T09:00:00.000Z", "svc-a", "ERROR", "a failed"),
    ev("2026-11-14T09:01:00.000Z", "svc-b", "ERROR", "b failed downstream"),
    ev("2026-11-14T09:02:00.000Z", "svc-a", "INFO", "service healthy again"),
  ].join("\n");
  const tl = buildTimeline(parseLogText(text).events);
  const esc = tl.sorted.find((e) => e.id === tl.escalationId);
  assert.equal(esc.service, "svc-b");
});

test("recovery is detected after the last error, and absence is honest", () => {
  const withRecovery = [
    ev("2026-11-14T09:00:00.000Z", "svc-a", "ERROR", "a failed"),
    ev("2026-11-14T09:03:00.000Z", "svc-a", "INFO", "service recovered and healthy"),
  ].join("\n");
  assert.equal(buildTimeline(parseLogText(withRecovery).events).hasRecovery, true);

  const noRecovery = [
    ev("2026-11-14T09:00:00.000Z", "svc-a", "ERROR", "a failed"),
    ev("2026-11-14T09:03:00.000Z", "svc-a", "INFO", "still investigating"),
  ].join("\n");
  assert.equal(buildTimeline(parseLogText(noRecovery).events).hasRecovery, false);
});

test("out-of-order input is sorted and peak minute is computed", () => {
  const text = [
    ev("2026-11-14T09:02:30.000Z", "api", "ERROR", "third"),
    ev("2026-11-14T09:02:10.000Z", "api", "ERROR", "first"),
    ev("2026-11-14T09:02:50.000Z", "api", "ERROR", "fourth"),
    ev("2026-11-14T09:09:00.000Z", "api", "INFO", "later"),
  ].join("\n");
  const tl = buildTimeline(parseLogText(text).events);
  assert.equal(tl.sorted[0].message, "first");
  assert.equal(tl.peak.errorCount, 3);
  assert.ok(tl.peak.minute.startsWith("2026-11-14T09:02"));
});

test("empty and error-free inputs are safe", () => {
  const empty = buildTimeline([]);
  assert.equal(empty.errorCount, 0);
  assert.equal(empty.firstErrorId, null);
  const calm = buildTimeline(parseLogText(ev("2026-11-14T09:00:00.000Z", "api", "INFO", "all good")).events);
  assert.equal(calm.errorCount, 0);
  assert.equal(calm.hasRecovery, false);
});
