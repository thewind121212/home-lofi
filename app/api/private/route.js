import { gateOk } from '../../../lib/gate'
import { hostStats, agentStats } from '../../../lib/host'
import { internalServices } from '../../../lib/internal'
import { pcStatus } from '../../../lib/pc'
import { backupStatus } from '../../../lib/backup'

const HEADERS = { 'cache-control': 'no-store, private' }

// The private panel's poll (every 5 s per visible page): only what is cheap to read here. The services come as a list
// (name, link, group, widget id); each card asks /api/private/card for its own up/down and stat chips, and only while
// it is on screen, so this poll never wakes the internal services.
export async function GET(request) {
  if (!gateOk(request.headers.get('x-home-gate'))) return Response.json({ error: 'not found' }, { status: 404, headers: HEADERS })
  const [stats, services, hosts, pc, backup] = await Promise.all([hostStats(), internalServices(), agentStats(), pcStatus(), backupStatus()])
  return Response.json({ user: request.headers.get('remote-user') || null, name: process.env.SERVER_NAME || 'Server', stats, hosts, pc, backup, services }, { headers: HEADERS })
}
