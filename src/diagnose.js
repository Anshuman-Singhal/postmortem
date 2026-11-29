// diagnose.js: rank root-cause hypotheses against the evidence.
//
// The diagnoser holds a catalog of failure families. Each family has
// message patterns (with specificity weights), origin services where
// the cause would show up first, a written reasoning string, and
// action items. Scoring is integer, deterministic, and biased toward
// earliness on purpose: in an incident the cause is usually quiet
// and early, while symptoms are loud and late. A single early pool
// error must be able to outrank forty downstream gateway 500s.

import { signatureFor } from "./cluster.js";

const LEVEL_WEIGHT = { FATAL: 5, ERROR: 4, WARN: 2, INFO: 1, DEBUG: 0 };

export const CATALOG = [
  {
    id: "db-pool-exhaustion",
    title: "Database connection pool exhaustion",
    patterns: [
      { re: /connection pool exhausted/, w: 5 },
      { re: /pool exhausted/, w: 5 },
      { re: /could not obtain a connection|failed to acquire connection|connection acquire timeout/, w: 4 },
      { re: /timeout waiting for (a )?connection/, w: 4 },
      { re: /too many connections|remaining connection slots/, w: 4 },
      { re: /connection pool/, w: 3 },
      { re: /pool wait|waiting for connection/, w: 3 },
    ],
    originServices: ["postgres", "database", "db", "checkout-service", "product-service", "worker"],
    reasoning: "Connection acquisition failures appear at the data layer before downstream services start returning 500s, which is the classic pool exhaustion shape: the pool drains, requests queue for connections, time out, and surface as generic server errors elsewhere.",
    actionItems: [
      "Alert on pool wait time and active connection count, not only on request errors, with a warning threshold well below exhaustion.",
      "Audit long-running transactions and reporting jobs for connection hold time, and move them to a separate pool with its own limit.",
      "Add a pool saturation panel to the service dashboard showing pool size, active, idle, and waiting threads.",
      "Set statement and transaction timeouts so a stuck query returns its connection instead of holding it indefinitely.",
    ],
  },
  {
    id: "bad-deploy",
    title: "Bad deploy causing cascading errors",
    patterns: [
      { re: /deploy(ed|ment)? (of|completed|started)|deployment completed|deployed version/, w: 5 },
      { re: /new version v?[0-9]+\.[0-9]+/, w: 4 },
      { re: /cannot read propert|typeerror|nullpointer|null reference|undefined is not/, w: 4 },
      { re: /version v?[0-9]+\.[0-9]+\.[0-9]+ (is )?live|release v?[0-9]+\.[0-9]+/, w: 4 },
      { re: /rollback (started|complete|completed|initiated)/, w: 2 },
    ],
    originServices: ["checkout-service", "inventory-service", "product-service", "recommendation-service", "media-service"],
    reasoning: "Errors begin minutes after a deploy event for the failing service, the error shape is a code defect rather than a resource limit, and recovery follows the rollback. Temporal correlation with a release is the strongest signal here.",
    actionItems: [
      "Gate deploys on automated canary analysis comparing error rate and latency for the new version against the previous one.",
      "Require an automatic rollback trigger when the post-deploy error rate crosses a fixed threshold in the first 15 minutes.",
      "Add null and input validation coverage for the code path that failed, with a regression test from this incident.",
      "Record the deployed version on every log line so version correlation does not depend on a single deploy event.",
    ],
  },
  {
    id: "disk-full",
    title: "Disk full on a service host",
    patterns: [
      { re: /no space left on device/, w: 5 },
      { re: /enospc/, w: 5 },
      { re: /disk full|filesystem full/, w: 5 },
      { re: /failed to write.*(space|disk)|write failed.*enospc/, w: 4 },
      { re: /disk usage (at|above|is) (8[0-9]|9[0-9])/, w: 3 },
      { re: /disk usage/, w: 2 },
    ],
    originServices: ["media-service", "postgres", "worker", "database"],
    reasoning: "Write failures carry the operating system level ENOSPC signal and disk usage warnings climb before the first write fails. Storage exhaustion explains failures across otherwise unrelated write paths on the same host.",
    actionItems: [
      "Alert on disk usage at 70 and 85 percent per host and per volume, routed to the owning team before writes start failing.",
      "Put log retention and rotation limits on the volume that filled, and move application logs to a separate volume from data files.",
      "Add disk headroom to the deploy checklist for data and media hosts, including growth rate from the last 30 days.",
      "Make write paths fail visibly and early when free space drops below a floor, instead of corrupting partial writes.",
    ],
  },
  {
    id: "upstream-dependency-outage",
    title: "Upstream dependency outage",
    patterns: [
      { re: /upstream (timeout|unavailable|error|5\d\d)/, w: 5 },
      { re: /payment provider/, w: 4 },
      { re: /provider (timeout|timed out|unavailable|degraded|returned 5|error)/, w: 4 },
      { re: /dependency (unavailable|timed out|timeout|down|degraded)/, w: 4 },
      { re: /circuit breaker (open|opened|tripped)/, w: 3 },
      { re: /external (service|provider|api).*(timeout|unavailable|degraded)/, w: 4 },
      { re: /upstream/, w: 2 },
    ],
    originServices: ["payment-service", "checkout-service"],
    reasoning: "Timeouts and errors name an external dependency first, the circuit breaker trips in the calling service, and only then do user-facing flows fail. The failing code is healthy; the thing it depends on is not.",
    actionItems: [
      "Add a dependency health panel and alerting keyed on the provider status and timeout rate, separate from internal error alerts.",
      "Tune circuit breaker and retry settings for this dependency together, with bounded retries and jitter so recovery is not a second outage.",
      "Define and test a degraded mode for the affected flow (queue, defer, or clearly message the user) for the next provider outage.",
      "Track provider incidents in the postmortem log and review timeout budgets against the provider SLA quarterly.",
    ],
  },
  {
    id: "memory-leak-oom",
    title: "Memory leak leading to OOM crash loop",
    patterns: [
      { re: /outofmemory|out of memory/, w: 5 },
      { re: /oomkilled|oom killed|\boom\b/, w: 5 },
      { re: /heap (used|usage) (at )?(8[0-9]|9[0-9])|java\.lang\.outofmemoryerror/, w: 4 },
      { re: /memory (usage|used) (at )?(8[0-9]|9[0-9])/, w: 3 },
      { re: /memory limit|killed.*memory|container.*killed/, w: 4 },
      { re: /heap/, w: 2 },
      { re: /crashloop|restart(ed)? (count|times)|restarting.*(again|loop)/, w: 3 },
      { re: /gc overhead|full gc/, w: 3 },
    ],
    originServices: ["recommendation-service", "worker", "product-service", "checkout-service"],
    reasoning: "Memory usage climbs steadily, garbage collection pressure rises, the process is killed for exceeding its limit, restarts, and repeats. A sawtooth memory curve ending in OOM kills is a leak shape, not a traffic shape.",
    actionItems: [
      "Alert on heap growth rate and restart count per service, so a sawtooth pattern pages before the third kill.",
      "Capture a heap dump on OOM automatically and retain it for the owning team to diff against the previous release.",
      "Profile the code path merged most recently in the leaking service for unbounded caches, listeners, or buffers.",
      "Add a memory soak test to CI for this service that runs its main flow repeatedly and asserts stable heap after GC.",
    ],
  },
  {
    id: "cache-stampede",
    title: "Cache stampede after hot key expiry",
    patterns: [
      { re: /stampede|thundering herd/, w: 5 },
      { re: /hot key (expired|evicted|miss)/, w: 4 },
      { re: /cache hit (rate|ratio) (dropped|fell|at|below)/, w: 4 },
      { re: /cache miss/, w: 3 },
      { re: /key .* expired|ttl expired|cache.*expired/, w: 3 },
      { re: /cache (eviction|evicted)/, w: 3 },
    ],
    originServices: ["redis-cache", "cache", "product-service"],
    reasoning: "A hot key expires during elevated traffic, the cache hit rate collapses, and the database absorbs the full read load at once. Latency and database load spike together while application code and data are unchanged.",
    actionItems: [
      "Add request coalescing or a lock for hot key rebuilds so one request repopulates the cache while others wait or serve stale.",
      "Serve stale values for hot keys while refreshing asynchronously, and add jitter to hot key TTLs so they do not expire together.",
      "Alert on cache hit rate and database read latency together; either alone is easy to miss during a spike.",
      "Pre-warm the top keys after deploys and cache flushes, with a runbook step for planned cache restarts.",
    ],
  },
];

function bestPattern(hyp, messageLower) {
  let best = null;
  for (const p of hyp.patterns) {
    if (p.re.test(messageLower) && (!best || p.w > best.w)) best = p;
  }
  return best;
}

// Score every catalog hypothesis against the events.
// timeline and clusters come from the earlier stages and feed the
// earliness and cluster bonuses. Returns hypotheses sorted by rank,
// zero-score hypotheses excluded, each with auditable evidence.
export function diagnose(events, timeline, clusters) {
  const byId = new Map(events.map((e) => [e.id, e]));
  const escalationEv = timeline.escalationId ? byId.get(timeline.escalationId) : null;
  const earlyThresholdMs = escalationEv && escalationEv.tsMs != null
    ? escalationEv.tsMs
    : (timeline.firstErrorId && byId.get(timeline.firstErrorId)
      ? byId.get(timeline.firstErrorId).tsMs
      : null);

  // Earliest error cluster, computed here from cluster data.
  const errClusters = (clusters || []).filter((c) => c.level === "ERROR" || c.level === "FATAL");
  const earliestCluster = errClusters.length
    ? [...errClusters].sort((a, b) => ((a.firstTsMs ?? Infinity) - (b.firstTsMs ?? Infinity)) || a.firstLine - b.firstLine)[0]
    : null;

  const results = [];

  for (const hyp of CATALOG) {
    let score = 0;
    const evidence = [];
    for (const e of events) {
      const pat = bestPattern(hyp, e.message.toLowerCase());
      if (!pat) continue;
      let contribution = (LEVEL_WEIGHT[e.level] ?? 1) + pat.w * 2;
      const isEarly = earlyThresholdMs != null && e.tsMs != null && e.tsMs <= earlyThresholdMs;
      const isFirstError = timeline.firstErrorId === e.id;
      if (isEarly || isFirstError) contribution += 6;
      if (hyp.originServices.some((s) => e.service.includes(s))) contribution += 3;
      score += contribution;
      evidence.push({ eventId: e.id, line: e.line, service: e.service, level: e.level, at: e.timestamp, quote: e.message });
    }

    if (score === 0) continue;

    // Cluster bonus: the earliest error cluster matches this family.
    if (earliestCluster && bestPattern(hyp, earliestCluster.sample.toLowerCase())) {
      score += 5;
    }

    evidence.sort((a, b) => a.line - b.line);
    results.push({
      id: hyp.id,
      title: hyp.title,
      score,
      reasoning: hyp.reasoning,
      actionItems: hyp.actionItems,
      evidence: evidence.slice(0, 8),
      evidenceCount: evidence.length,
      firstEvidenceLine: evidence.length ? evidence[0].line : null,
    });
  }

  // Fallback: errors exist but no family matched. Name what is known
  // (the largest error cluster) rather than inventing a cause.
  if (!results.length && errClusters.length) {
    const top = [...errClusters].sort((a, b) => b.count - a.count)[0];
    results.push({
      id: "unclassified-service-errors",
      title: `Unclassified errors concentrated in ${top.service}`,
      score: 1,
      reasoning: "No catalog failure family matched these logs. The largest error cluster is reported as the lead for human investigation, with its events as evidence.",
      actionItems: [
        "Manually review the largest error cluster events and assign an owner for classification.",
        "Extend the hypothesis catalog with the pattern found, plus a labeled fixture, before the next incident.",
      ],
      evidence: top.eventIds.slice(0, 8).map((id) => {
        const e = byId.get(id);
        return e ? { eventId: e.id, line: e.line, service: e.service, level: e.level, at: e.timestamp, quote: e.message } : null;
      }).filter(Boolean),
      evidenceCount: top.count,
      firstEvidenceLine: top.firstLine,
    });
  }

  results.sort((a, b) => (b.score - a.score)
    || ((a.firstEvidenceLine ?? Infinity) - (b.firstEvidenceLine ?? Infinity))
    || CATALOG.findIndex((c) => c.id === a.id) - CATALOG.findIndex((c) => c.id === b.id));

  // Confidence for the leader, from the margin over the runner-up.
  if (results.length) {
    const topScore = results[0].score;
    const second = results.length > 1 ? results[1].score : 0;
    let confidence = "low";
    if (topScore >= 20 && topScore >= second * 1.6) confidence = "high";
    else if (topScore >= 10 && topScore > second) confidence = "medium";
    results[0].confidence = confidence;
    for (let i = 1; i < results.length; i += 1) results[i].confidence = "low";
    // Signature note for the report: which cluster the leader explains.
    results[0].signature = signatureFor(results[0].evidence[0] ? results[0].evidence[0].quote : "");
  }

  return results;
}

// Contributing factors: runner-up hypotheses worth naming, plus the
// largest symptom cluster when the root cause does not explain it.
export function contributingFactors(hypotheses, clusters, timeline) {
  const factors = [];
  for (const h of hypotheses.slice(1, 3)) {
    if (h.score >= 10) {
      factors.push({
        text: `Secondary signal: ${h.title} (score ${h.score}, evidence at line ${h.firstEvidenceLine}). It may have amplified the incident or shares symptoms with the root cause.`,
        hypothesisId: h.id,
        evidenceLines: h.evidence.slice(0, 3).map((e) => e.line),
      });
    }
  }
  if (clusters && clusters.length && hypotheses.length) {
    const largest = clusters[0];
    const leader = hypotheses[0];
    const explained = leader.evidence.some((e) => e.eventId && largest.eventIds.includes(e.eventId));
    if (!explained && largest.count >= 3) {
      factors.push({
        text: `Largest error cluster was in ${largest.service} (${largest.count} events, first at line ${largest.firstLine}): "${largest.sample}". This cluster is not directly explained by the root cause and should be checked for a separate fault.`,
        hypothesisId: null,
        evidenceLines: [largest.firstLine],
      });
    }
  }
  if (timeline && timeline.escalationId) {
    factors.push({
      text: "The incident cascaded across services: errors reached a second service after the first error, which widened user impact beyond the origin service.",
      hypothesisId: null,
      evidenceLines: [],
    });
  }
  return factors;
}
