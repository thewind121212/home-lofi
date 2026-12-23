// Next calls register() once when the server starts (node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/instrumentation.md).
// The Node server starts the Habits reminders' minute ticker (lib/habits-reminders.js); nothing for the Edge runtime.
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return
  await startTraces()
  const { startReminders } = await import('./lib/habits-reminders.js')
  startReminders()
  // and the daily summaries at 06:00, 13:00, 18:00 (lib/morning-summary.js; switched off: Reminders' own 06:00 notice,
  // lib/reminders-nudge.js)
  const { startMorning } = await import('./lib/morning-summary.js')
  startMorning()
  // and the focus sessions' phase changes, on the second (lib/focus-ticker.js): the push when a focus phase ends
  const { startFocus } = await import('./lib/focus-ticker.js')
  startFocus()
  // and the timed reminders' due notices, every 30 s (lib/timed-ticker.js; off without REMIND_URL)
  const { startTimed } = await import('./lib/timed-ticker.js')
  startTimed()
}

// Traces -> Alloy -> Tempo (README "Monitoring"). None unless OTEL_EXPORTER_OTLP_ENDPOINT is set and not `off`
// (docker-compose.coolify.yml sets it), so `next dev` stays quiet. A failure here never stops the tickers above.
async function startTraces() {
  if (['', 'off'].includes(process.env.OTEL_EXPORTER_OTLP_ENDPOINT ?? '')) return
  try {
    const { registerOTel } = await import('@vercel/otel')
    const { dropQueries, skipHealthChecks } = await import('./lib/otel.js')
    registerOTel({
      serviceName: process.env.OTEL_SERVICE_NAME || 'home-lofi',
      traceSampler: skipHealthChecks,
      spanProcessors: [dropQueries, 'auto'], // in this order: cleaned, then exported
    })
  } catch (e) {
    console.error('traces are off:', e?.message)
  }
}

// A server error as one JSON log line, linked to its trace (lib/log.js)
export async function onRequestError(err, request, ctx) {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return
  const { log } = await import('./lib/log.js')
  const { cleanUrls } = await import('./lib/otel.js')
  log.error(cleanUrls(err instanceof Error ? err.message : String(err)), {
    digest: err?.digest,
    stack: err instanceof Error ? cleanUrls(err.stack) : undefined,
    method: request.method,
    path: cleanUrls(request.path),
    route: ctx.routePath,
    route_type: ctx.routeType,
  })
}
