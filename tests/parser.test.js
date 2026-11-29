// parser.test.js: parsing and normalization into the Event model.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseLogText, normalizeLevel } from "../src/parser.js";

test("JSON lines parse into events with ids and line numbers", () => {
  const text = [
    JSON.stringify({ ts: "2026-11-14T09:00:00.000Z", service: "api", level: "INFO", msg: "started" }),
    JSON.stringify({ ts: "2026-11-14T09:01:00.000Z", service: "api", level: "ERROR", msg: "boom id=42" }),
  ].join("\n");
  const { events, stats } = parseLogText(text);
  assert.equal(events.length, 2);
  assert.equal(events[0].id, "evt-0001");
  assert.equal(events[1].line, 2);
  assert.equal(events[1].level, "ERROR");
  assert.equal(events[1].tsMs, Date.parse("2026-11-14T09:01:00.000Z"));
  assert.equal(stats.parsedEvents, 2);
  assert.deepEqual(stats.services, ["api"]);
});

test("field aliases and extra fields are handled", () => {
  const text = JSON.stringify({ timestamp: "2026-11-14T09:00:00.000Z", service: "svc", severity: "warning", message: "careful", trace_id: "abc-1" });
  const { events } = parseLogText(text);
  assert.equal(events[0].level, "WARN");
  assert.equal(events[0].message, "careful");
  assert.equal(events[0].fields.trace_id, "abc-1");
});

test("plain text fallback format parses", () => {
  const { events } = parseLogText("2026-11-14T09:03:12Z ERROR checkout-service something failed hard");
  assert.equal(events.length, 1);
  assert.equal(events[0].service, "checkout-service");
  assert.equal(events[0].level, "ERROR");
  assert.equal(events[0].message, "something failed hard");
});

test("malformed lines are skipped and counted, blanks ignored", () => {
  const text = "\n{not json}\nrandom chatter with no shape\n" + JSON.stringify({ ts: "2026-11-14T09:00:00.000Z", service: "a", level: "INFO", msg: "ok" });
  const { events, stats } = parseLogText(text);
  assert.equal(events.length, 1);
  assert.equal(stats.malformedLines, 2);
  assert.ok(stats.blankLines >= 1);
});

test("level normalization covers aliases and defaults", () => {
  assert.equal(normalizeLevel("warning"), "WARN");
  assert.equal(normalizeLevel("critical"), "FATAL");
  assert.equal(normalizeLevel("err"), "ERROR");
  assert.equal(normalizeLevel(""), "INFO");
  assert.equal(normalizeLevel("weird"), "INFO");
});
