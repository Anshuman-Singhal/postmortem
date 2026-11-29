// timeline.js: build the chronological incident timeline.
//
// Input events may be in file order. This stage sorts a copy by
// timestamp (events without a timestamp keep file order at the end)
// and derives milestones a postmortem reader actually needs:
// first warning, first error, escalation, peak error minute, and
// recovery. It reports chronology only; it never guesses causes.

// Words that mark a service coming back, used for recovery detection.
const RECOVERY_RE = /(recovered|recovery|healthy|health check passed|back to normal|restored|rollback complete|circuit breaker closed|pool recovered|service up|resumed normal)/i;
const SUCCESS_RE = /(request completed|checkout completed|payment succeeded|upload completed|200 ok|status=200)/i;

function minuteKey(tsMs) {
  return new Date(tsMs).toISOString().slice(0, 16); // YYYY-MM-DDTHH:MM
}

export function buildTimeline(events) {
  const sorted = [...events].sort((a, b) => {
    if (a.tsMs == null && b.tsMs == null) return a.line - b.line;
    if (a.tsMs == null) return 1;
    if (b.tsMs == null) return -1;
    if (a.tsMs !== b.tsMs) return a.tsMs - b.tsMs;
    return a.line - b.line;
  });

  const errors = sorted.filter((e) => e.level === "ERROR" || e.level === "FATAL");
  const warns = sorted.filter((e) => e.level === "WARN");
  const firstError = errors[0] || null;
  const firstWarn = warns[0] || null;
  const lastError = errors[errors.length - 1] || null;

  const start = sorted[0] || null;
  const end = sorted[sorted.length - 1] || null;
  const durationSec = start && end && start.tsMs != null && end.tsMs != null
    ? Math.max(0, Math.round((end.tsMs - start.tsMs) / 1000))
    : 0;

  // Escalation: the first error in a second distinct service (a cascade
  // starting), or, if errors stay in one service, the start of a burst
  // (3 errors within 60 seconds). Either is where an incident stops
  // being one service's problem.
  let escalation = null;
  if (firstError) {
    const firstService = firstError.service;
    escalation = errors.find((e) => e.service !== firstService) || null;
    if (!escalation) {
      for (let i = 0; i + 2 < errors.length; i += 1) {
        if (errors[i].tsMs != null && errors[i + 2].tsMs != null
          && errors[i + 2].tsMs - errors[i].tsMs <= 60_000) {
          escalation = errors[i];
          break;
        }
      }
    }
  }

  // Peak: the clock minute containing the most errors.
  let peak = null;
  if (errors.length) {
    const byMinute = new Map();
    for (const e of errors) {
      if (e.tsMs == null) continue;
      const key = minuteKey(e.tsMs);
      byMinute.set(key, (byMinute.get(key) || 0) + 1);
    }
    let best = null;
    for (const [minute, count] of byMinute) {
      if (!best || count > best.errorCount) best = { minute: `${minute}:00.000Z`, errorCount: count };
    }
    peak = best;
  }

  // Recovery: the first recovery or success signal strictly after the
  // last error. If none exists, the incident has no observed recovery
  // and the report must say so.
  let recoveryStart = null;
  if (lastError) {
    const afterLastError = (e) => e.line !== lastError.line
      && (e.tsMs == null || lastError.tsMs == null || e.tsMs > lastError.tsMs
        || (e.tsMs === lastError.tsMs && e.line > lastError.line));
    // Prefer an explicit recovery signal (recovered, healthy, restored).
    // Only fall back to a plain success line when no explicit signal
    // exists, so a stray 200 on an unaffected path is not misread as
    // the incident ending.
    recoveryStart = sorted.find((e) => afterLastError(e) && RECOVERY_RE.test(e.message))
      || sorted.find((e) => afterLastError(e) && e.level === "INFO" && SUCCESS_RE.test(e.message))
      || null;
  }

  const milestones = [];
  const push = (kind, ev, label) => {
    if (ev) milestones.push({ kind, eventId: ev.id, line: ev.line, at: ev.timestamp, service: ev.service, label });
  };
  push("start", start, "First log event");
  push("first-warn", firstWarn, `First warning (${firstWarn ? firstWarn.service : ""})`);
  push("first-error", firstError, `First error (${firstError ? firstError.service : ""})`);
  if (escalation && escalation.id !== (firstError && firstError.id)) {
    push("escalation", escalation, `Escalation: errors reach ${escalation.service}`);
  }
  if (peak) milestones.push({ kind: "peak", eventId: null, line: null, at: peak.minute, service: null, label: `Peak: ${peak.errorCount} errors in one minute` });
  push("last-error", lastError && lastError.id !== (firstError && firstError.id) ? lastError : null, "Last error");
  push("recovery", recoveryStart, "Recovery signal");
  push("end", end && end.id !== (start && start.id) ? end : null, "Last log event");

  return {
    sorted,
    start: start ? start.timestamp : null,
    end: end ? end.timestamp : null,
    durationSec,
    errorCount: errors.length,
    warnCount: warns.length,
    firstWarnId: firstWarn ? firstWarn.id : null,
    firstErrorId: firstError ? firstError.id : null,
    firstErrorService: firstError ? firstError.service : null,
    escalationId: escalation ? escalation.id : null,
    peak,
    recoveryStartId: recoveryStart ? recoveryStart.id : null,
    hasRecovery: Boolean(recoveryStart),
    milestones,
  };
}
