import { ownerOf, sameOriginJson } from '../../../../../lib/gate.js'
import { fanStatus, fansOn, okSpeed, setFan } from '../../../../../lib/fans.js'

// The Router fan (lib/fans.js: fan-control on the Razer). Owner-only, reading included: the proxy's
// /api/private/settings location always asks for the Authelia login, even on the LAN, and guests never learn the fan
// exists.
//   GET              -> { reachable, ok, speed }
//   POST { speed }   -> { ok: true, reachable, speed } (speed: a whole number 0-100)
// 404 = not set up (no FAN_URL) / not through that location, 403 = someone else, 400 = a bad body, 502 = the fan
// service unreachable or the Arduino not answering.
const HEADERS = { 'cache-control': 'no-store, private' }
const json = (body, status = 200) => Response.json(body, { status, headers: HEADERS })
const MAX_BODY = 256

export async function GET(request) {
  const who = ownerOf(request)
  if (typeof who === 'number') return json({ error: 'no fans' }, who)
  if (!fansOn()) return json({ error: 'no fans' }, 404)
  return json(await fanStatus())
}

export async function POST(request) {
  const who = ownerOf(request)
  if (typeof who === 'number') return json({ error: 'no fans' }, who)
  if (!fansOn()) return json({ error: 'no fans' }, 404)
  if (!sameOriginJson(request)) return json({ error: 'forbidden' }, 403)
  const text = await request.text()
  if (text.length > MAX_BODY) return json({ error: 'too large' }, 413)
  let body
  try {
    body = JSON.parse(text)
  } catch {
    return json({ error: 'not JSON' }, 400)
  }
  if (!okSpeed(body?.speed)) return json({ error: 'speed: a whole number from 0 to 100', field: 'speed' }, 400)
  try {
    return json({ ok: true, ...(await setFan(body.speed)) })
  } catch {
    return json({ error: 'fan service unreachable' }, 502)
  }
}
