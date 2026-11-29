// cluster.js: group repeated errors by signature and service.
//
// Raw messages differ per occurrence (request ids, counts, durations),
// so grouping needs a normalized signature: lowercase, then replace
// volatile tokens (uuids, ips, hex, numbers, quoted strings) with
// placeholders. Two lines that differ only in those tokens are the
// same failure repeating, and the cluster count says how loud it was.

export function signatureFor(message) {
  let s = String(message).toLowerCase();
  s = s.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<uuid>");
  s = s.replace(/\b\d{1,3}(\.\d{1,3}){3}(:\d+)?\b/g, "<ip>");
  s = s.replace(/"[^"]*"|'[^']*'/g, "<str>");
  s = s.replace(/\b0x[0-9a-f]+\b/g, "<hex>");
  s = s.replace(/\b\d+(\.\d+)?\s+(ms|sec|mb|gb|kb|bytes)\b/g, "<n>");
  s = s.replace(/\b\d+(\.\d+)?(ms|mb|gb|kb|%)?\b/g, "<n>");
  s = s.replace(/\s+/g, " ").trim();
  return s.slice(0, 140);
}

// Cluster ERROR, FATAL, and WARN events. INFO chatter is excluded on
// purpose: clusters exist to size up failures, not traffic.
export function clusterEvents(events) {
  const groups = new Map();
  for (const e of events) {
    if (e.level !== "ERROR" && e.level !== "FATAL" && e.level !== "WARN") continue;
    const signature = signatureFor(e.message);
    const key = `${e.level}|${e.service}|${signature}`;
    let g = groups.get(key);
    if (!g) {
      g = {
        signature, service: e.service, level: e.level,
        count: 0, eventIds: [], firstEventId: e.id, firstLine: e.line,
        firstTsMs: e.tsMs, lastEventId: e.id, lastLine: e.line,
        sample: e.message,
      };
      groups.set(key, g);
    }
    g.count += 1;
    g.eventIds.push(e.id);
    g.lastEventId = e.id;
    g.lastLine = e.line;
    if (e.tsMs != null && (g.firstTsMs == null || e.tsMs < g.firstTsMs)) {
      g.firstTsMs = e.tsMs; g.firstEventId = e.id; g.firstLine = e.line;
    }
  }

  const clusters = [...groups.values()]
    .sort((a, b) => (b.count - a.count)
      || ((a.firstTsMs ?? Infinity) - (b.firstTsMs ?? Infinity))
      || a.firstLine - b.firstLine)
    .map((g, i) => ({ id: `cl-${i + 1}`, ...g }));

  return clusters;
}

// The earliest cluster among ERROR and FATAL clusters, or null.
// Diagnosis uses this: the earliest loud failure is a cause candidate,
// the biggest late one is usually a symptom.
export function earliestErrorCluster(clusters) {
  const errs = clusters.filter((c) => c.level === "ERROR" || c.level === "FATAL");
  if (!errs.length) return null;
  return [...errs].sort((a, b) => ((a.firstTsMs ?? Infinity) - (b.firstTsMs ?? Infinity)) || a.firstLine - b.firstLine)[0];
}
