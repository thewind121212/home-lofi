// Server-only: the traces' settings (instrumentation.js, README "Monitoring"): which requests are traced, and no
// secret in what is sent. A URL's query can hold a key (Steam's ?key=...), so queries and user:pass@ never leave here.

import { trace, TraceFlags } from '@opentelemetry/api'

const RECORD = 2 // SamplingDecision.RECORD_AND_SAMPLED
const DROP = 0 // SamplingDecision.NOT_RECORD

// Every request except the container's healthcheck (every 30 s, it would drown the real traffic).
export const skipHealthChecks = {
  shouldSample(ctx, _traceId, _name, _kind, attributes) {
    const parent = trace.getSpanContext(ctx)
    if (parent) return { decision: parent.traceFlags & TraceFlags.SAMPLED ? RECORD : DROP } // follow the parent
    return { decision: String(attributes?.['http.target'] ?? '').startsWith('/api/health') ? DROP : RECORD }
  },
  toString: () => 'SkipHealthChecks',
}

// 'GET https://u:p@host/a?key=1' -> 'GET https://host/a'; '/a?b=1' -> '/a'; other text stays as it is
export function cleanUrls(s) {
  if (typeof s !== 'string') return s
  return s
    .replace(/(\w+:\/\/)[^\s/?#@]*@/g, '$1')
    .replace(/(\w+:\/\/[^\s?#"')]*)[?#][^\s"')]*/g, '$1')
    .replace(/(^|\s)(\/[^\s?#]*)\?\S*/g, '$1$2')
}

function cleanAttributes(attributes) {
  for (const k of Object.keys(attributes ?? {})) {
    if (k === 'url.query') delete attributes[k]
    else attributes[k] = Array.isArray(attributes[k]) ? attributes[k].map(cleanUrls) : cleanUrls(attributes[k])
  }
}

// A span processor that runs before the exporter's: it cleans the finished span in place.
export const dropQueries = {
  onStart() {},
  onEnd(span) {
    span.name = cleanUrls(span.name)
    cleanAttributes(span.attributes)
    for (const e of span.events ?? []) cleanAttributes(e.attributes)
    if (span.status?.message) span.status = { ...span.status, message: cleanUrls(span.status.message) }
  },
  forceFlush: async () => {},
  shutdown: async () => {},
}
