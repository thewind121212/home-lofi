// At most N tasks at once, the rest wait in line (first come, first served). Server-only users: the cards' upstream
// asks (lib/widgets.js freshStats, lib/status.js probeNow) share one line, so several devices opening the page at the
// same moment still reach the internal services a few at a time instead of all in one second.
export function limiter(max) {
  let running = 0
  const line = []
  const next = () => {
    if (running >= max || !line.length) return
    running++
    const { task, resolve, reject } = line.shift()
    Promise.resolve()
      .then(task)
      .then(resolve, reject)
      .finally(() => {
        running--
        next()
      })
  }
  return (task) =>
    new Promise((resolve, reject) => {
      line.push({ task, resolve, reject })
      next()
    })
}

export const UPSTREAM_AT_ONCE = 3
export const upstream = limiter(UPSTREAM_AT_ONCE)

// One ask per key at a time: callers arriving while it runs share its answer (still fresh: nothing is kept after).
export function shared() {
  const running = new Map()
  return (key, ask) => {
    let p = running.get(key)
    if (!p) {
      p = Promise.resolve()
        .then(ask)
        .finally(() => running.delete(key))
      running.set(key, p)
    }
    return p
  }
}
