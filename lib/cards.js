// The service cards' lazy data (app/lazy-card.js, app/api/private/card): each card on screen asks for its own
// up/down ("live") and stat chips ("stats"), fresh from the service, at its own pace. No React here, so node:test checks it.

export const LIVE_DOT_EVERY = 60_000 // a card's up/down dot, while it is on screen
export const RETRY_EVERY = 30_000 // the card's ask itself failed (network, a deploy restarting the app)
export const CARDS_AT_ONCE = 3 // card asks in flight from one page

// entry per part: { value, at, every } (at: when it was asked, every: when to ask again)
const fresh = (e, now) => Boolean(e) && now - e.at < e.every

// the parts to ask for now: missing, or past their time
export const dueParts = (entries, parts, now) => parts.filter((p) => !fresh(entries?.[p], now))

// What a card may show for a part. Never an old value on arrival: when the card comes on screen (activeSince) a value
// past its time is hidden, and the skeleton stays until the fresh answer. While the card stays on screen, a value
// asked during this stay keeps showing until its refresh lands (no flash back to the skeleton every 30 s).
export function showable(e, now, active, activeSince) {
  if (!e) return false
  if (fresh(e, now)) return true
  return active && e.at >= activeSince
}

// ms until the next ask (the earliest part to come due), at least 1 s
export function nextAsk(entries, parts, now) {
  const left = parts.map((p) => {
    const e = entries?.[p]
    return e ? e.at + e.every - now : 0
  })
  return Math.max(1000, Math.min(...left))
}

// A card answer -> entries for the parts asked (a part the answer leaves out: nothing to show, ask again with the rest)
export function takeAnswer(entries, asked, answer, now) {
  const next = { ...entries }
  for (const p of asked) {
    const every = answer?.every?.[p] ?? (p === 'live' ? LIVE_DOT_EVERY : RETRY_EVERY)
    next[p] = { value: answer && p in answer ? answer[p] : null, at: now, every }
  }
  return next
}

// The page's line of card asks: at most `max` at once, in the order cards came on screen. A card that leaves the
// screen before its turn drops out (cancel()).
export function askLine(max = CARDS_AT_ONCE) {
  let running = 0
  const line = []
  const next = () => {
    while (running < max && line.length) {
      const job = line.shift()
      if (job.cancelled) continue
      running++
      Promise.resolve()
        .then(job.run)
        .catch(() => {})
        .finally(() => {
          running--
          next()
        })
    }
  }
  return (run) => {
    const job = { run, cancelled: false }
    line.push(job)
    next()
    return () => (job.cancelled = true)
  }
}
