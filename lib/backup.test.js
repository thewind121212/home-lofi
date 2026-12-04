// The Backup block: lib/backup.js (backupd's summary -> the page, the shared cache, a stopped backupd) with backupd
// stood in (globalThis.__homeBackupFetch), and lib/backup-view.js (sizes, the bar, the change, the line).
import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { backupStatus, cleanBackup, resetBackup, HISTORY_MAX } from './backup.js'
import { changes, delta, fill, shownTargets, size, spark, stale, took, when } from './backup-view.js'

// what backupd answered on 2026-12-04 (SSD not mounted yet, R2 after two runs)
const SUMMARY = {
  status: 'warning', running: false, next_run: '2026-12-05T03:00:00+07:00', version: 1,
  last_run: { time: '2026-12-04T14:24:50+07:00', ok: true, seconds: 25.6, warnings: ['zipline-db is restarting /home/linh/x', 'ssd not mounted'], errors: [] },
  targets: [
    { id: 'ssd', name: 'Backup SSD', state: 'offline', used: -1, max: -1, free: -1, account_used: -1, snapshots: 0, last_time: null, last_added: 0, scanned: 0, history: [] },
    {
      id: 'r2', name: 'Cloudflare R2', state: 'ok', used: 1062262667, max: 1e10, free: 8937737333, account_used: -1, snapshots: 2,
      last_time: '2026-12-04T14:24:50+07:00', last_added: 46362261, scanned: 3171091627,
      history: [{ t: '2026-12-04T14:07:47+07:00', size: 1015900406, added: 41700000 }, { t: '2026-12-04T14:24:50+07:00', size: 1062262667, added: 46362261 }],
    },
  ],
}

let answer, calls
const stand = async (url) => {
  calls.push(new URL(url).pathname)
  if (answer === 'down') throw new TypeError('fetch failed')
  if (answer === 500) return new Response('', { status: 500 })
  return Response.json(answer)
}
test.beforeEach(() => {
  process.env.BACKUP_URL = 'http://backupd:8098/'
  resetBackup()
  calls = []
  answer = SUMMARY
  globalThis.__homeBackupFetch = stand
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-04T15:00:00+07:00') })
})
test.afterEach(() => {
  delete process.env.BACKUP_URL
  mock.timers.reset()
})

test('only known fields reach the page: counts of warnings, never their text', () => {
  const b = cleanBackup(SUMMARY)
  assert.equal(b.reachable, true)
  assert.equal(b.status, 'warning')
  assert.deepEqual(b.last, { at: Date.parse('2026-12-04T14:24:50+07:00'), ok: true, secs: 25.6, warnings: 2, errors: 0 })
  assert.equal(JSON.stringify(b).includes('zipline'), false)
  assert.equal(JSON.stringify(b).includes('/home'), false)
  const [ssd, r2] = b.targets
  assert.deepEqual(ssd, { id: 'ssd', state: 'offline', used: null, max: null, free: null, account: null, snapshots: 0, lastAt: null, added: 0, scanned: 0, history: [] })
  assert.equal(r2.used, 1062262667)
  assert.equal(r2.account, null) // -1 = unknown
  assert.deepEqual(r2.history[1], [Date.parse('2026-12-04T14:24:50+07:00'), 1062262667, 46362261])
})

test('junk is dropped: unknown ids / states / versions, bad numbers, long histories', () => {
  assert.deepEqual(cleanBackup(null), { reachable: false })
  assert.deepEqual(cleanBackup({ ...SUMMARY, version: 2 }), { reachable: false })
  const b = cleanBackup({
    ...SUMMARY, status: 'pwned',
    targets: [
      { id: 'nas', used: 1 },
      { id: 'r2', state: '<b>', used: 'lots', max: Infinity, snapshots: -3, history: Array.from({ length: 300 }, (_, i) => ({ t: new Date(i * 1e8).toISOString(), size: i + 1 })) },
    ],
  })
  assert.equal(b.status, 'never')
  assert.equal(b.targets.length, 1)
  const [r2] = b.targets
  assert.equal(r2.state, 'never')
  assert.equal(r2.used, null)
  assert.equal(r2.max, null)
  assert.equal(r2.snapshots, 0)
  assert.equal(r2.history.length, HISTORY_MAX)
  assert.equal(r2.history.at(-1)[1], 300) // the newest kept
})

test('one fetch per TTL for every tab; off without BACKUP_URL', async () => {
  const [a, b] = await Promise.all([backupStatus(), backupStatus()])
  assert.equal(a, b)
  assert.deepEqual(calls, ['/api/v1/summary'])
  mock.timers.tick(10_000)
  await backupStatus()
  assert.equal(calls.length, 1)
  mock.timers.tick(30_000)
  await backupStatus()
  assert.equal(calls.length, 2)
  delete process.env.BACKUP_URL
  assert.equal(await backupStatus(), null)
})

test('a stopped or broken backupd: reachable false, remembered', async () => {
  answer = 'down'
  assert.deepEqual(await backupStatus(), { reachable: false })
  answer = SUMMARY
  assert.deepEqual(await backupStatus(), { reachable: false }) // still the remembered failure
  mock.timers.tick(31_000)
  assert.equal((await backupStatus()).reachable, true)
  resetBackup()
  answer = 500
  assert.deepEqual(await backupStatus(), { reachable: false })
})

test('sizes and changes read like the disk label (decimal)', () => {
  assert.equal(size(1062262667), '1.06 GB')
  assert.equal(size(1e10), '10 GB')
  assert.equal(size(476.9e9), '477 GB')
  assert.equal(size(46362261), '46 MB')
  assert.equal(size(8.4e6), '8.4 MB')
  assert.equal(size(2.5e12), '2.5 TB')
  assert.equal(size(null), '--')
  assert.equal(delta(46362261), '+46 MB')
  assert.equal(delta(-1.2e9), '−1.2 GB')
  assert.equal(delta(10), '±0')
  assert.equal(delta(null), '--')
})

test('the bar: this backup, plus the account\'s other buckets on R2', () => {
  assert.deepEqual(fill({ used: 1.06e9, max: 1e10, account: null }), { mine: 10.6, other: 0, full: 11 })
  assert.deepEqual(fill({ used: 1e9, max: 1e10, account: 8.8e9 }), { mine: 10, other: 78, full: 88 })
  assert.deepEqual(fill({ used: 6e9, max: 1e10, account: 12e9 }), { mine: 60, other: 40, full: 100 }) // over the tier: capped
  assert.equal(fill({ used: null, max: 1e10 }), null)
  assert.equal(fill({ used: 5, max: null }), null)
})

test('changes: since the night before and over the whole line', () => {
  const day = 86_400_000
  assert.deepEqual(changes([[0, 100], [day, 150], [3 * day, 130]]), { night: -20, span: 30, days: 3 })
  assert.deepEqual(changes([[0, 100]]), { night: null, span: null, days: 0 })
  assert.deepEqual(changes([]), { night: null, span: null, days: 0 })
})

test('the line: own scale, flat sits in the middle, one point is a dot', () => {
  const s = spark([[0, 100], [10, 200]], 100, 24, 2)
  assert.equal(s.line, '2,22 98,2')
  assert.equal(s.area, '2,24 2,22 98,2 98,24')
  assert.equal(s.single, false)
  const flat = spark([[0, 5e9], [10, 5e9]], 100, 24, 2)
  assert.deepEqual(flat.dot, [98, 12])
  const one = spark([[0, 7]], 100, 24)
  assert.equal(one.single, true)
  assert.deepEqual(one.dot, [98, 12])
  assert.equal(spark([]), null)
})

test('when / took / stale', () => {
  const now = new Date(2026, 11, 4, 15, 0).getTime()
  assert.equal(when(new Date(2026, 11, 4, 3, 0).getTime(), now), '03:00')
  assert.equal(when(new Date(2026, 11, 3, 3, 5).getTime(), now), 'yesterday 03:05')
  assert.equal(when(new Date(2026, 11, 5, 3, 0).getTime(), now), 'tomorrow 03:00')
  assert.equal(when(new Date(2026, 10, 28, 3, 0).getTime(), now), '28 Nov 03:00')
  assert.equal(when(null, now), '--')
  assert.equal(took(25.6), '26 s')
  assert.equal(took(185), '3 min')
  assert.equal(took(3900), '1 h 05')
  assert.equal(stale({ status: 'ok', last: { at: now - 37 * 3_600_000 } }, now), true)
  assert.equal(stale({ status: 'running', last: { at: now - 37 * 3_600_000 } }, now), false)
  assert.equal(stale({ status: 'ok', last: { at: now - 3_600_000 } }, now), false)
})

test('an SSD that was never plugged in has no row; one that went away does', () => {
  const r2 = { id: 'r2', state: 'ok', used: 1, history: [[0, 1]] }
  const never = { id: 'ssd', state: 'offline', used: null, history: [] }
  const gone = { id: 'ssd', state: 'offline', used: 7.6e9, history: [[0, 7.6e9]] }
  const waiting = { id: 'ssd', state: 'never', used: null, history: [] } // mounted, first run still to come
  assert.deepEqual(shownTargets([never, r2]), [r2])
  assert.deepEqual(shownTargets([gone, r2]), [gone, r2])
  assert.deepEqual(shownTargets([waiting, r2]), [waiting, r2])
  assert.deepEqual(shownTargets(undefined), [])
})
