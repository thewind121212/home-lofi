// Server-only: one JSON object per line on stdout. Alloy ships container stdout to Loki, lifts `level` to a
// label and `trace_id` to a link into the request's trace in Tempo (Grafana "Coolify apps" dashboard).

import { trace } from '@opentelemetry/api'

function write(level, msg, fields) {
  const span = trace.getActiveSpan()?.spanContext()
  const line = { time: new Date().toISOString(), level, msg, ...fields }
  if (span) Object.assign(line, { trace_id: span.traceId, span_id: span.spanId })
  ;(level === 'error' ? process.stderr : process.stdout).write(JSON.stringify(line) + '\n')
}

export const log = {
  info: (msg, fields) => write('info', msg, fields),
  warn: (msg, fields) => write('warn', msg, fields),
  error: (msg, fields) => write('error', msg, fields),
}
