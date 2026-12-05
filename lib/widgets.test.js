// The widget helpers that shape upstream answers into card chips (lib/widgets.js): transfer rates, Redis INFO,
// Memos' and Zipline's stats, and the Redis widget end to end against a stand-in server speaking RESP.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { WIDGETS, memoStats, parseInfo, rate, size, ziplineStats } from './widgets.js'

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
