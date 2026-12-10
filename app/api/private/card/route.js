import { gateOk } from '../../../../lib/gate.js'
import { internalServices } from '../../../../lib/internal.js'
import { probeNow } from '../../../../lib/status.js'
import { freshStats, widgetOn } from '../../../../lib/widgets.js'
import { LIVE_DOT_EVERY } from '../../../../lib/cards.js'

const HEADERS = { 'cache-control': 'no-store, private' }
const nope = (status) => Response.json({ error: 'not found' }, { status, headers: HEADERS })

// One card's data, asked fresh from the service (nothing cached: the page asks only for cards on screen, at the pace
// in `every`). Behind the same gate as /api/private.
//   ?name=<internal service>  -> its up/down (a probe of its own link) and its widget's chips
//   ?widget=<id>              -> a public card's chips (Nextcloud, n8n: their up/down comes from /api/status)
//   &parts=live,stats         -> which of the two (both when left out)
// -> { live?: { up, ms }, stats?: [[label, value], ...] | null, every: { live?: ms, stats?: ms } }
// Only services from private-services.json and known widgets: never a URL from the request.
export async function GET(request) {
  if (!gateOk(request.headers.get('x-home-gate'))) return nope(404)
  const q = new URL(request.url).searchParams
  const parts = new Set((q.get('parts') || 'live,stats').split(','))
  let href = null, widget = null
  if (q.has('name')) {
    const s = (await internalServices()).find((x) => x.name === q.get('name'))
    if (!s) return nope(404)
    href = s.href
    widget = typeof s.widget === 'string' && widgetOn(s.widget) ? s.widget : null
  } else if (q.has('widget')) {
    if (!widgetOn(q.get('widget'))) return nope(404)
    widget = q.get('widget')
  } else return nope(400)

  const wantLive = parts.has('live') && href, wantStats = parts.has('stats') && widget
  const [live, st] = await Promise.all([wantLive ? probeNow(href, 500) : null, wantStats ? freshStats(widget) : null])
  const out = { every: {} }
  if (wantLive) (out.live = live), (out.every.live = LIVE_DOT_EVERY)
  if (wantStats) (out.stats = st.stats), (out.every.stats = st.every)
  return Response.json(out, { headers: HEADERS })
}
