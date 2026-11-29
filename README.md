# postmortem

An incident and log analysis agent. Feed it structured logs from a
multi-service incident and it reconstructs what happened: a chronological
timeline, error clusters, a ranked set of root-cause hypotheses with
evidence links to specific log lines, and a drafted postmortem report
in Markdown.

Built by Anshuman Singhal as a portfolio project demonstrating the
pattern a forward deployed engineer needs in customer incident work:
normalize messy operational data before reasoning over it, separate
chronology from diagnosis, make every claim auditable, and measure
the diagnosis instead of asserting it.

For the full mechanics (the exact scoring arithmetic, the timeline
and clustering rules, the data model, how to add a failure family,
and the known limitations), see [ARCHITECTURE.md](ARCHITECTURE.md).

## Run it

Requirements: Node 18 or newer. Nothing to install. No API keys, no
network access.

```bash
bash demo.sh                                             # tests, one full analysis, the eval
node bin/postmortem.js fixtures                          # list the bundled incidents
node bin/postmortem.js analyze fixtures/incidents/db-pool-exhaustion.jsonl
node bin/postmortem.js analyze fixtures/incidents/memory-leak-crashloop.jsonl --out report.md
node bin/postmortem.js analyze fixtures/incidents/disk-full.jsonl --json
node bin/postmortem.js eval                              # fixture eval, writes eval/results/latest.json
node --test "tests/**/*.test.js"                         # 28 tests
```

Analyze any log file of your own the same way. Input is JSON lines
(`{"ts", "service", "level", "msg", ...}`) or a plain text format
(`<iso-timestamp> <LEVEL> <service> <message>`). Malformed lines are
skipped and counted in the report, never silently dropped.

## What the report contains

For the database pool fixture, the summary reads (abbreviated):

```
Most likely root cause: Database connection pool exhaustion
(confidence: high, score 490, 29 supporting log lines, first evidence at line 8)
```

The full Markdown report has eight sections: summary, impact (window,
error and warning counts, services, peak error minute, whether recovery
was observed), a milestone timeline (first warning, first error,
escalation to a second service, peak, last error, recovery), error
clusters ranked by count, every ranked hypothesis with its reasoning
and its evidence quoted with line numbers, contributing factors,
action items specific to the failure family, and an evidence appendix
with the first error, escalation, and recovery events verbatim.

## How it works

Five stages, each a small module with its own tests (src/):

1. Parse (parser.js). JSON lines and the text fallback normalize into
   one Event model. Every event keeps its 1-based source line number:
   that number is the audit trail for everything downstream.
2. Timeline (timeline.js). Events are sorted and milestones derived:
   first warning, first error, escalation (first error in a second
   service, or an error burst), peak error minute, and recovery. An
   explicit recovery signal (recovered, healthy, restored) is preferred
   over a stray success line on an unaffected path.
3. Cluster (cluster.js). ERROR, FATAL, and WARN events are grouped by
   a normalized signature (ids, numbers, IPs, and UUIDs replaced with
   placeholders) plus service, so forty copies of one failure count
   as one cluster of forty, not forty separate facts.
4. Diagnose (diagnose.js). A catalog of six failure families (database
   pool exhaustion, bad deploy, disk full, upstream dependency outage,
   memory leak OOM, cache stampede), each with message patterns of
   different specificity, origin services, written reasoning, and
   action items. Scoring is integer and deterministic, and biased
   toward earliness on purpose: matching events at or before the
   escalation point get a bonus, because in real incidents the cause
   is quiet and early while symptoms are loud and late. A hypothesis
   with no evidence is excluded; if nothing matches, the largest
   error cluster is reported as an unclassified lead rather than a
   invented cause.
5. Report (report.js). Pure rendering of the analysis object. It
   re-scores nothing, so the numbers a reader sees are the numbers
   the diagnoser produced.

## The six fixture incidents

Simulated, multi-service, 57 to 69 log lines each, generated
deterministically by scripts/generate-fixtures.js and committed as
files under fixtures/incidents/. Each story includes normal traffic
before and after, warning signals before the first error where the
failure mode has them, a realistic secondary signal that scores as a
runner-up hypothesis, and a visible recovery tail.

| Fixture | Labeled root cause | Origin service |
|---|---|---|
| db-pool-exhaustion.jsonl | Database connection pool exhaustion | checkout-service |
| bad-deploy-cascade.jsonl | Bad deploy causing cascading errors | checkout-service |
| disk-full.jsonl | Disk full on a service host | media-service |
| upstream-outage.jsonl | Upstream dependency outage | payment-service |
| memory-leak-crashloop.jsonl | Memory leak leading to OOM crash loop | recommendation-service |
| cache-stampede.jsonl | Cache stampede after hot key expiry | redis-cache |

## Fixture eval (all numbers fixture-based)

Labels in fixtures/labels.json were authored with each fixture story.
The eval runner (eval/run-eval.js) runs the full pipeline on each
fixture and checks the rank of the labeled root cause. Latest results,
from eval/results/latest.json:

- Top-1 root-cause accuracy: 100 percent (6 of 6), fixture-based
- Top-3 root-cause accuracy: 100 percent (6 of 6), fixture-based
- Mean reciprocal rank: 1.0, fixture-based

Read those numbers the way they are labeled. The set is small (n = 6)
and self-authored: the fixtures and the hypothesis catalog were written
for the same six failure families, so a perfect score mainly proves
the pipeline implements its stated reasoning faithfully and that the
earliness bias separates an early cause from louder downstream
symptoms and from a deliberate secondary signal in each fixture (every
fixture ranks exactly one runner-up, with the true cause ahead by a
wide margin, scores 344 to 586 against 16 to 30). It does not prove
the system would diagnose a real outage. Extending the catalog means
adding a family, a labeled fixture with competing signals, and
re-running the eval; the integration tests lock the reported numbers
to what the runner actually measures.

## Tech stack

- Node 18 or newer, standard library only (fs, path, url), built-in
  node:test runner. Zero dependencies, no build step, no database.
- Deterministic core only. No language model anywhere in the path:
  the same log file produces a byte-identical report on every run,
  which an integration test verifies.
- CLI-first: analyze, eval, and fixtures subcommands in
  bin/postmortem.js, with a --json mode on analyze and eval for
  piping into other tools.

## What a recruiter should notice

- Auditable by construction: every hypothesis in the report cites
  event ids and source line numbers, and a unit test asserts that
  every evidence reference resolves to a real parsed event.
- Earliness over volume: the scoring rule that does the real work is
  the escalation-point bonus, the formal version of what a good
  incident responder does instinctively (find the first error, not
  the loudest one).
- Separation of concerns: the parser cannot sort, the timeline cannot
  diagnose, the reporter cannot re-score. Each stage is testable on
  its own inputs, and labels never leak into the analysis path (the
  eval reads labels, the pipeline never does).
- Honest failure modes: error-free logs produce a report that says
  so and proposes no root cause; unmatched errors produce an
  unclassified lead, not a confident guess; missing recovery is
  reported as not observed.
- The eval is part of the product: one command reproduces the README
  numbers and writes them to eval/results/latest.json.

## Project layout

PLAN.md is the build specification and carries the Build Log.
ARCHITECTURE.md is the deep dive into how the system works.
Source lives in src/ (the five stages plus the orchestrator),
fixtures/ (incidents and labels), eval/ (runner and results),
scripts/ (the deterministic fixture generator), tests/ (28 tests
across parser, timeline, cluster, diagnose, report, and integration),
and bin/ (the CLI).

## License

MIT. See LICENSE.
