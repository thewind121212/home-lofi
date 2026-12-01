// The Router fan (lib/fans.js) and its route (app/api/private/settings/fans) with fan-control stood in
// (globalThis.__homeFansFetch): what reaches the browser (fan2 only), the shared cache, a service that's off or whose
// Arduino doesn't answer, setting it, and who may read or set it.
import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { cleanFan, fanStatus, resetFans, setFan } from './fans.js'
import { GET, POST } from '../app/api/private/settings/fans/route.js'

const GATE = 'gate-secret-for-tests-0123456789', SYNC = 'sync-secret-for-tests-0123456789'
const OWNER = { 'x-home-gate': GATE, 'x-home-sync': SYNC, 'remote-user': 'owner' }
const VARS = { GATE_SECRET: GATE, SYNC_SECRET: SYNC, OWNER_USER: 'owner', FAN_URL: 'http://razer.test:8088/' }
const env = (on) => {
  for (const [k, v] of Object.entries(VARS)) on ? (process.env[k] = v) : delete process.env[k]
}
let svc, calls
const stand = async (url, init = {}) => {
  const u = new URL(url)
  calls.push(`${init.method ?? 'GET'} ${u.pathname}${init.body ? ` ${init.body}` : ''}`)
  if (svc.down) throw new TypeError('fetch failed')
  if (u.pathname === '/api/status') return Response.json(svc.status)
  if (u.pathname === '/api/fan' && init.method === 'POST') {
    if (svc.setError) return Response.json({ error: svc.setError }, { status: 500 })
    const { fan, speed } = JSON.parse(init.body)
    svc.status = { ...svc.status, [`fan${fan}`]: speed }
    return Response.json(svc.status)
  }
  return Response.json({ error: 'not found' }, { status: 404 })
}
test.beforeEach(() => {
  env(true)
  resetFans()
  calls = []
  svc = { status: { fan1: 75, fan2: 50 } }
  globalThis.__homeFansFetch = stand
  mock.timers.enable({ apis: ['Date'], now: 1_000_000 })
})
test.afterEach(() => {
  env(false)
  mock.timers.reset()
  delete globalThis.__homeFansFetch
})

const req = (method, body, headers = OWNER) =>
  new Request('http://home.test/api/private/settings/fans', {
    method,
    headers: { ...headers, ...(body !== undefined && { 'content-type': 'application/json' }) },
    ...(body !== undefined && { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  })

test('cleanFan: only fan2 (the Router fan), a whole number 0-100, nothing else', () => {
  assert.deepEqual(cleanFan({ fan1: 75, fan2: 0, port: '/dev/ttyUSB0' }), { reachable: true, ok: true, speed: 0 })
  assert.deepEqual(cleanFan({ error: 'serial port closed' }), { reachable: true, ok: false })
  assert.deepEqual(cleanFan({ fan1: 50, fan2: 101 }), { reachable: true, ok: false, speed: null })
  assert.equal(cleanFan({ fan1: 50, fan2: 50.5 }).ok, false)
  assert.equal(cleanFan({ fan1: 'x', fan2: 40 }).speed, 40) // fan1 isn't ours
  assert.deepEqual(cleanFan(null), { reachable: false, ok: false })
})

test('fanStatus: off without FAN_URL, shared for 2 s, an unreachable service remembered for 10 s', async () => {
  delete process.env.FAN_URL
  assert.equal(await fanStatus(), null)
  process.env.FAN_URL = VARS.FAN_URL
  assert.equal((await fanStatus()).speed, 50)
  await fanStatus()
  assert.equal(calls.length, 1)
  mock.timers.tick(2001)
  await fanStatus()
  assert.equal(calls.length, 2)

  resetFans()
  svc.down = true
  assert.deepEqual(await fanStatus(), { reachable: false, ok: false })
  svc.down = false
  mock.timers.tick(5000)
  assert.equal((await fanStatus()).reachable, false) // still remembered
  mock.timers.tick(5001)
  assert.equal((await fanStatus()).ok, true)
})

test('setFan: sets fan2 only; the answer refreshes the cache', async () => {
  assert.equal((await setFan(30)).speed, 30)
  assert.deepEqual(calls, ['POST /api/fan {"fan":2,"speed":30}'])
  assert.equal(svc.status.fan1, 75) // untouched
  calls = []
  assert.equal((await fanStatus()).speed, 30)
  assert.equal(calls.length, 0) // from the cache
  svc.setError = 'serial timeout'
  await assert.rejects(setFan(10))
})

test('GET: the owner reads the speed; anyone else, or no FAN_URL, is a 403 / 404', async () => {
  const r = await GET(req('GET'))
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('cache-control'), 'no-store, private')
  assert.deepEqual(await r.json(), { reachable: true, ok: true, speed: 50 })
  assert.equal((await GET(req('GET', undefined, { ...OWNER, 'remote-user': 'guest' }))).status, 403)
  assert.equal((await GET(req('GET', undefined, { 'x-home-gate': GATE }))).status, 404) // not through /settings
  delete process.env.FAN_URL
  assert.equal((await GET(req('GET'))).status, 404)
})

test('POST: the owner sets the speed; a bad body never reaches the service', async () => {
  const r = await POST(req('POST', { speed: 60 }))
  assert.equal(r.status, 200)
  assert.deepEqual(await r.json(), { ok: true, reachable: true, speed: 60 })
  assert.deepEqual(calls.at(-1), 'POST /api/fan {"fan":2,"speed":60}')

  calls = []
  for (const bad of [{ speed: 101 }, { speed: -1 }, { speed: 40.5 }, { speed: '50' }, {}]) {
    assert.equal((await POST(req('POST', bad))).status, 400, JSON.stringify(bad))
  }
  assert.equal((await POST(req('POST', '{nope'))).status, 400)
  assert.equal((await POST(req('POST', { speed: 50, pad: 'x'.repeat(300) }))).status, 413)
  assert.equal((await POST(req('POST', { speed: 50 }, { ...OWNER, 'remote-user': 'guest' }))).status, 403)
  assert.equal((await POST(req('POST', { speed: 50 }, { ...OWNER, 'sec-fetch-site': 'cross-site' }))).status, 403)
  assert.deepEqual(calls, [])

  svc.down = true
  assert.equal((await POST(req('POST', { speed: 50 }))).status, 502)
})
