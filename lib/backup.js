// The Backup block on the Server card: backupd, the home server's nightly backup (a Go container next to this one,
// ~/Projects/backup on the host), answers GET /api/v1/summary: status, last / next run, and per target (the backup SSD,
// Cloudflare R2) the repository size now, its max (disk size / R2 free tier), and the size after every run (the chart).
// Server-only. BACKUP_URL = backupd on the shared docker network (http://backupd:8098); empty = no block.
// - The summary changes once a night, so it is kept TTL for every tab (they all poll /api/private every 5 s); a failure
//   is remembered too, and TIMEOUT caps the wait, so a stopped backupd never slows /api/private down.
// - Only known fields, as numbers / short strings, reach the browser (cleanBackup): counts of warnings / errors, never
//   their text (it names containers and paths; Discord gets those).

const TIMEOUT = 2000
const TTL = 30_000
const FAIL_TTL = 30_000
export const HISTORY_MAX = 120 // points per target (one per night: four months)

const base = () => (process.env.BACKUP_URL ?? '').trim().replace(/\/+$/, '')
export const backupOn = () => /^https?:\/\//i.test(base())
const fetcher = () => globalThis.__homeBackupFetch ?? fetch
const mem = () => (globalThis.__homeBackup ??= { at: 0, value: null, loading: null })
export const resetBackup = () => void (globalThis.__homeBackup = undefined)

const STATUS = ['ok', 'warning', 'failed', 'running', 'never']
const STATES = ['ok', 'failed', 'offline', 'never']
const IDS = ['ssd', 'r2']
// bytes / counts: a finite number >= 0 (backupd says -1 for unknown -> null)
const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 1e16 ? v : null)
const count = (v) => (Array.isArray(v) ? v.length : num(v) ?? 0)
// an RFC 3339 time -> ms, or null (Go's zero time "0001-01-01..." too)
const ms = (v) => {
  const t = typeof v === 'string' ? Date.parse(v) : NaN
  return Number.isFinite(t) && t > 0 ? t : null
}

function cleanTarget(t) {
  if (!t || typeof t !== 'object' || !IDS.includes(t.id)) return null
  const history = (Array.isArray(t.history) ? t.history : [])
    .map((p) => [ms(p?.t), num(p?.size), num(p?.added)])
    .filter(([at, size]) => at != null && size != null)
    .slice(-HISTORY_MAX)
  return {
    id: t.id,
    state: STATES.includes(t.state) ? t.state : 'never',
    used: num(t.used),
    max: num(t.max),
    free: num(t.free),
    account: t.id === 'r2' ? num(t.account_used) : null, // every bucket of the account (the free tier is per account)
    snapshots: num(t.snapshots) ?? 0,
    lastAt: ms(t.last_time),
    added: num(t.last_added),
    scanned: num(t.scanned),
    history,
  }
}

// backupd's /api/v1/summary -> what the page gets
export function cleanBackup(d) {
  if (!d || typeof d !== 'object' || d.version !== 1) return { reachable: false }
  const l = d.last_run && typeof d.last_run === 'object' ? d.last_run : null
  return {
    reachable: true,
    status: STATUS.includes(d.status) ? d.status : 'never',
    next: ms(d.next_run),
    last: l && ms(l.time) ? { at: ms(l.time), ok: l.ok === true, secs: num(l.seconds), warnings: count(l.warnings), errors: count(l.errors) } : null,
    targets: (Array.isArray(d.targets) ? d.targets : []).map(cleanTarget).filter(Boolean).slice(0, IDS.length),
  }
}

export async function backupStatus() {
  if (!backupOn()) return null
  const m = mem()
  if (m.value && Date.now() - m.at < (m.value.reachable ? TTL : FAIL_TTL)) return m.value
  m.loading ??= (async () => {
    let value
    try {
      const r = await fetcher()(`${base()}/api/v1/summary?days=120`, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(TIMEOUT) })
      value = r.ok ? cleanBackup(await r.json()) : { reachable: false }
    } catch {
      value = { reachable: false }
    }
    Object.assign(m, { at: Date.now(), value, loading: null })
    return value
  })()
  return m.loading
}
