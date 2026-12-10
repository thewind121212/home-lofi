// The service cards' lazy data rules (lib/cards.js): what's due, what may show (never an old value on arrival), the
// next ask, and the page's line of card asks.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LIVE_DOT_EVERY, RETRY_EVERY, askLine, dueParts, nextAsk, showable, takeAnswer } from './cards.js'

const P = ['live', 'stats']

test('dueParts: missing or past their time', () => {
  const e = { live: { value: 1, at: 0, every: 60_000 }, stats: { value: [], at: 0, every: 900_000 } }
  assert.deepEqual(dueParts(undefined, P, 0), P)
  assert.deepEqual(dueParts(e, P, 59_999), [])
  assert.deepEqual(dueParts(e, P, 60_000), ['live'])
  assert.deepEqual(dueParts(e, P, 900_000), P)
})

test('showable: fresh shows; past its time it shows only if asked during this stay on screen', () => {
  const e = { value: 1, at: 1000, every: 30_000 }
  assert.equal(showable(undefined, 0, true, 0), false)
  assert.equal(showable(e, 20_000, false, 0), true) // within its time, on screen or not
  // came back on screen after its time: hidden (skeleton until the fresh answer)
  assert.equal(showable(e, 40_000, true, 40_000), false)
  assert.equal(showable(e, 40_000, false, 0), false)
  // still on screen since before it was asked: keeps showing until the refresh lands
  assert.equal(showable(e, 40_000, true, 500), true)
})

test('nextAsk: the earliest part to come due, at least 1 s', () => {
  const e = { live: { at: 0, every: 60_000 }, stats: { at: 0, every: 30_000 } }
  assert.equal(nextAsk(e, P, 10_000), 20_000)
  assert.equal(nextAsk(e, ['live'], 10_000), 50_000)
  assert.equal(nextAsk(e, P, 100_000), 1000)
  assert.equal(nextAsk({}, P, 0), 1000)
})

test('takeAnswer: the parts asked, their pace from the answer; a part left out -> null at a default pace', () => {
  const a = takeAnswer({ live: { value: 'old', at: 0, every: 1 } }, ['stats'], { stats: [['A', '1']], every: { stats: 900_000 } }, 5)
  assert.deepEqual(a.stats, { value: [['A', '1']], at: 5, every: 900_000 })
  assert.equal(a.live.value, 'old') // not asked: untouched
  const b = takeAnswer({}, P, null, 7) // a 4xx: nothing to show
  assert.deepEqual(b, { live: { value: null, at: 7, every: LIVE_DOT_EVERY }, stats: { value: null, at: 7, every: RETRY_EVERY } })
})

test('askLine: at most 3 at once, in order, a cancelled one never runs, a failing one frees its place', async () => {
  const line = askLine(3)
  let now = 0, peak = 0
  const ran = []
  const done = []
  const job = (i) => () => new Promise((resolve, reject) => {
    now++, (peak = Math.max(peak, now)), ran.push(i)
    setTimeout(() => (now--, done.push(i), i === 1 ? reject(new Error('x')) : resolve()), 10)
  })
  const cancels = Array.from({ length: 8 }, (_, i) => line(job(i)))
  cancels[5]()
  await new Promise((r) => setTimeout(r, 80))
  assert.equal(peak, 3)
  assert.deepEqual(ran, [0, 1, 2, 3, 4, 6, 7])
  assert.equal(done.length, 7)
})
