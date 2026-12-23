import test from 'node:test'
import assert from 'node:assert/strict'
import { ROOT_CONTEXT, trace } from '@opentelemetry/api'
import { cleanUrls, dropQueries, skipHealthChecks } from './otel.js'

test('cleanUrls drops queries and logins, keeps the rest', () => {
  assert.equal(cleanUrls('fetch GET https://api.steampowered.com/v2/?key=SECRET&steamids=1'), 'fetch GET https://api.steampowered.com/v2/')
  assert.equal(cleanUrls('http://me:pw@10.0.0.1:80/a#frag'), 'http://10.0.0.1:80/a')
  assert.equal(cleanUrls('/api/private?widgets=1'), '/api/private')
  assert.equal(cleanUrls('GET /api/a?b=http://x/?c=1'), 'GET /api/a')
  assert.equal(cleanUrls('failed: "https://h/p?token=SECRET" (why?)'), 'failed: "https://h/p" (why?)')
  assert.equal(cleanUrls('GET /api/health'), 'GET /api/health')
  assert.equal(cleanUrls(200), 200)
})

test('dropQueries cleans the name, attributes, events and status of a span', () => {
  const url = 'https://h/p?key=SECRET'
  const span = {
    name: `fetch GET ${url}`,
    attributes: { 'http.url': url, 'url.query': 'key=SECRET', 'http.status_code': 200, list: [url] },
    events: [{ name: 'exception', attributes: { 'exception.message': `no answer from ${url}` } }, { name: 'bare' }],
    status: { code: 2, message: url },
  }
  dropQueries.onEnd(span)
  assert.ok(!JSON.stringify(span).includes('SECRET'))
  assert.equal(span.attributes['http.url'], 'https://h/p')
  assert.equal(span.attributes['http.status_code'], 200)
  assert.equal(span.status.code, 2)
})

test('skipHealthChecks drops the healthcheck, records other requests, follows the parent', () => {
  const decide = (ctx, target) => skipHealthChecks.shouldSample(ctx, '', '', 0, target && { 'http.target': target }).decision
  assert.equal(decide(ROOT_CONTEXT, '/api/health'), 0)
  assert.equal(decide(ROOT_CONTEXT, '/api/private'), 2)
  assert.equal(decide(ROOT_CONTEXT), 2)
  const child = (traceFlags) => trace.setSpanContext(ROOT_CONTEXT, { traceId: '1'.repeat(32), spanId: '1'.repeat(16), traceFlags })
  assert.equal(decide(child(0), '/api/private'), 0)
  assert.equal(decide(child(1), '/api/private'), 2)
})
