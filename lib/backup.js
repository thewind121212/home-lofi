// The Backup block on the Server card: piloup (PILOUP_URL, e.g. http://piloup:8099, serving all hosts in one
// GET /api/v1/compat/summary call) or legacy backupd (BACKUP_URL + optional BACKUP_HOSTS JSON list [{"name","url"}]).
// Server-only. Empty for all = no block.
// - The summary changes once a night, so it is kept TTL for every tab (they all poll /api/private every 5 s); a failure
//   is remembered too, and TIMEOUT caps the wait, so a stopped service never slows /api/private down.
// - Only known fields, as numbers / short strings, reach the browser (cleanBackup): counts of warnings / errors, never
//   their text (it names containers and paths; Discord gets those).

const TIMEOUT = 2000
const TTL = 30_000
const FAIL_TTL = 30_000
export const HISTORY_MAX = 120 // points per target (one per night: four months)

const cleanUrl = (u) => (typeof u === 'string' ? u.trim().replace(/\/+$/, '') : '')
const isHttp = (u) => /^https?:\/\//i.test(u)
const piloupUrl = () => {
  const u = cleanUrl(process.env.PILOUP_URL)
  return isHttp(u) ? u : ''
}

export function parseBackupHosts(text) {
  try {
    const list = JSON.parse(text || '[]')
    if (!Array.isArray(list)) return []
    return list
      .map((x) => ({ name: typeof x?.name === 'string' ? x.name.trim().slice(0, 24) : '', url: cleanUrl(x?.url) }))
      .filter((x) => x.name && isHttp(x.url))
      .slice(0, 8)
  } catch {
    return []
  }
}

export function backupSources() {
  const out = []
  const primary = cleanUrl(process.env.BACKUP_URL)
  if (isHttp(primary)) out.push({ name: (process.env.SERVER_NAME || 'Server').trim() || 'Server', url: primary })
  for (const h of parseBackupHosts(process.env.BACKUP_HOSTS)) out.push(h)
  return out
}

export const backupOn = () => Boolean(piloupUrl()) || backupSources().length > 0
const fetcher = () => globalThis.__homeBackupFetch ?? fetch
const mem = () => (globalThis.__homeBackup ??= { at: 0, value: null, loading: null })
export const resetBackup = () => void (globalThis.__homeBackup = undefined)

const STATUS = ['ok', 'warning', 'failed', 'running', 'never']
const STATES = ['ok', 'failed', 'offline', 'never']
const IDS = ['ssd', 'r2', 'gdrive']
const R2_FREE_MAX = 1e10 // 10 GB Cloudflare R2 free tier (used when a host reports repo size without max)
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

// backupd's /api/v1/summary -> what the page gets.
// Supports both Lenovo's version: 1 multi-target schema and Razer's flat R2-only schema (optional histRuns from /api/v1/history).
export function cleanBackup(d, histRuns = null) {
  if (!d || typeof d !== 'object') return { reachable: false }
  if (d.version === 1) {
    const l = d.last_run && typeof d.last_run === 'object' ? d.last_run : null
    return {
      reachable: true,
      status: STATUS.includes(d.status) ? d.status : 'never',
      next: ms(d.next_run),
      last: l && ms(l.time) ? { at: ms(l.time), ok: l.ok === true, secs: num(l.seconds), warnings: count(l.warnings), errors: count(l.errors) } : null,
      targets: (Array.isArray(d.targets) ? d.targets : []).map(cleanTarget).filter(Boolean).slice(0, IDS.length),
    }
  }
  if ('version' in d || typeof d.host !== 'string' || !('repo_raw_bytes' in d || 'last_run' in d)) return { reachable: false }
  const l = d.last_run && typeof d.last_run === 'object' ? d.last_run : null
  const lastAt = l ? ms(l.started_at ?? l.finished_at) : null
  const lastStatus = typeof l?.status === 'string' ? l.status : null
  const status = d.running === true ? 'running' : STATUS.includes(lastStatus) ? lastStatus : lastAt ? 'ok' : 'never'
  const rawRuns = Array.isArray(histRuns) ? histRuns : l ? [l] : []
  const history = rawRuns
    .filter((r) => r && r.dry_run !== true)
    .map((r) => [ms(r.started_at ?? r.finished_at), num(r.repo_raw_bytes), num(r.data_added)])
    .filter(([at, sz]) => at != null && sz != null)
    .sort((a, b) => a[0] - b[0])
    .slice(-HISTORY_MAX)
  const used = num(d.repo_raw_bytes ?? l?.repo_raw_bytes)
  const r2State = status === 'failed' ? 'failed' : used != null || lastAt != null ? 'ok' : 'never'
  return {
    reachable: true,
    status,
    next: ms(d.next_run_at),
    last: lastAt
      ? {
          at: lastAt,
          ok: lastStatus !== 'failed',
          secs: num(l.duration_seconds),
          warnings: count(l.warnings),
          errors: count(l.errors) || (lastStatus === 'failed' ? 1 : 0),
        }
      : null,
    targets: [
      {
        id: 'r2',
        state: r2State,
        used,
        max: R2_FREE_MAX,
        free: used != null ? Math.max(0, R2_FREE_MAX - used) : null,
        account: null,
        snapshots: num(d.snapshot_count ?? l?.snapshot_count) ?? 0,
        lastAt,
        added: num(l?.data_added),
        scanned: num(l?.total_bytes_processed),
        history,
      },
    ],
  }
}

// piloup's /api/v1/compat/summary -> multi-host backup payload (only known safe fields reach the browser).
export function cleanPiloup(d, serverName = '') {
  if (!d || typeof d !== 'object' || d.version !== 1 || !Array.isArray(d.hosts)) return { reachable: false }
  const localLabel = (serverName || '').trim().slice(0, 24)
  const hosts = d.hosts
    .slice(0, 8)
    .map((h) => {
      if (!h || typeof h !== 'object') return null
      const slug = typeof h.slug === 'string' ? h.slug.trim().slice(0, 24) : ''
      const rawName = typeof h.name === 'string' ? h.name.trim().slice(0, 24) : ''
      const isLocal = h.mode === 'local' || slug === 'home'
      const name = (isLocal && localLabel) || slug || rawName || 'Server'
      if (h.online === false) return { name, reachable: false }
      return { name, ...cleanBackup({ ...h, version: 1 }) }
    })
    .filter(Boolean)
  if (!hosts.length) return { reachable: false }
  if (hosts.length === 1) return hosts[0]
  return { reachable: hosts.some((h) => h.reachable), hosts }
}

async function fetchPiloup(url, serverName) {
  try {
    const r = await fetcher()(`${url}/api/v1/compat/summary?days=120`, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(TIMEOUT) })
    if (!r.ok) return { reachable: false }
    return cleanPiloup(await r.json(), serverName)
  } catch {
    return { reachable: false }
  }
}

async function fetchOne(url) {
  try {
    const r = await fetcher()(`${url}/api/v1/summary?days=120`, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(TIMEOUT) })
    if (!r.ok) return { reachable: false }
    const j = await r.json()
    let hist = null
    if (j && typeof j === 'object' && !('version' in j) && typeof j.host === 'string') {
      try {
        const hr = await fetcher()(`${url}/api/v1/history`, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(TIMEOUT) })
        if (hr.ok) {
          const hj = await hr.json()
          if (Array.isArray(hj?.runs)) hist = hj.runs
          else if (Array.isArray(hj)) hist = hj
        }
      } catch {}
    }
    return cleanBackup(j, hist)
  } catch {
    return { reachable: false }
  }
}

export async function backupStatus() {
  const piloup = piloupUrl()
  const sources = piloup ? [] : backupSources()
  if (!piloup && !sources.length) return null
  const m = mem()
  if (m.value && Date.now() - m.at < (m.value.reachable ? TTL : FAIL_TTL)) return m.value
  m.loading ??= (async () => {
    let value
    if (piloup) {
      value = await fetchPiloup(piloup, process.env.SERVER_NAME || '')
    } else if (sources.length === 1 && isHttp(cleanUrl(process.env.BACKUP_URL)) && !parseBackupHosts(process.env.BACKUP_HOSTS).length) {
      value = await fetchOne(sources[0].url)
    } else {
      const results = await Promise.all(sources.map((s) => fetchOne(s.url)))
      const hosts = results.map((res, i) => ({ name: sources[i].name, ...res }))
      value = { reachable: hosts.some((h) => h.reachable), hosts }
    }
    Object.assign(m, { at: Date.now(), value, loading: null })
    return value
  })()
  return m.loading
}
