// /api/private/card (app/api/private/card/route.js): one card's up/down + chips, fresh, behind the gate, only for
// services in private-services.json and known widgets.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GET } from '../app/api/private/card/route.js'
import { LIVE_DOT_EVERY } from './cards.js'
import { SLOW_EVERY } from './widgets.js'

const GATE = 'gate-secret-for-tests-0123456789'
const ask = (q, gate = GATE) => GET(new Request(`http://home.test/api/private/card?${q}`, { headers: gate ? { 'x-home-gate': gate } : {} }))

test('card route: gate, lookups by name / widget only, parts, fresh each time', async (t) => {
  const hits = []
  const server = createServer((req, res) => {
    hits.push(req.url)
    if (req.url === '/api/user/stats') return res.setHeader('content-type', 'application/json'), res.end(JSON.stringify({ filesUploaded: 3 }))
    res.statusCode = req.url === '/down' ? 502 : 200
    res.end('page')
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  const base = `http://127.0.0.1:${server.address().port}`
  const dir = mkdtempSync(join(tmpdir(), 'card-'))
  writeFileSync(join(dir, 's.json'), JSON.stringify([
    { name: 'Zip', href: `${base}/`, widget: 'zipline' },
    { name: 'Gone', href: `${base}/down` },
  ]))
  Object.assign(process.env, { GATE_SECRET: GATE, PRIVATE_SERVICES_FILE: join(dir, 's.json'), ZIPLINE_URL: base, ZIPLINE_TOKEN: 't' })
  t.after(() => ['GATE_SECRET', 'PRIVATE_SERVICES_FILE', 'ZIPLINE_URL', 'ZIPLINE_TOKEN'].forEach((k) => delete process.env[k]))

  assert.equal((await ask('name=Zip', null)).status, 404) // no gate
  assert.equal((await ask('name=Zip', 'wrong-gate-0123456789-abcdefgh')).status, 404)
  assert.equal((await ask('name=Nobody')).status, 404)
  assert.equal((await ask('widget=__proto__')).status, 404)
  assert.equal((await ask('href=http://evil.test')).status, 400) // never a URL from the request

  const both = await (await ask('name=Zip')).json()
  assert.equal(both.live.up, true)
  assert.equal(both.stats[0][1], '3')
  assert.deepEqual(both.every, { live: LIVE_DOT_EVERY, stats: SLOW_EVERY })
  assert.deepEqual(hits.sort(), ['/', '/api/user/stats'])

  const liveOnly = await (await ask('name=Zip&parts=live')).json()
  assert.deepEqual(Object.keys(liveOnly).sort(), ['every', 'live'])
  assert.equal(hits.length, 3) // asked again: nothing cached

  const down = await (await ask('name=Gone')).json()
  assert.equal(down.live.up, false) // 502 >= 500
  assert.equal('stats' in down, false) // no widget: no chips part

  const pub = await (await ask('widget=zipline&parts=stats')).json()
  assert.deepEqual(Object.keys(pub).sort(), ['every', 'stats'])
})
