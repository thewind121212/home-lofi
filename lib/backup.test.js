// The Backup block: lib/backup.js (backupd's summary -> the page, the shared cache, a stopped backupd) with backupd
// stood in (globalThis.__homeBackupFetch), and lib/backup-view.js (sizes, the bar, the change, the line).
import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { backupStatus, cleanBackup, cleanPiloup, parseBackupHosts, resetBackup, HISTORY_MAX } from './backup.js'
import { changes, combinedRun, delta, fill, hostsOf, sharedR2, shownTargets, size, spark, stale, took, when } from './backup-view.js'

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
  delete process.env.PILOUP_URL
  process.env.BACKUP_URL = 'http://backupd:8098/'
  resetBackup()
  calls = []
  answer = SUMMARY
  globalThis.__homeBackupFetch = stand
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-04T15:00:00+07:00') })
})
test.afterEach(() => {
  delete process.env.PILOUP_URL
  delete process.env.BACKUP_URL
  delete process.env.BACKUP_HOSTS
  delete process.env.SERVER_NAME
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

test('parseBackupHosts and multi-host backupStatus (one offline still shows the other)', async () => {
  assert.deepEqual(parseBackupHosts('[{"name":"razer","url":"http://10.10.0.162:8099/"},{"name":"","url":"http://x"},{"name":"bad","url":"ftp://x"}]'), [
    { name: 'razer', url: 'http://10.10.0.162:8099' },
  ])
  assert.deepEqual(parseBackupHosts('not json'), [])

  process.env.SERVER_NAME = 'lenovo'
  process.env.BACKUP_HOSTS = JSON.stringify([{ name: 'razer', url: 'http://10.10.0.162:8099' }])
  resetBackup()
  globalThis.__homeBackupFetch = async (url) => {
    if (url.includes('10.10.0.162')) throw new TypeError('down')
    return Response.json(SUMMARY)
  }
  const res = await backupStatus()
  assert.equal(res.reachable, true)
  assert.equal(res.hosts.length, 2)
  assert.equal(res.hosts[0].name, 'lenovo')
  assert.equal(res.hosts[0].reachable, true)
  assert.equal(res.hosts[1].name, 'razer')
  assert.equal(res.hosts[1].reachable, false)
})

test('hostsOf, sharedR2, and combinedRun across two hosts', () => {
  const now = Date.parse('2026-12-05T13:00:00+07:00')
  const h1 = {
    name: 'lenovo', reachable: true, status: 'warning',
    last: { at: Date.parse('2026-12-05T03:00:00+07:00'), ok: true, warnings: 1, errors: 0 },
    targets: [{ id: 'r2', state: 'ok', used: 2.8e9, max: 1e10, account: 2.8e9 }],
  }
  const h2 = {
    name: 'razer', reachable: true, status: 'ok',
    last: { at: Date.parse('2026-12-05T03:30:00+07:00'), ok: true, warnings: 0, errors: 0 },
    targets: [{ id: 'r2', state: 'ok', used: 6e8, max: 1e10, account: null }],
  }
  assert.equal(hostsOf({ reachable: true, hosts: [h1, h2] }).length, 2)
  assert.equal(hostsOf(h1).length, 1)

  const r2 = sharedR2([h1, h2])
  assert.equal(r2.mine, 3.4e9)
  assert.equal(r2.account, 3.4e9)
  assert.equal(r2.other, 0)
  assert.equal(r2.free, 6.6e9)
  assert.equal(r2.full, 34)
  assert.deepEqual(r2.parts, [
    { name: 'lenovo', used: 2.8e9, pct: 28 },
    { name: 'razer', used: 6e8, pct: 6 },
  ])

  assert.deepEqual(combinedRun([h1, h2], now), { kind: 'warning', lastAt: h2.last.at, warnings: 1, errors: 0, count: 2 })
  assert.equal(combinedRun([h1, { ...h2, reachable: false }], now).kind, 'offline')
  assert.equal(combinedRun([h1, { ...h2, status: 'running' }], now).kind, 'running')
  assert.equal(combinedRun([{ ...h1, reachable: false }, { ...h2, reachable: false }], now).kind, 'all-offline')
})

test('flat R2 backupd schema (Razer) with /api/v1/history', async () => {
  const razerSummary = {
    host: 'razer',
    running: false,
    next_run_at: '2026-12-06T03:30:00+07:00',
    last_run: {
      started_at: '2026-12-05T13:09:50+07:00',
      duration_seconds: 34.89,
      status: 'ok',
      total_bytes_processed: 806283476,
      data_added: 794788204,
      repo_raw_bytes: 479918833,
      snapshot_count: 1,
    },
    repo_raw_bytes: 479918833,
    snapshot_count: 1,
  }
  const razerHistory = {
    host: 'razer',
    runs: [
      { started_at: '2026-12-05T13:09:50+07:00', dry_run: false, repo_raw_bytes: 479918833, data_added: 794788204 },
      { started_at: '2026-12-05T13:00:00+07:00', dry_run: true, repo_raw_bytes: 123, data_added: 123 },
    ],
  }
  process.env.SERVER_NAME = 'lenovo'
  process.env.BACKUP_HOSTS = JSON.stringify([{ name: 'razer', url: 'http://10.10.0.162:8108' }])
  resetBackup()
  globalThis.__homeBackupFetch = async (url) => {
    if (url.includes('10.10.0.162') && url.includes('/history')) return Response.json(razerHistory)
    if (url.includes('10.10.0.162')) return Response.json(razerSummary)
    return Response.json(SUMMARY)
  }
  const res = await backupStatus()
  assert.equal(res.reachable, true)
  const razer = res.hosts[1]
  assert.equal(razer.name, 'razer')
  assert.equal(razer.reachable, true)
  assert.equal(razer.status, 'ok')
  assert.equal(razer.last.secs, 34.89)
  assert.equal(razer.targets.length, 1)
  assert.equal(razer.targets[0].used, 479918833)
  assert.equal(razer.targets[0].snapshots, 1)
  assert.equal(razer.targets[0].history.length, 1) // dry_run skipped
})

test('PILOUP_URL multi-host /api/v1/compat/summary (home + razer, ssd + r2 + gdrive, offline agent)', async () => {
  const multi = {
    version: 1,
    hosts: [
      {
        slug: 'home',
        name: 'Home',
        mode: 'local',
        online: true,
        version: 1,
        status: 'ok',
        running: false,
        next_run: '2026-12-07T03:00:00+07:00',
        last_run: { time: '2026-12-06T08:55:29Z', ok: true, seconds: 233, warnings: 0, errors: 0 },
        targets: [
          { id: 'ssd', name: 'Razer SSD', state: 'ok', used: 4.87e9, max: 15.17e9, free: 10.3e9, account_used: -1, snapshots: 1, last_time: '2026-12-06T08:59:22Z', last_added: 3.37e9, scanned: 6.72e9, history: [{ t: '2026-12-06T08:59:22Z', size: 3.37e9, added: 3.37e9 }] },
          { id: 'r2', name: 'Cloudflare R2', state: 'ok', used: 2.82e9, max: 1e10, free: 6.29e9, account_used: 3.71e9, snapshots: 3, last_time: '2026-12-05T04:03:23Z', last_added: 1.74e9, scanned: 5.06e9, history: [{ t: '2026-12-05T04:03:23Z', size: 2.82e9, added: 1.74e9 }] },
          { id: 'gdrive', name: 'Google Drive', state: 'ok', used: 2.1e9, max: 1.5e10, free: 1.29e10, account_used: -1, snapshots: 0, last_time: '2026-12-06T08:56:00Z', last_added: 1e7, scanned: 2.1e9, history: [] },
        ],
      },
      {
        slug: 'razer',
        name: 'Razer',
        mode: 'agent',
        online: true,
        version: 1,
        status: 'ok',
        running: false,
        next_run: '2026-12-07T03:30:00+07:00',
        last_run: { time: '2026-12-06T08:40:16Z', ok: true, seconds: 84.7, warnings: 0, errors: 0 },
        targets: [
          { id: 'ssd', name: 'Razer SSD', state: 'ok', used: 4.87e9, max: 15.17e9, free: 10.3e9, account_used: -1, snapshots: 1, last_time: '2026-12-06T08:41:41Z', last_added: 7.08e8, scanned: 1.2e9, history: [{ t: '2026-12-06T08:41:41Z', size: 7.08e8, added: 7.08e8 }] },
          { id: 'r2', name: 'Cloudflare R2', state: 'ok', used: 8.98e8, max: 1e10, free: 6.29e9, account_used: 3.71e9, snapshots: 2, last_time: '2026-12-06T08:37:25Z', last_added: 8.4e8, scanned: 1.2e9, history: [{ t: '2026-12-06T08:37:25Z', size: 8.98e8, added: 8.4e8 }] },
        ],
      },
    ],
  }

  process.env.SERVER_NAME = 'lenovo'
  process.env.PILOUP_URL = 'http://piloup:8099/'
  process.env.BACKUP_HOSTS = JSON.stringify([{ name: 'razer', url: 'http://10.10.0.162:8108' }]) // ignored when PILOUP_URL is set
  resetBackup()
  const hit = []
  globalThis.__homeBackupFetch = async (url) => {
    hit.push(url)
    return Response.json(multi)
  }

  const res = await backupStatus()
  assert.deepEqual(hit, ['http://piloup:8099/api/v1/compat/summary?days=120'])
  assert.equal(res.reachable, true)
  assert.equal(res.hosts.length, 2)
  assert.equal(res.hosts[0].name, 'lenovo')
  assert.equal(res.hosts[0].targets.length, 3)
  assert.equal(res.hosts[0].targets[2].id, 'gdrive')
  assert.equal(res.hosts[1].name, 'razer')
  assert.equal(res.hosts[1].reachable, true)
  assert.equal(res.hosts[1].targets.length, 2)

  // Offline agent reported by piloup still renders as unreachable host while home stays reachable
  const withOffline = cleanPiloup({ ...multi, hosts: [multi.hosts[0], { ...multi.hosts[1], online: false }] }, 'lenovo')
  assert.equal(withOffline.reachable, true)
  assert.equal(withOffline.hosts[0].reachable, true)
  assert.equal(withOffline.hosts[1].name, 'razer')
  assert.equal(withOffline.hosts[1].reachable, false)
  assert.deepEqual(cleanPiloup({ version: 2, hosts: [] }), { reachable: false })
})
