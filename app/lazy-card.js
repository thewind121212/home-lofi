'use client'

// A service card's own up/down + stat chips (lib/cards.js has the rules): asked from /api/private/card only while the
// card is on screen and the page is shown, at most a few cards at once for the whole page, each part again at the
// pace the answer gives (live numbers 30 s, slow counts 15 min, the dot 60 s). Until a fresh answer: the skeleton.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { RETRY_EVERY, askLine, dueParts, nextAsk, showable, takeAnswer } from '../lib/cards'

const line = askLine()
// card key -> { live, stats } entries, for as long as the page is open: a card that comes back (a tab switch, a
// scroll) within a part's time shows it at once, one past it waits for a fresh answer (showable)
const memo = new Map()

const onVisibility = (cb) => (document.addEventListener('visibilitychange', cb), () => document.removeEventListener('visibilitychange', cb))
const pageShown = () => document.visibilityState === 'visible'
const notOnServer = () => false

// key: the card's name in memo; url: its /api/private/card?... ; parts: a constant array of 'live' / 'stats';
// enabled: false while there's nothing to ask (signed out, /api/private still loading)
// -> { ref (put it on the card's element), live, stats (undefined = waiting), waitLive, waitStats }
export function useLazyCard(key, url, parts, enabled) {
  const [el, setEl] = useState(null)
  const [onScreen, setOnScreen] = useState(false)
  const shown = useSyncExternalStore(onVisibility, pageShown, notOnServer)
  const [, redraw] = useState(0)
  const active = Boolean(enabled && parts.length && onScreen && shown)

  useEffect(() => {
    if (!el) return
    const io = new IntersectionObserver(([e]) => setOnScreen(e.isIntersecting))
    io.observe(el)
    return () => io.disconnect()
  }, [el])

  // when this stay on screen began; set while rendering, so the first render of a stay already hides old values
  const since = useRef(0)
  const was = useRef(false)
  if (active && !was.current) since.current = Date.now()
  was.current = active

  const partsKey = parts.join()
  useEffect(() => {
    if (!active) return
    const list = partsKey.split(',')
    let alive = true, timer = 0, cancel = null
    const plan = (ms) => {
      clearTimeout(timer)
      timer = setTimeout(tick, ms)
    }
    function tick() {
      const due = dueParts(memo.get(key), list, Date.now())
      if (!due.length) return plan(nextAsk(memo.get(key), list, Date.now()))
      cancel = line(async () => {
        if (!alive) return
        let answer = null, failed = false
        try {
          const r = await fetch(`${url}&parts=${due.join(',')}`, { cache: 'no-store' })
          if (r.ok) answer = await r.json()
          else failed = r.status >= 500 || r.status === 429 // a 4xx (not set up, signed out): nothing to show
        } catch {
          failed = true
        }
        if (failed) return alive && plan(RETRY_EVERY)
        memo.set(key, takeAnswer(memo.get(key), due, answer, Date.now()))
        if (!alive) return
        redraw((n) => n + 1)
        plan(nextAsk(memo.get(key), list, Date.now()))
      })
    }
    tick()
    return () => {
      alive = false
      clearTimeout(timer)
      cancel?.()
    }
  }, [active, key, url, partsKey])

  const now = Date.now()
  const entries = memo.get(key)
  const pick = (p) => (parts.includes(p) && showable(entries?.[p], now, active, since.current) ? entries[p].value : undefined)
  const live = pick('live'), stats = pick('stats')
  return {
    ref: setEl,
    live,
    stats,
    waitLive: Boolean(enabled && parts.includes('live') && live === undefined),
    waitStats: Boolean(enabled && parts.includes('stats') && stats === undefined),
  }
}
