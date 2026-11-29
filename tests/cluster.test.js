// cluster.test.js: signature normalization and grouping.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseLogText } from "../src/parser.js";
import { clusterEvents, signatureFor, earliestErrorCluster } from "../src/cluster.js";

test("messages differing only in ids and numbers share a signature", () => {
  const a = signatureFor("request failed status=500 request=req-1021 duration_ms=5012");
  const b = signatureFor("request failed status=500 request=req-9876 duration_ms=1180");
  assert.equal(a, b);
});

test("uuids and ips are normalized away", () => {
  const a = signatureFor("call to 10.0.0.4:8080 failed id=3f2a1b0c-1111-4222-8333-444455556666");
  const b = signatureFor("call to 10.0.9.9:8080 failed id=aaaaaaaa-2222-4333-8444-555566667777");
  assert.equal(a, b);
});

test("clusters group by signature and service, INFO excluded", () => {
  const lines = [];
  for (let i = 0; i < 3; i += 1) {
    lines.push(JSON.stringify({ ts: `2026-11-14T09:0${i}:00.000Z`, service: "api", level: "ERROR", msg: `boom number ${i}` }));
  }
  lines.push(JSON.stringify({ ts: "2026-11-14T09:04:00.000Z", service: "api", level: "INFO", msg: "boom number 99" }));
  lines.push(JSON.stringify({ ts: "2026-11-14T09:05:00.000Z", service: "db", level: "ERROR", msg: "boom number 7" }));
  const clusters = clusterEvents(parseLogText(lines.join("\n")).events);
  assert.equal(clusters.length, 2);
  assert.equal(clusters[0].count, 3);
  assert.equal(clusters[0].service, "api");
  assert.equal(clusters[0].eventIds.length, 3);
});

test("earliest error cluster is the chronologically first one", () => {
  const text = [
    JSON.stringify({ ts: "2026-11-14T09:05:00.000Z", service: "api", level: "ERROR", msg: "late symptom" }),
    JSON.stringify({ ts: "2026-11-14T09:01:00.000Z", service: "db", level: "ERROR", msg: "early cause" }),
  ].join("\n");
  const clusters = clusterEvents(parseLogText(text).events);
  assert.equal(earliestErrorCluster(clusters).service, "db");
});
