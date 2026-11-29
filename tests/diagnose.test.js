// diagnose.test.js: hypothesis ranking, evidence, and the earliness bias.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseLogText } from "../src/parser.js";
import { buildTimeline } from "../src/timeline.js";
import { clusterEvents } from "../src/cluster.js";
import { diagnose } from "../src/diagnose.js";

function run(lines) {
  const { events } = parseLogText(lines.join("\n"));
  const tl = buildTimeline(events);
  const clusters = clusterEvents(tl.sorted);
  return { hypotheses: diagnose(tl.sorted, tl, clusters), events, tl };
}
const j = (ts, service, level, msg) => JSON.stringify({ ts, service, level, msg });

test("disk pattern ranks disk-full first on a synthetic ENOSPC set", () => {
  const { hypotheses } = run([
    j("2026-11-14T09:00:00.000Z", "media-service", "WARN", "disk usage at 91 percent on volume /data"),
    j("2026-11-14T09:01:00.000Z", "media-service", "ERROR", "upload failed: No space left on device (ENOSPC)"),
    j("2026-11-14T09:02:00.000Z", "api-gateway", "ERROR", "request failed status=500 path=/upload"),
  ]);
  assert.equal(hypotheses[0].id, "disk-full");
});

test("every hypothesis evidence reference resolves to a real event and line", () => {
  const { hypotheses, events } = run([
    j("2026-11-14T09:00:00.000Z", "checkout-service", "ERROR", "connection pool exhausted: timeout waiting for a connection"),
    j("2026-11-14T09:01:00.000Z", "api-gateway", "ERROR", "request failed status=500"),
  ]);
  const byId = new Map(events.map((e) => [e.id, e]));
  assert.ok(hypotheses.length >= 1);
  for (const h of hypotheses) {
    assert.ok(h.evidence.length >= 1, `${h.id} has evidence`);
    for (const e of h.evidence) {
      assert.ok(byId.has(e.eventId), `evidence ${e.eventId} resolves`);
      assert.equal(byId.get(e.eventId).line, e.line);
    }
  }
});

test("earliness beats volume: one early cause outranks many late symptom matches", () => {
  // One early pool error in checkout, then a burst of gateway lines
  // that mention a connection pool timeout only as downstream context
  // would be symptoms. Here the gateway lines are generic 500s, so the
  // pool hypothesis must still win on the single early specific error
  // plus its warning, against a large generic cluster.
  const lines = [
    j("2026-11-14T09:00:00.000Z", "postgres", "WARN", "connection pool usage at 88 percent: active=44 pool size=50"),
    j("2026-11-14T09:01:00.000Z", "checkout-service", "ERROR", "connection pool exhausted: timeout waiting for a connection after 5000ms"),
  ];
  for (let i = 0; i < 12; i += 1) {
    lines.push(j(`2026-11-14T09:0${2 + Math.floor(i / 6)}:1${i % 10}.000Z`, "api-gateway", "ERROR", `request failed status=500 path=/checkout n=${i}`));
  }
  const { hypotheses } = run(lines);
  assert.equal(hypotheses[0].id, "db-pool-exhaustion");
});

test("zero-match hypotheses are excluded and unmatched errors get the fallback", () => {
  const { hypotheses } = run([
    j("2026-11-14T09:00:00.000Z", "api", "ERROR", "something entirely novel broke in a strange way"),
    j("2026-11-14T09:01:00.000Z", "api", "ERROR", "something entirely novel broke in a strange way"),
  ]);
  assert.equal(hypotheses.length, 1);
  assert.equal(hypotheses[0].id, "unclassified-service-errors");
});

test("deploy correlation ranks bad-deploy first", () => {
  const { hypotheses } = run([
    j("2026-11-14T09:00:00.000Z", "checkout-service", "INFO", "deployed version v2.14.0 is live: deployment completed for checkout-service"),
    j("2026-11-14T09:02:00.000Z", "checkout-service", "ERROR", "TypeError: Cannot read properties of null (reading 'x') at app.js:10"),
    j("2026-11-14T09:03:00.000Z", "api-gateway", "ERROR", "request failed status=500 path=/checkout"),
  ]);
  assert.equal(hypotheses[0].id, "bad-deploy");
});
