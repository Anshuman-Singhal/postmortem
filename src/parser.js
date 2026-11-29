// parser.js: parse log files into a common Event model.
//
// Two input formats are supported:
//   1. JSON lines: {"ts": "...", "service": "...", "level": "...", "msg": "..."}
//      Field aliases are accepted: timestamp/time for ts, message for msg.
//   2. Plain text fallback: "2026-11-14T09:03:12Z ERROR checkout-service the message"
//      Shape: <iso-timestamp> <LEVEL> <service> <free text message>
//
// Every event keeps its 1-based source line number. That number is the
// audit trail: hypotheses cite it, the report prints it, and a reader
// can jump straight to the original log line.

const LEVEL_ALIASES = new Map([
  ["debug", "DEBUG"], ["trace", "DEBUG"],
  ["info", "INFO"], ["information", "INFO"], ["notice", "INFO"],
  ["warn", "WARN"], ["warning", "WARN"],
  ["error", "ERROR"], ["err", "ERROR"], ["severe", "ERROR"],
  ["fatal", "FATAL"], ["critical", "FATAL"], ["crit", "FATAL"],
]);

export function normalizeLevel(raw) {
  if (!raw) return "INFO";
  return LEVEL_ALIASES.get(String(raw).trim().toLowerCase()) || "INFO";
}

// Parse one JSON-lines object into an Event (without id/line, added by caller).
function fromJsonObject(obj, fallbackLine) {
  const tsRaw = obj.ts ?? obj.timestamp ?? obj.time ?? obj["@timestamp"] ?? null;
  const tsMs = tsRaw ? Date.parse(tsRaw) : NaN;
  const message = String(obj.msg ?? obj.message ?? obj.event ?? "").trim();
  const service = String(obj.service ?? obj.app ?? obj.component ?? "unknown").trim();
  // Everything else on the line is preserved as structured fields.
  const known = new Set(["ts", "timestamp", "time", "@timestamp", "msg", "message", "event", "service", "app", "component", "level", "severity"]);
  const fields = {};
  for (const [k, v] of Object.entries(obj)) {
    if (!known.has(k)) fields[k] = v;
  }
  return {
    timestamp: Number.isNaN(tsMs) ? null : new Date(tsMs).toISOString(),
    tsMs: Number.isNaN(tsMs) ? null : tsMs,
    service: service || "unknown",
    level: normalizeLevel(obj.level ?? obj.severity),
    message: message || fallbackLine,
    fields,
  };
}

const TEXT_RE = /^(\S+)\s+(DEBUG|INFO|WARN|WARNING|ERROR|ERR|FATAL|CRITICAL)\s+(\S+)\s+(.*)$/i;

// Parse raw file text into { events, stats }.
// Events are returned in file order; sorting is the timeline stage's job.
export function parseLogText(text) {
  const lines = String(text).split(/\r?\n/);
  const events = [];
  let malformed = 0;
  let blank = 0;

  lines.forEach((rawLine, idx) => {
    const lineNo = idx + 1;
    const line = rawLine.trim();
    if (!line) { blank += 1; return; }

    let parsed = null;
    if (line.startsWith("{")) {
      try {
        parsed = fromJsonObject(JSON.parse(line), line);
      } catch {
        parsed = null; // falls through to malformed counting
      }
    } else {
      const m = line.match(TEXT_RE);
      if (m) {
        const tsMs = Date.parse(m[1]);
        parsed = {
          timestamp: Number.isNaN(tsMs) ? null : new Date(tsMs).toISOString(),
          tsMs: Number.isNaN(tsMs) ? null : tsMs,
          service: m[3],
          level: normalizeLevel(m[2]),
          message: m[4].trim(),
          fields: {},
        };
      }
    }

    if (!parsed || !parsed.message) { malformed += 1; return; }

    events.push({
      id: `evt-${String(events.length + 1).padStart(4, "0")}`,
      line: lineNo,
      timestamp: parsed.timestamp,
      tsMs: parsed.tsMs,
      service: parsed.service,
      level: parsed.level,
      message: parsed.message,
      fields: parsed.fields,
    });
  });

  return {
    events,
    stats: {
      totalLines: lines.length,
      parsedEvents: events.length,
      malformedLines: malformed,
      blankLines: blank,
      services: [...new Set(events.map((e) => e.service))].sort(),
    },
  };
}
