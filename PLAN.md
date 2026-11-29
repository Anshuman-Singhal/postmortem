# Postmortem: PLAN.md

Project: postmortem, an incident and log analysis agent
Owner: Anshuman Singhal
Status: Build plan, written before code
Location: ~/workspace/goals/fde-job-search/files/portfolio-projects/postmortem/
Date: 2026-11-28

---

## 1. Overview

### 1.1 One-line description

postmortem takes structured logs from a multi-service incident, builds a
chronological timeline, clusters errors by signature, ranks root-cause
hypotheses with auditable evidence links to specific log lines, and drafts
a complete postmortem report in Markdown.

### 1.2 The problem it demonstrates

When an incident ends, the hard work is reconstruction: which service
failed first, which errors are causes and which are downstream symptoms,
and what evidence supports the story. Engineers do this by hand, paging
through logs from five services at once, and the resulting postmortem
often asserts a root cause with no traceable link back to the logs.

Forward deployed engineers do this work inside customer systems under
time pressure. postmortem demonstrates the disciplined version:

1. Normalize heterogeneous logs into one event model before reasoning.
2. Separate chronology (what happened when) from diagnosis (why).
3. Cluster before concluding, so repeated symptoms do not outvote a
   single early cause.
4. Rank hypotheses, never assert one, and attach every hypothesis to
   the exact log lines that support it.
5. Measure diagnosis accuracy on labeled fixtures instead of asserting
   quality, and label every number as fixture-based.

### 1.3 Goals

- G1. CLI-first, zero dependencies, zero network, zero API keys.
  `analyze <log-file>` prints a postmortem. `eval` prints accuracy.
- G2. Auditable by construction. Every root-cause hypothesis carries
  evidence references (event ids and source line numbers). A claim
  with no evidence cannot be ranked first.
- G3. Deterministic core. Same log file, same timeline, same clusters,
  same ranking, same report, on every run. No randomness, no clock
  inside the analysis functions (timestamps come from the logs).
- G4. Multi-service correlation. Fixtures span 3 to 5 services per
  incident so that first-error ordering and cascade detection matter.
- G5. Honest eval. Labeled fixtures with known root causes, a runner
  that reports top-1 and top-3 accuracy as actually measured, and
  those numbers copied verbatim into the README as fixture-based.
- G6. Repo-grade presentation. README, tests, one-command demo,
  clean commented code a co-editor can follow.

### 1.4 Non-goals

- NG1. No live model mode. A deterministic rule and scoring core only.
  No half-live LLM path.
- NG2. No log ingestion daemon, no streaming, no database. Input is
  a file. Output is stdout, Markdown, or JSON.
- NG3. No claim of real-world diagnostic accuracy. Fixtures are
  simulated incidents authored for this project. Accuracy on them
  measures whether the system implements its own reasoning, not
  whether it would diagnose a real outage.
- NG4. No web UI in v1. The CLI and the Markdown report are the product.

---

## 2. Architecture

### 2.1 Pipeline

```
  log file (.jsonl or plain text)
       |
       v
  parser.js      Parse and normalize into Event records
       |
       v
  timeline.js    Sort, find first error, escalation, peak, recovery
       |
       v
  cluster.js     Group errors by normalized signature and service
       |
       v
  diagnose.js    Score a catalog of root-cause hypotheses against
                 the events, clusters, and timeline; rank them
       |
       v
  report.js      Render the postmortem as Markdown (and JSON)
       |
       v
  analyze.js     Orchestrator: wires the five stages, no logic of
                 its own beyond ordering and assembly
```

### 2.2 Components

| Component | File | Responsibility | Must not do |
|---|---|---|---|
| CLI | bin/postmortem.js | Arg parsing, subcommands (analyze, eval, fixtures), exit codes | Analysis logic |
| Parser | src/parser.js | Parse JSON lines and a plain text fallback format, normalize levels, assign event ids and line numbers, skip and count malformed lines | Sorting or diagnosis |
| Timeline | src/timeline.js | Chronological milestones: start, first warning, first error, escalation (first error in a second service, or error burst), peak minute, recovery start, end, duration | Guessing causes |
| Clusterer | src/cluster.js | Normalize messages into signatures (strip ids, numbers, durations, IPs), group ERROR and WARN events by signature plus service, rank clusters by count and earliness | Ranking root causes |
| Diagnoser | src/diagnose.js | Hypothesis catalog, per-hypothesis matchers and scoring, evidence collection, confidence banding, contributing factor extraction | Rendering |
| Reporter | src/report.js | Markdown postmortem: summary, impact, timeline, clusters, ranked hypotheses with evidence, root cause, contributing factors, action items, evidence appendix | Re-scoring anything |
| Orchestrator | src/analyze.js | Run the stages in order, assemble the Analysis object | Duplicating stage logic |
| Eval runner | eval/run-eval.js | Run analyze on every labeled fixture, compare top hypotheses to labels, compute top-1 and top-3 accuracy, write eval/results/latest.json | Reading labels inside the analysis path (labels never leak into diagnose) |
| Fixture generator | scripts/generate-fixtures.js | Author the simulated incident logs deterministically so fixtures are reproducible and reviewable | Being required at runtime (fixtures are committed files) |

### 2.3 Data model

Event (parser output, the common model):

```json
{
  "id": "evt-0007",
  "line": 7,
  "timestamp": "2026-11-14T09:03:12.000Z",
  "tsMs": 1763110992000,
  "service": "checkout-service",
  "level": "ERROR",
  "message": "string, as logged",
  "fields": { "any": "extra structured fields from the log line" }
}
```

Levels normalize to DEBUG, INFO, WARN, ERROR, FATAL. Unknown levels
become INFO and are counted in parse stats.

Timeline (timeline.js output):

```json
{
  "start": "ISO or null", "end": "ISO or null", "durationSec": 0,
  "firstWarn": "event id or null", "firstError": "event id or null",
  "escalation": "event id or null, first error in a second distinct service or start of an error burst",
  "peak": { "minute": "ISO minute", "errorCount": 0 },
  "recoveryStart": "event id or null, first INFO success or health event after the last error",
  "milestones": [{ "kind": "string", "eventId": "string", "at": "ISO", "label": "string" }]
}
```

Cluster:

```json
{
  "id": "cl-1", "signature": "string", "service": "string",
  "level": "ERROR", "count": 0, "firstEventId": "string",
  "lastEventId": "string", "eventIds": ["string"], "sample": "string"
}
```

Hypothesis:

```json
{
  "id": "db-pool-exhaustion",
  "title": "Database connection pool exhaustion",
  "score": 0,
  "confidence": "high | medium | low",
  "evidence": [{ "eventId": "string", "line": 0, "service": "string", "quote": "string" }],
  "reasoning": "string, why this pattern points at this cause",
  "actionItems": ["string"]
}
```

Analysis (analyze.js output): `{ source, stats, events, timeline,
clusters, hypotheses, rootCause (hypotheses[0] or null),
contributingFactors, summary }`.

### 2.4 Diagnosis scoring (deterministic)

The catalog holds one entry per root-cause family (Section 3.2).
Each entry defines: message patterns (regular expressions over the
lowercased message), origin services (services where the cause would
appear first), and a base weight per pattern.

Scoring per hypothesis, all integer and reproducible:

- Each matching event adds: level weight (FATAL 5, ERROR 4, WARN 2,
  INFO 1) times pattern weight (specific patterns weigh more than
  generic ones, for example "connection pool exhausted" over "timeout").
- Earliness bonus: a matching event at or before the first error in
  any other service adds 6. Causes precede symptoms; the bonus is
  what lets one early pool error outrank forty downstream 500s.
- Origin bonus: a matching event in an origin service adds 3.
- Cluster bonus: if the largest matching cluster is also the earliest
  error cluster, add 5.
- Hypotheses with zero matching events score 0 and are excluded.
- Ranking is score descending, ties broken by earliest evidence,
  then by catalog order. Confidence band: high when the top score
  is at least 1.6 times the runner-up and at least 20 points,
  medium when it leads at all and reaches 10 points, else low.

Contributing factors are drawn from: the runner-up hypotheses that
still scored, the largest downstream symptom cluster, and timeline
facts (for example a deploy inside the incident window). They are
reported as factors, never merged into the root cause.

### 2.5 Action items

Each catalog entry carries 3 to 5 concrete action items written for
that failure family (alerts, limits, runbooks, code changes). The
report lists the root cause items first, then one item per
contributing factor. Generic items (write the postmortem, add a
timeline review) close the list.

---

## 3. Data fixtures

### 3.1 Format

JSON lines, one event per line:
`{ "ts": "...", "service": "...", "level": "...", "msg": "...", ... }`
The parser also accepts a plain text fallback:
`2026-11-14T09:03:12Z ERROR checkout-service message here`.

### 3.2 Incident set (six labeled fixtures)

| Fixture | Root cause label | Services | Story |
|---|---|---|---|
| db-pool-exhaustion.jsonl | db-pool-exhaustion | api-gateway, checkout-service, postgres, worker | A reporting job opens long transactions, the pool drains, checkout times out waiting for connections, the gateway returns 500s, then the job is killed and the pool recovers |
| bad-deploy-cascade.jsonl | bad-deploy | api-gateway, checkout-service, inventory-service, auth-service | Deploy of checkout v2.14.0 introduces a null handling bug, checkout 500s cascade to the gateway and inventory, rollback restores service |
| disk-full.jsonl | disk-full | api-gateway, media-service, postgres, worker | Log growth fills the disk on the media and database host, writes fail with ENOSPC, uploads and then checkouts fail, cleanup recovers |
| upstream-outage.jsonl | upstream-dependency-outage | api-gateway, checkout-service, payment-service | The external payment provider degrades, payment-service timeouts and circuit breaker trips cascade to checkout, provider recovers |
| memory-leak-crashloop.jsonl | memory-leak-oom | api-gateway, recommendation-service, worker | Recommendation service heap climbs across restarts, OOM kills repeat, gateway sheds traffic, a rollback to the prior build ends the loop |
| cache-stampede.jsonl | cache-stampede | api-gateway, product-service, redis-cache, postgres | A hot key expires during a traffic spike, cache misses stampede postgres, latency and errors climb, cache warming recovers |

Each fixture: 55 to 95 lines, normal INFO traffic before and after,
WARN signals before the first ERROR where the failure mode has them,
and a visible recovery tail. Labels live in fixtures/labels.json with
the expected root cause id, the origin service, and a one-line
rationale written when the fixture was authored.

### 3.3 Fixture generation

scripts/generate-fixtures.js authors the fixtures with small helper
functions (event emitter with a moving clock) so timestamps stay
consistent and the files stay reviewable. Running it regenerates
byte-identical fixtures. The committed .jsonl files are the source
the eval runs against.

---

## 4. Eval design

- Set: the six fixtures in Section 3.2, labels in fixtures/labels.json.
- Method: for each fixture, run the full analyze pipeline, take the
  ranked hypothesis list, and check whether the labeled root cause
  is at rank 1 (top-1) or within ranks 1 to 3 (top-3).
- Metrics: top-1 accuracy, top-3 accuracy, per-fixture rank of the
  correct hypothesis, and mean reciprocal rank as a diagnostic.
- Output: printed table plus eval/results/latest.json.
- Honesty rules: numbers in the README are copied from an actual run
  of `node eval/run-eval.js` and labeled fixture-based. The set is
  small (n = 6) and self-authored, and the README must say so. A
  miss, if one occurs, is reported, not tuned away silently: any
  scoring change after seeing eval results gets a Build Log note.

---

## 5. CLI surface

```
node bin/postmortem.js analyze <log-file> [--json] [--out <file>]
node bin/postmortem.js eval [--json]
node bin/postmortem.js fixtures
node bin/postmortem.js help
```

- analyze prints the Markdown postmortem to stdout by default.
  --json prints the full Analysis object. --out writes the report
  to a file and prints a one-line confirmation.
- eval runs the fixture eval and prints the accuracy table.
- fixtures lists the bundled incidents and their labels.
- Exit codes: 0 success, 1 usage or file error, 2 analysis found
  no events.

---

## 6. File layout

```
postmortem/
  PLAN.md            this plan, plus the Build Log (Section 8)
  README.md
  LICENSE            MIT
  package.json       type module, zero dependencies
  .gitignore
  demo.sh            tests, one fixture analysis, the eval
  bin/
    postmortem.js    CLI entry point
  src/
    parser.js
    timeline.js
    cluster.js
    diagnose.js
    report.js
    analyze.js
  fixtures/
    labels.json
    incidents/
      db-pool-exhaustion.jsonl
      bad-deploy-cascade.jsonl
      disk-full.jsonl
      upstream-outage.jsonl
      memory-leak-crashloop.jsonl
      cache-stampede.jsonl
  eval/
    run-eval.js
    results/latest.json   generated by the eval runner
  scripts/
    generate-fixtures.js
  tests/
    parser.test.js
    timeline.test.js
    cluster.test.js
    diagnose.test.js
    report.test.js
    integration.test.js
```

Stack: Node 18 or newer, standard library only (fs, path, url),
node:test for tests. No build step.

---

## 7. Test plan

- parser: JSON lines parse into the Event model with line numbers,
  plain text fallback parses, malformed lines are skipped and
  counted, level normalization, extra fields preserved.
- timeline: first error and first warning identified, escalation
  fires on a second service erroring, recovery detected after the
  last error, duration computed, empty and error-free inputs safe.
- cluster: identical messages with different ids and numbers share
  a signature, clusters count and order correctly, sample kept.
- diagnose: each fixture family pattern scores its own hypothesis
  highest on a synthetic event set, evidence references resolve to
  real event ids, earliness beats volume (one early cause event
  outranks many late symptom matches), zero-match hypotheses excluded.
- report: report contains every required section, every hypothesis
  evidence line cites a line number, action items present, no
  em dash character anywhere in generated output.
- integration: analyze runs end to end on every fixture, the eval
  runner reproduces the README numbers, determinism (two runs of
  analyze on one fixture produce identical JSON).

---

## 8. Build Log

### 2026-11-28: v1 built as planned

Built the full plan in one pass: parser, timeline, clusterer,
diagnoser with a six-family catalog, Markdown reporter, orchestrator,
CLI (analyze, eval, fixtures), fixture generator, eval runner, and
six labeled multi-service fixtures (55 to 69 lines each, 3 to 5
services per incident).

Results, all measured in this environment:

- Tests: 28 of 28 pass (`node --test "tests/**/*.test.js"`), covering
  parser, timeline, cluster, diagnose, report, and integration,
  including a determinism check (identical report and JSON across
  two runs) and an evidence-resolution check (every cited event id
  and line number resolves to a real parsed event).
- Demo: `bash demo.sh` runs the tests, a full pool-exhaustion
  analysis, and the eval, and exits 0.
- Eval (fixture-based, n = 6): top-1 accuracy 100 percent (6 of 6),
  top-3 accuracy 100 percent (6 of 6), mean reciprocal rank 1.0.
  These are the numbers in the README, copied from
  eval/results/latest.json.

Notes and deviations, recorded honestly:

- After the first eval run (also 6 of 6), the fixtures were enriched
  with a deliberate secondary signal each (for example provider-client
  pool pressure inside the upstream outage, gateway upstream timeouts
  inside the memory leak), so that every fixture now ranks exactly
  one runner-up hypothesis and the ranking and contributing-factor
  logic are genuinely exercised. Accuracy was unchanged. Winning
  scores run 344 to 586 against runner-up scores of 16 to 30.
- Recovery detection was tightened during the build: an explicit
  recovery signal is now preferred over a plain success line, after
  the pool fixture initially marked a stray gateway 200 on an
  unaffected path as the recovery point.
- The signature normalizer in cluster.js was fixed to stop eating
  the space after a number when replacing it, which had produced
  run-together signatures in the cluster table.
- `node --test` is invoked with the quoted glob
  `"tests/**/*.test.js"` (the Node 24 form used by sibling projects)
  rather than a bare directory argument.
- Fixture sizes landed at 55 to 69 events, inside the planned range
  after two rounds of enrichment.

Left open: nothing for v1. Natural next steps, not built: more
catalog families (certificate expiry, config error, queue backlog),
a JSON timeline export flag, and fixtures with two simultaneous
faults to test the contributing-factor path harder.

