// The upstream line and shared asks (lib/upstream-line.js): the cards' asks reach the internal services a few at a time.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { limiter, shared } from './upstream-line.js'

const wait = (ms) => new Promise((r) => setTimeout(r, ms))

test('limiter: never more than max at once, all run, in order, errors stay with their task', async () => {
  const run = limiter(3)
  let now = 0, peak = 0
  const order = []
  const task = (i) => async () => {
    now++, (peak = Math.max(peak, now))
    order.push(i)
    await wait(10)
    now--
    if (i === 4) throw new Error('four')
    return i
  }
  const out = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => run(task(i))))
  assert.equal(peak, 3)
  assert.deepEqual(order, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
  assert.equal(out[4].status, 'rejected')
  assert.deepEqual(out.filter((o) => o.status === 'fulfilled').map((o) => o.value), [0, 1, 2, 3, 5, 6, 7, 8, 9])
})

test('shared: callers arriving together share one ask; once it ends the next caller asks again', async () => {
  const ask = shared()
  let calls = 0
  const slow = async () => (calls++, await wait(10), calls)
  const [a, b] = await Promise.all([ask('k', slow), ask('k', slow)])
  assert.deepEqual([a, b, calls], [1, 1, 1])
  assert.equal(await ask('k', slow), 2)
  await assert.rejects(ask('x', async () => { throw new Error('boom') }))
  assert.equal(await ask('x', async () => 'ok'), 'ok') // a failure isn't kept either
})
