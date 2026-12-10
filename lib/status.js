import { tavarianFetch, tavarianUrl } from './tavarian.js'
import { shared, upstream } from './upstream-line.js'

// Up/down + response time for a URL, cached per URL for 60 s (so visitors/polls can't hammer the targets).
// 10 s budget: the route from home to OVH (Tavarian) sometimes loses packets and a check takes 8-10 s while the site is up.
// ok(json) judges JSON health endpoints; without it any HTTP status < maxStatus (after redirects) counts as up.
const TTL = 60_000
const cache = new Map() // url -> { at, value, pending }

async function probe(url, ok, maxStatus) {
  const t = Date.now()
  try {
    const get = url.startsWith(tavarianUrl()) ? tavarianFetch : fetch // Tavarian's check takes the same route as its calls
    const r = await get(url, { cache: 'no-store', signal: AbortSignal.timeout(10_000) })
    const up = ok ? r.ok && ok(await r.json()) : r.status < maxStatus
    if (!ok) drop(r) // only the status counts: let the connection go back to the pool instead of keeping the page
    return { up, ms: Date.now() - t }
  } catch {
    return { up: false, ms: null } // timeout, DNS, expired TLS cert...
  }
}

function drop(r) {
  try {
    r.body?.cancel().catch(() => {})
  } catch {}
}

// A card's up/down, asked fresh (no cache: the page asks only for cards on screen, at its own pace). Asks for the same
// URL that arrive together share one probe; probes wait in the upstream line with the widgets (a few at once).
const sharedProbe = shared()
export const probeNow = (url, maxStatus = 400) => sharedProbe(url, () => upstream(() => probe(url, null, maxStatus)))

export function check(url, ok = null, maxStatus = 400) {
  const c = cache.get(url)
  if (c?.value && Date.now() - c.at < TTL) return c.value
  if (c?.pending) return c.pending
  const pending = probe(url, ok, maxStatus).then((value) => {
    cache.set(url, { at: Date.now(), value })
    return value
  })
  cache.set(url, { ...c, pending })
  return pending
}
