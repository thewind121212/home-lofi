// The widget helpers that shape upstream answers into card chips (lib/widgets.js): transfer rates, Redis INFO,
// Memos' and Zipline's stats, and the Redis widget end to end against a stand-in server speaking RESP.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import {
  LIVE_EVERY,
  SLOW_EVERY,
  WIDGETS,
  aureoleStats,
  freshStats,
  widgetOn,
  backupStats,
  holyarrsStats,
  jellyfinPublicStats,
  jellyfinStats,
  memoStats,
  memosProfileStats,
  nocodbHealthStats,
  openclawStats,
  parseInfo,
  prowlarrStats,
  qbittorrentStats,
  rate,
  rspamdStats,
  scrutinyStats,
  size,
  uptime,
  ziplineStats,
} from './widgets.js'

test('rate: bytes per second, readable', () => {
  assert.equal(rate(0), '0 B/s')
  assert.equal(rate(undefined), '0 B/s')
  assert.equal(rate(900), '900 B/s')
  assert.equal(rate(1536), '1.5 KB/s')
  assert.equal(rate(50 * 1024 * 1024), '50 MB/s')
})

test('parseInfo: fields, and keys summed over every db', () => {
  const i = parseInfo('# Server\r\nredis_version:7.2.4\r\nused_memory_human:1.50M\r\n# Keyspace\r\ndb0:keys=12,expires=0,avg_ttl=0\r\ndb3:keys=5,expires=1,avg_ttl=9\r\n')
  assert.equal(i.redis_version, '7.2.4')
  assert.equal(i.used_memory_human, '1.50M')
  assert.equal(i.keys, 17)
  assert.equal(parseInfo('# Keyspace\r\n').keys, 0)
})

test('memoStats: the *Count numbers, labelled, at most 4; nothing usable -> null', () => {
  assert.deepEqual(memoStats({ memoCount: 1234, userCount: '2', attachmentCount: 7, version: '26', tagCount: 3, linkCount: 1 }), [
    ['Memo', '1,234'], ['User', '2'], ['Attachment', '7'], ['Tag', '3'],
  ])
  assert.deepEqual(memoStats({ todoItemCount: 4 }), [['Todo Item', '4']])
  assert.equal(memoStats({ version: '26' }), null)
  assert.equal(memoStats(null), null)
})

test('size: bytes, readable', () => {
  assert.equal(size(0), '0 B')
  assert.equal(size(undefined), '0 B')
  assert.equal(size(900), '900 B')
  assert.equal(size(1536), '1.5 KB')
  assert.equal(size(250 * 2 ** 20), '250 MB')
  assert.equal(size(3.25 * 2 ** 30), '3.3 GB')
})

test('ziplineStats: files, storage, views, links; nothing -> null', () => {
  assert.deepEqual(
    ziplineStats({ filesUploaded: 1200, favoriteFiles: 2, views: 45, avgViews: 1, storageUsed: 5 * 2 ** 20, avgStorageUsed: 9, urlsCreated: 3, urlViews: 8, sortTypeCount: {} }),
    [['Files', '1,200'], ['Storage', '5.0 MB'], ['Views', '45'], ['Links', '3']],
  )
  assert.deepEqual(ziplineStats({}), [['Files', '0'], ['Storage', '0 B'], ['Views', '0'], ['Links', '0']])
  assert.equal(ziplineStats(null), null)
})

test('zipline widget: raw token in authorization, /api/user/stats', async (t) => {
  const seen = []
  const { createServer: http } = await import('node:http')
  const server = http((req, res) => {
    seen.push([req.url, req.headers.authorization])
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ filesUploaded: 7, storageUsed: 2048, views: 1, urlsCreated: 0 }))
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  process.env.ZIPLINE_URL = `http://127.0.0.1:${server.address().port}`
  process.env.ZIPLINE_TOKEN = 'tok'
  assert.deepEqual(await WIDGETS.zipline.stats(), [['Files', '7'], ['Storage', '2.0 KB'], ['Views', '1'], ['Links', '0']])
  assert.deepEqual(seen, [['/api/user/stats', 'tok']])
})

test('redis widget: AUTH then INFO over RESP', async (t) => {
  const seen = []
  const body = 'used_memory_human:2.00M\r\nconnected_clients:3\r\ninstantaneous_ops_per_sec:9\r\ndb0:keys=41,expires=0,avg_ttl=0\r\n'
  const server = createServer((s) => {
    s.on('data', (d) => {
      for (const cmd of String(d).split('\r\n').filter(Boolean)) {
        seen.push(cmd)
        if (cmd.startsWith('AUTH')) s.write('+OK\r\n')
        // reply in two pieces: the widget must wait for the whole bulk string
        if (cmd === 'INFO') s.write(`$${Buffer.byteLength(body)}\r\n${body.slice(0, 20)}`), setTimeout(() => s.write(body.slice(20) + '\r\n'), 20)
      }
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  process.env.REDIS_URL = `redis://:p%40ss@127.0.0.1:${server.address().port}`
  assert.deepEqual(await WIDGETS.redis.stats(), [['Keys', '41'], ['Memory', '2.00M'], ['Clients', '3'], ['Ops/s', '9']])
  assert.deepEqual(seen, ['AUTH p@ss', 'INFO'])
})

test('uptime: compact duration strings that fit narrow chips', () => {
  assert.equal(uptime(0), '0m')
  assert.equal(uptime(18 * 60_000), '18m')
  assert.equal(uptime(6 * 3600_000 + 25 * 60_000), '6h')
  assert.equal(uptime(47 * 3600_000), '1d 23h')
  assert.equal(uptime(48 * 3600_000), '2d')
  assert.equal(uptime(14 * 86_400_000 + 5 * 3600_000), '14d')
})

test('scrutinyStats: skips archived drives, reports passed/total, max temp, total capacity', () => {
  const sample = {
    data: {
      summary: {
        a: { device: { archived: false, device_status: 0, capacity: 750e9 }, smart: { temp: 37 } },
        b: { device: { archived: false, device_status: 0, capacity: 512e9 }, smart: { temp: 50 } },
        c: { device: { archived: false, device_status: 2, capacity: 256e9 }, smart: {} },
        d: { device: { archived: true, device_status: 1, capacity: 999e9 }, smart: { temp: 99 } },
      },
    },
  }
  assert.deepEqual(scrutinyStats(sample), [['Drives', '2/3 ok'], ['Max temp', '50°C'], ['Capacity', '1.4 TB']])
  assert.equal(scrutinyStats({ data: { summary: {} } }), null)
  assert.equal(scrutinyStats(null), null)
})

test('backupStats: counts healthy hosts, total snapshots, and R2 account usage', () => {
  const sample = {
    version: 1,
    hosts: [
      {
        slug: 'home', online: true, status: 'ok',
        targets: [
          { id: 'ssd', state: 'ok', used: 4e9, snapshots: 1 },
          { id: 'r2', state: 'ok', used: 2.8e9, account_used: 3.87 * 2 ** 30, snapshots: 3 },
          { id: 'gdrive', state: 'never', used: 100e9, snapshots: 0 },
        ],
      },
      {
        slug: 'razer', online: true, status: 'ok',
        targets: [
          { id: 'ssd', state: 'ok', used: 4e9, snapshots: 1 },
          { id: 'r2', state: 'ok', used: 0.9e9, account_used: 3.87 * 2 ** 30, snapshots: 2 },
        ],
      },
    ],
  }
  assert.deepEqual(backupStats(sample), [['Hosts', '2/2 ok'], ['Snapshots', '7'], ['R2', '3.9 GB']])
  assert.equal(backupStats({ hosts: [] }), null)
  assert.equal(backupStats(null), null)
})

test('openclawStats: ready/degraded + uptime + optional failing count', () => {
  assert.deepEqual(openclawStats({ ready: true, failing: [], uptimeMs: 170_237_690 }), [['Status', 'Ready'], ['Uptime', '1d 23h']])
  assert.deepEqual(openclawStats({ ready: false, failing: ['telegram'], uptimeMs: 120_000 }), [['Status', 'Degraded'], ['Uptime', '2m'], ['Failing', '1']])
  assert.deepEqual(openclawStats({ ready: true }), [['Status', 'Ready']])
  assert.equal(openclawStats(null), null)
})

test('jellyfin, holyarrs, qbittorrent, prowlarr, rspamd, memos/nocodb formatters', () => {
  assert.deepEqual(jellyfinStats({ MovieCount: 142, SeriesCount: 28 }, [{ NowPlayingItem: { Id: '1' } }, {}]), [['Movies', '142'], ['Series', '28'], ['Playing', '1']])
  assert.deepEqual(jellyfinPublicStats({ Version: '12.4.0' }), [['Status', 'Ready'], ['Version', '12.4.0']])
  assert.deepEqual(holyarrsStats({ kinds: [{ kind: 'movie', titles: 50, files: 52, bytes: 200 * 2 ** 30 }, { kind: 'show', titles: 12, files: 240, bytes: 312 * 2 ** 30 }] }), [['Titles', '62'], ['Files', '292'], ['On disk', '512 GB']])
  assert.deepEqual(qbittorrentStats({ dl_info_speed: 2048, up_info_speed: 512 }, [{}, {}, {}]), [['Torrents', '3'], ['Down', '2.0 KB/s'], ['Up', '512 B/s']])
  assert.deepEqual(prowlarrStats([{ enable: true }, { enable: false }, { enable: true }], { indexers: [{ numberOfQueries: 40, numberOfGrabs: 5 }, { numberOfQueries: 10, numberOfGrabs: 2 }] }), [['Indexers', '2/3'], ['Queries', '50'], ['Grabs', '7']])
  assert.deepEqual(rspamdStats({ scanned: 120, spam_count: 14, ham_count: 106 }), [['Scanned', '120'], ['Spam', '14'], ['Ham', '106']])
  assert.deepEqual(memosProfileStats({ version: '26.11.3', accessMode: 'INSTANCE_ACCESS_MODE_PRIVATE' }), [['Version', '26.11.3'], ['Mode', 'Private']])
  assert.deepEqual(nocodbHealthStats({ message: 'OK', uptime: 170_102 }), [['Status', 'OK'], ['Uptime', '1d 23h']])
})

test('new widgets end-to-end: auth headers, cookie login, and URL-only fallbacks', async (t) => {
  const { createServer: http } = await import('node:http')
  const seen = []
  const server = http((req, res) => {
    seen.push([req.method, req.url, req.headers['x-api-key'] || req.headers['x-emby-token'] || req.headers.authorization || req.headers.cookie || ''])
    res.setHeader('content-type', 'application/json')
    if (req.url === '/ready') return res.end(JSON.stringify({ ready: true, failing: [], uptimeMs: 7_200_000 }))
    if (req.url === '/System/Info/Public') return res.end(JSON.stringify({ Version: '12.4.0' }))
    if (req.url === '/Items/Counts') return res.end(JSON.stringify({ MovieCount: 10, SeriesCount: 3 }))
    if (req.url === '/Sessions') return res.end(JSON.stringify([{ NowPlayingItem: { Name: 'A' } }]))
    if (req.url === '/healthz') return res.end('ok')
    if (req.url === '/api/v1/library/stats') return res.end(JSON.stringify({ kinds: [{ kind: 'movie', titles: 8, files: 8, bytes: 10 * 2 ** 30 }] }))
    if (req.url === '/ping') return res.end(JSON.stringify({ status: 'OK' }))
    if (req.url === '/api/v1/indexer') return res.end(JSON.stringify([{ enable: true }]))
    if (req.url === '/api/v1/indexerstats') return res.end(JSON.stringify({ indexers: [{ numberOfQueries: 12, numberOfGrabs: 3 }] }))
    if (req.url === '/api/v2/auth/login') {
      res.setHeader('set-cookie', 'SID=abc123; Path=/')
      res.setHeader('content-type', 'text/plain')
      return res.end('Ok.')
    }
    if (req.url === '/api/v2/transfer/info') {
      if (req.headers.cookie !== 'SID=abc123') { res.statusCode = 403; return res.end('Forbidden') }
      return res.end(JSON.stringify({ dl_info_speed: 1024, up_info_speed: 0 }))
    }
    if (req.url === '/api/v2/torrents/info') {
      if (req.headers.cookie !== 'SID=abc123') { res.statusCode = 403; return res.end('Forbidden') }
      return res.end(JSON.stringify([{}, {}]))
    }
    if (req.url === '/') { res.setHeader('content-type', 'text/html'); return res.end('<html>qBt</html>') }
    if (req.url === '/api/instance/profile') return res.end(JSON.stringify({ version: '26.11.3', accessMode: 'INSTANCE_ACCESS_MODE_PRIVATE' }))
    if (req.url === '/api/healthcheck') return res.end(JSON.stringify({ pass: true }))
    if (req.url === '/api/v1/health') return res.end(JSON.stringify({ message: 'OK', uptime: 3600 }))
    if (req.url === '/manifest.json') return res.end(JSON.stringify({ name: 'Home Assistant' }))
    res.statusCode = 404
    res.end('{}')
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  const base = `http://127.0.0.1:${server.address().port}`

  process.env.OPENCLAW_URL = base
  process.env.OPENCLAW_TOKEN = 'oc-tok'
  assert.deepEqual(await WIDGETS.openclaw.stats(), [['Status', 'Ready'], ['Uptime', '2h']])

  process.env.JELLYFIN_URL = base
  delete process.env.JELLYFIN_API_KEY
  assert.deepEqual(await WIDGETS.jellyfin.stats(), [['Status', 'Ready'], ['Version', '12.4.0']])
  process.env.JELLYFIN_API_KEY = 'jf-key'
  assert.deepEqual(await WIDGETS.jellyfin.stats(), [['Movies', '10'], ['Series', '3'], ['Playing', '1']])

  process.env.HOLYARRS_URL = base
  delete process.env.HOLYARRS_API_KEY
  assert.deepEqual(await WIDGETS.holyarrs.stats(), [['Status', 'OK']])
  process.env.HOLYARRS_API_KEY = 'ha-key'
  assert.deepEqual(await WIDGETS.holyarrs.stats(), [['Titles', '8'], ['Files', '8'], ['On disk', '10 GB']])

  process.env.PROWLARR_URL = base
  delete process.env.PROWLARR_API_KEY
  assert.deepEqual(await WIDGETS.prowlarr.stats(), [['Status', 'OK']])
  process.env.PROWLARR_API_KEY = 'pr-key'
  assert.deepEqual(await WIDGETS.prowlarr.stats(), [['Indexers', '1/1'], ['Queries', '12'], ['Grabs', '3']])

  process.env.QBT_URL = base
  delete process.env.QBT_USER
  delete process.env.QBT_PASS
  assert.deepEqual(await WIDGETS.qbittorrent.stats(), [['Web UI', 'Ready']])
  process.env.QBT_USER = 'admin'
  process.env.QBT_PASS = 'secret'
  assert.deepEqual(await WIDGETS.qbittorrent.stats(), [['Torrents', '2'], ['Down', '1.0 KB/s'], ['Up', '0 B/s']])

  process.env.MEMOS_URL = base; delete process.env.MEMOS_TOKEN
  assert.deepEqual(await WIDGETS.memos.stats(), [['Version', '26.11.3'], ['Mode', 'Private']])
  process.env.ZIPLINE_URL = base; delete process.env.ZIPLINE_TOKEN
  assert.deepEqual(await WIDGETS.zipline.stats(), [['Status', 'Healthy']])
  process.env.NOCODB_URL = base; delete process.env.NOCODB_TOKEN
  assert.deepEqual(await WIDGETS.nocodb.stats(), [['Status', 'OK'], ['Uptime', '1h']])
  process.env.HA_URL = base; delete process.env.HA_TOKEN
  assert.deepEqual(await WIDGETS.homeassistant.stats(), [['Status', 'Ready']])

  assert.ok(seen.some(([, u, a]) => u === '/ready' && a === 'Bearer oc-tok'))
  assert.ok(seen.some(([, u, a]) => u === '/Items/Counts' && a === 'jf-key'))
  assert.ok(seen.some(([, u, a]) => u === '/api/v1/library/stats' && a === 'ha-key'))
  assert.ok(seen.some(([, u, a]) => u === '/api/v1/indexer' && a === 'pr-key'))
})

test('mail widget: IMAP LOGIN + STATUS INBOX over TCP', async (t) => {
  const cmds = []
  const server = createServer((s) => {
    s.write('* OK IMAP4rev1 Ready\r\n')
    let buf = ''
    s.on('data', (d) => {
      buf += String(d)
      let nl
      while ((nl = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, nl)
        buf = buf.slice(nl + 2)
        cmds.push(line)
        if (line.startsWith('A1 LOGIN')) s.write('A1 OK Logged in\r\n')
        else if (line.startsWith('A2 STATUS')) {
          s.write('* STATUS INBOX (MESSAGES 82 UNSEEN 8)\r\n')
          s.write('A2 OK Status completed\r\n')
        } else if (line.startsWith('A3 LOGOUT')) {
          s.write('* BYE Logging out\r\nA3 OK Logout completed\r\n')
          s.end()
        }
      }
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  process.env.MAIL_URL = `imap://linh%40example.com:p%22ss@127.0.0.1:${server.address().port}`
  delete process.env.MAIL_PASS
  assert.deepEqual(await WIDGETS.mail.stats(), [['Unread', '8'], ['Inbox', '82']])
  assert.deepEqual(cmds.slice(0, 2), ['A1 LOGIN "linh@example.com" "p\\"ss"', 'A2 STATUS INBOX (MESSAGES UNSEEN)'])
})

test('mail widget: Rspamd /stat and webmail URL fallback', async (t) => {
  const { createServer: http } = await import('node:http')
  const server = http((req, res) => {
    if (req.url === '/stat' && req.headers.password === 'rp') {
      res.setHeader('content-type', 'application/json')
      return res.end(JSON.stringify({ scanned: 50, spam_count: 5, ham_count: 45 }))
    }
    res.setHeader('content-type', 'text/html')
    res.end('<html>Mail</html>')
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  const base = `http://127.0.0.1:${server.address().port}`
  process.env.MAIL_URL = base
  process.env.MAIL_PASS = 'rp'
  assert.deepEqual(await WIDGETS.mail.stats(), [['Scanned', '50'], ['Spam', '5'], ['Ham', '45']])
  delete process.env.MAIL_PASS
  assert.deepEqual(await WIDGETS.mail.stats(), [['Webmail', 'Ready']])
})

test('cvewatch widget: If-Modified-Since, a 304 keeps the last chips without a download', async (t) => {
  const { createServer: http } = await import('node:http')
  const seen = []
  let modified = 'Wed, 09 Dec 2026 22:31:57 GMT'
  let p1 = 2
  const server = http((req, res) => {
    seen.push([req.url, req.headers['if-modified-since'] ?? ''])
    if (req.headers['if-modified-since'] === modified) { res.statusCode = 304; return res.end() }
    res.setHeader('last-modified', modified)
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ generated_at: '2026-12-09T22:30:00Z', summary: { p1, p2: 5, p4: 40 } }))
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  process.env.CVEWATCH_URL = `http://127.0.0.1:${server.address().port}/`
  const chips = [['Patch now', '2'], ['Patch soon', '5'], ['OK', '40'], ['Scanned', '12-09 22:30']]
  assert.deepEqual(await WIDGETS.cvewatch.stats(), chips)
  assert.deepEqual(await WIDGETS.cvewatch.stats(), chips) // 304
  modified = 'Thu, 10 Dec 2026 22:31:57 GMT' // the next night's scan
  p1 = 0
  assert.deepEqual((await WIDGETS.cvewatch.stats())[0], ['Patch now', '0'])
  assert.deepEqual(seen, [
    ['/latest.json', ''],
    ['/latest.json', 'Wed, 09 Dec 2026 22:31:57 GMT'],
    ['/latest.json', 'Wed, 09 Dec 2026 22:31:57 GMT'],
  ])
})

test('freshStats: asked fresh every time, together-asks share one call, pace from the widget, unknown -> null', async (t) => {
  const { createServer: http } = await import('node:http')
  let hits = 0
  const server = http((req, res) => {
    hits++
    res.setHeader('content-type', 'application/json')
    setTimeout(() => res.end(JSON.stringify({ filesUploaded: hits, storageUsed: 0, views: 0, urlsCreated: 0 })), 30)
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  process.env.ZIPLINE_URL = `http://127.0.0.1:${server.address().port}`
  process.env.ZIPLINE_TOKEN = 'tok'
  const [a, b] = await Promise.all([freshStats('zipline'), freshStats('zipline')])
  assert.equal(hits, 1) // two cards at once: one upstream call
  assert.deepEqual(a, b)
  assert.equal(a.stats[0][1], '1')
  assert.equal(a.every, SLOW_EVERY) // zipline is a slow count
  const c = await freshStats('zipline')
  assert.equal(hits, 2) // nothing kept: the next ask goes to the service again
  assert.equal(c.stats[0][1], '2')
  assert.deepEqual(await freshStats('nope'), { stats: null, every: SLOW_EVERY })
  assert.equal(widgetOn('constructor'), false) // only real widget ids
  delete process.env.ZIPLINE_URL
  assert.equal(widgetOn('zipline'), false)
})

test('freshStats: a failed ask -> null, asked again in 30 s even for a slow widget', async () => {
  process.env.ZIPLINE_URL = 'http://127.0.0.1:9' // nothing listens
  assert.deepEqual(await freshStats('zipline'), { stats: null, every: LIVE_EVERY })
  delete process.env.ZIPLINE_URL
})

test('aureoleStats: watching (films + live), transcodes, GPU asleep / %, a stuck engine first; nothing -> null', () => {
  const m = (name, v, extra = {}) => ({ metric: { __name__: `aureole_${name}`, host: 'razer', ...extra }, value: [1, String(v)] })
  const idle = [m('viewers_watching', 0), m('live_viewers', 0), m('transcodes_running', 0), m('transcodes_max', 6), m('engine_responsive', 1), m('gpu_runtime_active', 0)]
  assert.deepEqual(aureoleStats(idle), [['Watching', '0'], ['Transcodes', '0/6'], ['GPU', 'Asleep']])
  const busy = [m('viewers_watching', 2), m('live_viewers', 1), m('transcodes_running', 2), m('transcodes_max', 6), m('engine_responsive', 1), m('gpu_runtime_active', 1), m('gpu_utilization_percent', 37.6), m('sessions', 4, { status: 'running' })]
  assert.deepEqual(aureoleStats(busy), [['Watching', '3'], ['Transcodes', '2/6'], ['GPU', '38%']])
  assert.deepEqual(aureoleStats([...idle.slice(0, 4), m('engine_responsive', 0)]), [['Engine', 'Stuck'], ['Watching', '0'], ['Transcodes', '0/6']])
  assert.equal(aureoleStats([]), null) // the Razer off: no series in the lookback
  assert.equal(aureoleStats(null), null)
})

test('aureole widget: one instant query to Prometheus for the aureole_* series', async (t) => {
  const { createServer: http } = await import('node:http')
  const seen = []
  const server = http((req, res) => {
    seen.push(decodeURIComponent(req.url))
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ status: 'success', data: { resultType: 'vector', result: [
      { metric: { __name__: 'aureole_viewers_watching' }, value: [1, '1'] },
      { metric: { __name__: 'aureole_transcodes_max' }, value: [1, '6'] },
    ] } }))
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  process.env.AUREOLE_METRICS_URL = `http://127.0.0.1:${server.address().port}/`
  assert.deepEqual(await WIDGETS.aureole.stats(), [['Watching', '1'], ['Transcodes', '0/6']])
  assert.equal(seen.length, 1)
  assert.match(seen[0], /^\/api\/v1\/query\?query=\{__name__=~"aureole_\(viewers_watching\|/)
  delete process.env.AUREOLE_METRICS_URL
})
