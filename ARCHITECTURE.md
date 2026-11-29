# Architecture and deep dive

This file explains how postmortem actually works, down to the scoring
arithmetic and the edge cases. The README is the short version. If you
read only this file, you should be able to predict what the tool will
do with a given log file, change its behavior on purpose, and say
plainly what it cannot do.

Two older documents sit next to this one. PLAN.md is the spec written
before the code, and its Build Log records what changed during the
build. Where PLAN.md and the code disagree, the code wins and the
difference is noted at the end of this file.

## What the system does and why

The input is one log file from a multi-service incident. The output is
a Markdown postmortem: a milestone timeline, error clusters, a ranked
list of root-cause hypotheses where every entry cites the log lines
that support it, contributing factors, and action items.

The design choices all serve one idea: a root-cause claim is only
worth reading if a reviewer can check it against the original log in
seconds. That is why every event keeps its 1-based source line number
through the whole pipeline, why a hypothesis with no matching events
cannot appear in the ranking at all, and why the diagnosis is a set of
hand-written patterns and integer scores instead of a model call. The
same file always produces the same report, so a disagreement about a
diagnosis is a disagreement about rules a person can read in
src/diagnose.js, not about a prompt.

There is no language model, no network access, and no dependency
outside the Node standard library.

## Component map

| File | Responsibility |
|---|---|
| bin/postmortem.js | CLI. Parses arguments, dispatches the analyze, eval, fixtures, and help subcommands, reads and writes files, sets exit codes. Contains no analysis logic. |
| src/parser.js | Turns raw file text into Event records. Handles both input formats, normalizes levels, counts malformed and blank lines. Does not sort. |
| src/timeline.js | Sorts events by timestamp and derives milestones: first warning, first error, escalation, peak error minute, recovery. Reports chronology only. |
| src/cluster.js | Groups WARN, ERROR, and FATAL events by normalized message signature plus service and level. Also exports signatureFor, which diagnose.js reuses. |
| src/diagnose.js | The hypothesis catalog (six failure families), the scoring function, the unclassified fallback, confidence banding, and contributing-factor extraction. The largest file in the project at about 280 lines, most of it catalog data. |
| src/report.js | Renders an Analysis object as Markdown. Pure rendering: it reads scores, it never recomputes them. |
| src/analyze.js | Orchestrator. Runs the five stages in order and assembles the Analysis object. About 40 lines, no stage logic of its own. |
| eval/run-eval.js | Runs the full pipeline on each labeled fixture, compares the ranking against fixtures/labels.json, computes top-1, top-3, and mean reciprocal rank. Exports runEval for the CLI and the tests. |
| scripts/generate-fixtures.js | Generates the six fixture files deterministically. Not needed at runtime; the generated files are committed. |
| fixtures/labels.json | Ground truth for the eval: expected root-cause id, origin service, and a one-line rationale per fixture. Read by the eval and the tests only, never by the pipeline. |
| fixtures/incidents/*.jsonl | The six simulated incidents, 57 to 69 events each. |
| tests/*.test.js | 28 tests across six files, one per stage plus integration. |

## Data model

Four shapes carry everything.

Event, produced by the parser:

```json
{
  "id": "evt-0007",
  "line": 7,
  "timestamp": "2026-11-14T09:03:12.000Z",
  "tsMs": 1763110992000,
  "service": "checkout-service",
  "level": "ERROR",
  "message": "the message as logged",
  "fields": { "any": "extra JSON fields from the line, kept as-is" }
}
```

Ids are assigned in parse order (evt-0001, evt-0002, and so on), not
in time order. The line number is the position in the source file.
timestamp and tsMs are null when the log line has no parseable
timestamp.

Cluster, produced by the clusterer: id (cl-1, cl-2, ... in rank
order), signature, service, level, count, the full list of member
event ids, first and last event id and line, the earliest timestamp
seen, and sample, the first member message in the order events were
passed in. analyze.js passes chronologically sorted events, so in
practice the sample is the earliest occurrence.

Hypothesis, produced by the diagnoser: catalog id, title, integer
score, reasoning string copied from the catalog, action items copied
from the catalog, evidence (at most 8 entries, each with event id,
line, service, level, timestamp, and the quoted message),
evidenceCount (the full count before the cap of 8), and
firstEvidenceLine. Only the top-ranked hypothesis also gets a
confidence field and a signature field; the report reads confidence
from the first entry.

Analysis, produced by analyze.js: source name, parse stats, the
sorted events, a timeline summary (start, end, duration, error and
warning counts, milestone list, the ids of the first warning, first
error, escalation, and recovery events, the peak minute, and a
hasRecovery flag), clusters, hypotheses, rootCause (hypotheses[0] or
null), factors, and finally the rendered report string. Note that
buildTimeline returns the sorted array itself, but analyze.js does
not copy it into the timeline summary; the sorted events live on the
top-level events field.

## A full run, step by step

Running `node bin/postmortem.js analyze some-file.jsonl` does this:

1. The CLI reads the whole file into memory as UTF-8 text. A read
   failure prints an error and exits 1.
2. analyzeText passes the text to parseLogText, which walks the lines
   top to bottom and returns events in file order plus stats.
3. buildTimeline sorts a copy of the events and derives the
   milestones described below. From here on, every stage works on the
   sorted array, never on file order.
4. clusterEvents groups the sorted WARN, ERROR, and FATAL events.
5. diagnose scores all six catalog families against the sorted
   events, the timeline, and the clusters, and returns the ranked
   list (or the unclassified fallback, or an empty list).
6. contributingFactors looks at the runner-up hypotheses, the largest
   cluster, and the escalation fact, and returns zero or more factor
   entries.
7. renderReport turns the assembled Analysis into Markdown.
8. Back in the CLI: if no events parsed at all, it exits 2. With
   --json it prints the Analysis minus the report string. With
   --out it writes the report to the named file and prints one
   confirmation line. Otherwise it prints the report to stdout.

## The parser in detail

Two formats are accepted, decided per line:

- A line starting with `{` is parsed as JSON. Field aliases are
  accepted because real services disagree on names: ts, timestamp,
  time, or @timestamp for the timestamp; msg, message, or event for
  the message; service, app, or component for the service; level or
  severity for the level. Any other JSON fields on the line are kept
  in the event's fields object. Nothing downstream reads fields today;
  they are preserved so the data is not lost.
- Any other line is tried against the text format:
  `<timestamp> <LEVEL> <service> <message>`, where the first three
  parts are single whitespace-free tokens and the rest of the line is
  the message. A line that matches neither format is malformed.

Levels normalize through a fixed alias table: trace and debug become
DEBUG; notice and information become INFO; warning becomes WARN; err
and severe become ERROR; critical and crit become FATAL. A missing or
unrecognized level becomes INFO. That default is a real choice with a
cost: a line with a typo in its level is treated as routine traffic,
so it cannot join a cluster and scores almost nothing in diagnosis.

A line counts as malformed when JSON parsing fails, when the text
pattern does not match, or when the resulting message is empty.
Malformed lines are skipped and counted in stats.malformedLines, and
the count shows up in the report's Impact section. Blank lines are
counted separately and are not malformed. If a JSON line has no
message field at all, the raw line text itself becomes the message,
so a message-less event still carries its content.

Timestamps go through Date.parse. An unparseable timestamp does not
make the line malformed; the event is kept with a null timestamp,
which affects sorting and the time-based bonuses later.

## The timeline in detail

Sorting is by tsMs ascending. Events with null timestamps go last, in
file order. Ties on timestamp break by source line, so the sort is
total and the output is stable across runs.

Milestones, in the order the report prints them:

- Start and end: the first and last events after sorting.
- First warning and first error: the first WARN, and the first ERROR
  or FATAL, in sorted order.
- Escalation, the point where the incident stops being one service's
  problem. Two rules, tried in order: the first error whose service
  differs from the first error's service; or, if all errors stay in
  one service, the first error that begins a burst of 3 errors within
  60 seconds. If neither fires, there is no escalation milestone.
- Peak: errors are counted per clock minute (the timestamp truncated
  to YYYY-MM-DDTHH:MM) and the busiest minute is reported with its
  count. Ties go to the earliest minute encountered.
- Recovery: considered only when at least one error exists, and only
  events strictly after the last error qualify (later timestamp, or
  same timestamp and later line). Two tiers, in order: an explicit
  recovery signal, meaning the message matches words like recovered,
  healthy, restored, rollback complete, circuit breaker closed, or
  back to normal; then, only if no explicit signal exists anywhere
  after the last error, an INFO event matching a plain success pattern
  like request completed or status=200. The two tiers exist because an
  early version of this code took a stray gateway 200 on an unaffected
  path as the recovery point for the pool fixture. If neither tier
  matches, hasRecovery is false and the report says recovery was not
  observed. That is a statement about the logs, not about the real
  incident.

Duration is the difference between the sorted first and last
timestamps, in whole seconds, or 0 when either end lacks a timestamp.


## Clustering in detail

The point of clustering is to stop repetition from counting as
evidence. Forty copies of one failure should read as one cluster of
forty.

signatureFor normalizes a message in a fixed order, and the order
matters:

1. Lowercase everything.
2. UUIDs become `<uuid>`.
3. IPv4 addresses, with an optional port, become `<ip>`.
4. Double- or single-quoted strings become `<str>`.
5. Hex literals like 0x1f3a become `<hex>`.
6. A number followed by a unit (ms, sec, mb, gb, kb, bytes) becomes
   `<n>`, as one token including the space.
7. Any remaining number, with an optional unit suffix glued to it
   (ms, mb, gb, kb, %) becomes `<n>`.
8. Whitespace runs collapse to single spaces, and the result is
   truncated to 140 characters.

Quoted strings are replaced before numbers so digits inside a quoted
value disappear with the string instead of surviving as `<n>` inside
it. Truncation at 140 characters is the blunt edge of this design:
two different failures whose messages share a long identical prefix
past 140 characters will merge into one cluster.

The group key is level, service, and signature together. The same
message at WARN and at ERROR forms two clusters, and the same message
from two services forms two clusters. INFO and DEBUG events are never
clustered; clusters exist to size up failures, not traffic.

Clusters sort by count descending, then by earliest timestamp, then
by first line, and get their cl-1, cl-2 ids in that order. The report
shows at most the top 10 and notes how many were omitted.

## Diagnosis in detail

### The catalog

Six families. Each entry carries an id, a title, a list of message
patterns with weights from 2 to 5 (5 is a phrase that nearly names
the failure, 2 is a weak hint), a list of origin services where the
cause would plausibly appear first, a reasoning paragraph, and four
action items written for that family.

| Id | Origin services | Patterns |
|---|---|---|
| db-pool-exhaustion | postgres, database, db, checkout-service, product-service, worker | 7 |
| bad-deploy | checkout-service, inventory-service, product-service, recommendation-service, media-service | 5 |
| disk-full | media-service, postgres, worker, database | 6 |
| upstream-dependency-outage | payment-service, checkout-service | 7 |
| memory-leak-oom | recommendation-service, worker, product-service, checkout-service | 8 |
| cache-stampede | redis-cache, cache, product-service | 6 |

Patterns are regular expressions tested against the lowercased
message only. Service, level, and structured fields play no part in
matching, only in scoring.

### Scoring, exactly

For each family, every event in the sorted array is tested. If
several of the family's patterns match one message, only the highest
weight pattern counts for that event. Each matching event contributes:

```
contribution = levelWeight + (patternWeight * 2) + bonuses
```

- levelWeight: FATAL 5, ERROR 4, WARN 2, INFO 1, DEBUG 0.
- Earliness bonus, +6: the event's timestamp is at or before the
  escalation point, or the event is the first error. The escalation
  point is the escalation event's timestamp; when there is no
  escalation event, the first error's timestamp stands in for it.
  When neither has a timestamp, no event gets the bonus on time
  grounds, though the first error still gets it by identity.
- Origin bonus, +3: the event's service name contains one of the
  family's origin strings as a substring. This is a substring test,
  not an equality test, so the origin string "db" would match any
  service name containing those two letters. The catalog's service
  names are written to make that harmless in practice, but it is a
  loose joint and worth knowing about.

After the per-event sum, one more adjustment: if the sample message
of the earliest ERROR or FATAL cluster matches any of the family's
patterns, the family gets +5. This ties the ranking back to the
cluster stage: a family that explains the earliest loud failure gets
a nudge over one that only matches scattered lines.

A worked example. One ERROR in checkout-service, at the escalation
point, saying "connection pool exhausted: timeout waiting for a
connection", matches the weight 5 pool pattern. Its contribution to
db-pool-exhaustion is 4 + 10 + 6 + 3 = 23. A downstream gateway 500
that matches nothing contributes 0, no matter how many times it
repeats. That asymmetry is the whole diagnosis strategy: volume lives
in the cluster counts, but ranking is driven by specific wording,
earliness, and origin.

Families with a total score of 0 are excluded. The rest sort by score
descending, then by first evidence line ascending, then by catalog
order, so the ranking is fully determined.

Confidence is computed for the leader only, from the margin over the
runner-up: high when the top score is at least 20 and at least 1.6
times the runner-up score; medium when it is at least 10 and strictly
ahead; otherwise low. With no runner-up, the runner-up score is
treated as 0, so a single matched family with score 20 or more reads
as high. These thresholds are hand-set, not calibrated. Confidence
here means "the margin was wide under these rules", not a
probability.

### The fallback and contributing factors

If errors exist but no family scores above 0, diagnose returns one
synthetic hypothesis with id unclassified-service-errors and score 1:
the largest error cluster, named by its service, with that cluster's
events as evidence and action items that amount to "classify this by
hand and extend the catalog". If there are no errors at all, the list
is empty, rootCause is null, and the report says no errors were
found. The system never invents a family to fill the slot.

Contributing factors come from three sources, in order:

- Up to two runner-up hypotheses with score at least 10, each named
  as a secondary signal that may have amplified the incident or
  shares symptoms with the root cause.
- The largest cluster, when none of the leader's evidence events
  belong to it and it has at least 3 events, flagged as possibly a
  separate fault.
- A cascade note whenever the timeline has an escalation event. Since
  most multi-service incidents escalate, this note appears often; it
  is context, not a second diagnosis.

### Why these rules

Three tradeoffs are deliberate and worth stating:

- Earliness over volume. Real postmortems keep finding that the cause
  is an early, quiet line and the symptoms are late and loud. The +6
  bonus and the earliest-cluster +5 encode that. The cost: a family
  whose only evidence is genuinely early but unrelated can be
  over-promoted, and the fixture set cannot catch that, because its
  early lines are early on purpose.
- Patterns over statistics. Nothing here learns from data. A new
  failure mode is invisible until someone writes patterns for it. In
  exchange, every score can be recomputed by hand from this section
  and the catalog, and a wrong ranking points at a specific pattern
  to fix.
- One root cause, ranked alternatives. The report commits to a single
  leader and demotes everything else to ranked hypotheses and
  contributing factors. Real incidents sometimes have two independent
  faults; the largest-unexplained-cluster factor is the only place
  that possibility surfaces.

## The report

renderReport produces eight sections in fixed order: Summary, Impact,
Timeline, Error clusters, Ranked root-cause hypotheses, Contributing
factors, Action items, and Evidence appendix.

Details that are easy to miss:

- The Summary leads with the leader's title, confidence, score,
  evidence count, and first evidence line. With no errors it says so
  and proposes nothing.
- The Timeline table prints milestones, not all events. The peak row
  has no line number because it is computed, not logged.
- The Ranked hypotheses table shows every scored family, then a
  subsection per family with its reasoning and up to 8 quoted
  evidence lines. The table lists all evidence line numbers for the
  leader from the capped evidence array, so a family with 29 matching
  lines shows 8 line numbers in the table and says 29 in the summary
  count.
- Action items are the root cause family's four catalog items plus
  two fixed closing items (review the timeline with the owning teams,
  file follow-up tickets with owners and dates). Contributing
  families do not add action items.
- The Evidence appendix repeats the first error, escalation, and
  recovery events verbatim, deduplicated, so the three most load
  bearing lines can be checked without hunting through the hypothesis
  sections.
- Pipe characters in messages are escaped and newlines flattened in
  table cells, so a hostile or odd log line cannot break the Markdown
  tables.

## State and storage

There is almost no state, and none of it is hidden:

- The pipeline is a pure function from file text to Analysis. It
  keeps everything in memory: the events array, the timeline, the
  clusters, the scores. Nothing is cached between runs and there is
  no database.
- The only files the tool writes are the ones you ask for: the
  --out report file, and eval/results/latest.json. Note the asymmetry:
  latest.json is written when you run `node eval/run-eval.js`
  directly (as demo.sh does). The CLI's eval subcommand calls the
  same runEval function but only prints; it does not update the file.
- The fixtures are generated files that are committed, so the repo
  works without ever running the generator. Regenerating with
  `node scripts/generate-fixtures.js` rewrites all six files in
  place. The generator uses a moving clock per fixture and a shared
  request-id counter that keeps incrementing across fixtures in a
  fixed order, which is what makes the output byte-identical between
  runs.

Determinism follows from the above: no clock reads inside the
analysis (all times come from the logs), no randomness, no iteration
over unordered structures without a sort afterwards. An integration
test runs analyze twice on one fixture and requires identical report
text and identical JSON for hypotheses and timeline.

## Tests and eval: what they establish, and what they do not

The 28 tests split by stage:

- parser.test.js (5): JSON parsing with ids and line numbers, field
  aliases and preserved extra fields, the text fallback format,
  malformed and blank counting, level normalization including the
  unknown-level default.
- timeline.test.js (5): first error, first warning, and duration;
  escalation on a second service erroring; recovery present and
  absent; out-of-order input sorting and peak minute; empty and
  error-free inputs.
- cluster.test.js (4): messages differing only in ids and numbers
  share a signature; UUID and IP normalization; grouping by signature
  and service with INFO excluded; earliest error cluster selection.
- diagnose.test.js (5): a synthetic ENOSPC set ranks disk-full first;
  every evidence reference resolves to a real event with a matching
  line number; the earliness case, one early pool error plus warnings
  outranking a large generic 500 cluster; the unclassified fallback;
  deploy correlation ranking bad-deploy first.
- report.test.js (5): all eight sections present; evidence cites
  integer line numbers; action items come from the root cause family;
  no em dash or en dash character in any fixture report; an
  error-free log produces the honest no-root-cause wording.
- integration.test.js (4): every fixture analyzes end to end with at
  least 50 events, at least 3 services, at least 3 clusters, and a
  ranked hypothesis; determinism; the eval reproduces top-1 and top-3
  of 1.0 with every fixture at rank 1; and a structural check that no
  fixture's first error is in api-gateway, since the gateway is a
  downstream symptom in every authored story.

The eval itself is runEval in eval/run-eval.js: for each of the six
fixtures it runs the full pipeline, finds the rank of the labeled
root cause in fixtures/labels.json, and reports top-1 accuracy,
top-3 accuracy, and mean reciprocal rank. Current results, all
fixture-based: top-1 100 percent (6 of 6), top-3 100 percent (6 of
6), MRR 1.0. Winning scores run 344 to 586; each fixture also ranks
exactly one runner-up at 16 to 30, because each fixture was authored
with a deliberate secondary signal from another family.

The limits are structural, and the README states them too: n = 6,
the fixtures and the catalog were written for the same six families,
and the labels were authored alongside the fixtures. A perfect score
shows the pipeline does what this document says it does, including
separating an early cause from a planted competing signal. It says
nothing about performance on a real incident, on a seventh failure
family, or on logs whose wording differs from the fixtures. The
integration test that locks the eval numbers to 1.0 cuts both ways:
any scoring change that breaks a fixture fails the suite loudly, but
it also means the suite cannot distinguish "the reasoning improved"
from "the reasoning drifted" without a human reading the diff.

## Extending it

Add a failure family:

1. Add a catalog entry in src/diagnose.js with a unique id, title,
   patterns, origin services, reasoning, and action items. Pattern
   weights: give 5 only to phrases that nearly name the failure, 3
   to solid signals, 2 to hints. Remember that only the single best
   matching pattern per event counts, and that patterns see only the
   lowercased message.
2. Write a fixture for it in scripts/generate-fixtures.js using the
   builder (add and addMany on a moving clock), following the shape
   of the existing six: normal traffic before and after, warnings
   before the first error where the failure mode has them, one
   deliberate secondary signal from an existing family, and a
   recovery tail with an explicit recovery phrase so the timeline's
   first recovery tier can find it.
3. Regenerate fixtures, add the label entry in fixtures/labels.json,
   and run the eval. If the new family steals another fixture's top
   rank, the patterns overlap too much; narrow the new patterns
   before touching the old scores.
4. Update the catalog table in this file and the fixture table in
   the README.

Other extension points, in order of how contained they are:

- A new message pattern for an existing family is a one-line catalog
  change plus a test in diagnose.test.js.
- A new input format belongs in src/parser.js, either as another
  alias set in fromJsonObject or as a second fallback beside the text
  pattern. Keep the contract: events out, with line numbers, and
  malformed lines counted rather than thrown.
- A new milestone belongs in buildTimeline and in the milestone push
  list; the report prints whatever milestones it is given.
- A new report format is a sibling of renderReport that consumes the
  same Analysis object. The CLI's --json output already exposes the
  full Analysis (minus the Markdown), which is the cheapest
  integration surface for another tool.
- A new contributing-factor rule goes in contributingFactors, which
  already receives hypotheses, clusters, and timeline.

What not to do casually: changing a level weight, the earliness
bonus, or a confidence threshold shifts every ranking at once. The
eval and the integration tests will catch a fixture breaking, but
the honest check is to run the eval before and after and read the
per-fixture score margins, not just the accuracy line.

## Known limitations

Stated plainly:

- Six failure families, matched by English regexes over message text.
  A real incident outside those six, or worded differently, lands in
  the unclassified fallback or gets no hypothesis at all.
- Structured fields are parsed and preserved but never used for
  diagnosis. A log line that carries its signal in a field instead of
  the message is invisible to the diagnoser.
- Only two input shapes: JSON lines and one specific text layout.
  Syslog, Kubernetes, and cloud provider log formats are not parsed.
- Whole file in memory, one file at a time. There is no streaming, no
  tailing, and no way to correlate two incidents. Very large files
  will be slow and memory hungry in direct proportion to their size.
- Events without parseable timestamps sort last and cannot earn the
  earliness bonus on time grounds, so a log source with broken
  timestamps quietly weakens the diagnosis.
- Escalation and recovery are keyword and counting heuristics. A
  burst threshold of 3 errors in 60 seconds and a fixed recovery
  vocabulary will both miss real cases and, less often, fire on
  innocent ones.
- The origin bonus is a substring test on service names, and cluster
  signatures truncate at 140 characters. Both are documented above
  because both can produce a wrong grouping or a wrong bonus on
  adversarial input.
- Confidence is a margin label under hand-set thresholds, not a
  probability, and it is only computed for the leader.
- Evidence display is capped at 8 lines per hypothesis. The count is
  exact, but a reviewer who wants the ninth line has to go to the
  source file.
- The fixture eval is self-authored and small. See the tests and
  eval section for what it does and does not show.

## Where PLAN.md and the code differ

PLAN.md was written before the code and kept as the build record, so
two of its descriptions no longer match the implementation. This file
documents the code; the differences are recorded here so nobody has
to rediscover them:

- PLAN.md section 2.4 describes the per-event score as level weight
  times pattern weight. The code adds instead: level weight plus
  pattern weight times 2, plus bonuses. The PLAN.md wording for the
  earliness bonus also names the first error in another service as
  the threshold; the code uses the escalation event, which is
  usually that error but can also be a burst start.
- PLAN.md section 2.5 says the report lists one action item per
  contributing factor after the root cause items. The code does not
  do this: action items are the root cause family's items plus two
  fixed closing items, and contributing factors appear only as text
  in their own section.
