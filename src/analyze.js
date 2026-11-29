// analyze.js: orchestrate the five pipeline stages.
//
// parse, timeline, cluster, diagnose, report. This module owns only
// ordering and assembly; all logic lives in the stage modules so each
// stage can be unit tested on its own inputs.

import { parseLogText } from "./parser.js";
import { buildTimeline } from "./timeline.js";
import { clusterEvents } from "./cluster.js";
import { diagnose, contributingFactors } from "./diagnose.js";
import { renderReport } from "./report.js";

export function analyzeText(text, source = "<input>") {
  const { events, stats } = parseLogText(text);
  const timeline = buildTimeline(events);
  // Clusters and diagnosis work on chronological order, not file order.
  const sorted = timeline.sorted;
  const clusters = clusterEvents(sorted);
  const hypotheses = diagnose(sorted, timeline, clusters);
  const rootCause = hypotheses.length ? hypotheses[0] : null;
  const factors = contributingFactors(hypotheses, clusters, timeline);

  const analysis = {
    source,
    stats,
    events: sorted,
    timeline: {
      start: timeline.start, end: timeline.end, durationSec: timeline.durationSec,
      errorCount: timeline.errorCount, warnCount: timeline.warnCount,
      firstWarnId: timeline.firstWarnId, firstErrorId: timeline.firstErrorId,
      firstErrorService: timeline.firstErrorService,
      escalationId: timeline.escalationId, peak: timeline.peak,
      recoveryStartId: timeline.recoveryStartId, hasRecovery: timeline.hasRecovery,
      milestones: timeline.milestones,
    },
    clusters,
    hypotheses,
    rootCause,
    factors,
  };
  analysis.report = renderReport(analysis);
  return analysis;
}
