// The Backup block's numbers and chart (app/backup.js): sizes, the change since the night before, the used / max bar
// (R2: this backup plus the account's other buckets, since the free tier is per account) and the size-history line.
// Pure: no React, `now` comes in, so node:test checks all of it. Sizes are decimal (GB = 10^9), like the disk's label
// and R2's "10 GB free".

const KB = 1e3, MB = 1e6, GB = 1e9, TB = 1e12

// 1.06 GB · 10 GB · 477 GB · 46 MB · 8.4 MB · -- (no trailing zeros: "1.06 / 10 GB")
export function size(n) {
  if (n == null || !Number.isFinite(n)) return '--'
  const fix = (v, unit) => `${parseFloat(v < 10 ? v.toFixed(2) : v < 100 ? v.toFixed(1) : String(Math.round(v)))} ${unit}`
  if (n >= TB) return fix(n / TB, 'TB')
  if (n >= GB) return fix(n / GB, 'GB')
  if (n >= MB) return `${n < 10 * MB ? (n / MB).toFixed(1) : Math.round(n / MB)} MB`
  if (n >= KB) return `${Math.round(n / KB)} KB`
  return `${Math.round(n)} B`
}

// a change in size: +46 MB · −1.2 GB · ±0
export function delta(n) {
  if (n == null || !Number.isFinite(n)) return '--'
  if (Math.abs(n) < KB) return '±0'
  return `${n > 0 ? '+' : '−'}${size(Math.abs(n))}`
}

// the bar: what this backup takes of the max, and (R2) what the account's other buckets take, in % (0-100, rounded to
// 0.1 so a small slice still shows). full: the whole bar's fill, for the colour (> 85% is red).
export function fill(t) {
  if (!t?.max || t.used == null) return null
  const pct = (v) => Math.min(100, Math.max(0, Math.round((v / t.max) * 1000) / 10))
  const mine = pct(t.used)
  const other = t.account != null && t.account > t.used ? Math.min(100 - mine, pct(t.account - t.used)) : 0
  return { mine, other, full: Math.round(mine + other) }
}

// the change over the chart: last size minus the night before's, and minus the first point's
export function changes(history) {
  const h = history ?? []
  if (h.length === 0) return { night: null, span: null, days: 0 }
  const last = h[h.length - 1]
  return {
    night: h.length > 1 ? last[1] - h[h.length - 2][1] : null,
    span: h.length > 1 ? last[1] - h[0][1] : null,
    days: Math.max(0, Math.round((last[0] - h[0][0]) / 86_400_000)),
  }
}

// the size-history line in a W x H box (an SVG viewBox): "x,y x,y ..." for the line and the same closed down to the
// bottom for the soft fill under it. The y scale is the series' own min..max (the change is what matters; the bar
// already shows the size against the max), padded so a flat line sits in the middle, not on an edge. One point: a dot.
export function spark(history, w = 100, h = 24, pad = 2) {
  const pts = (history ?? []).filter((p) => p[1] != null)
  if (pts.length === 0) return null
  const t0 = pts[0][0], t1 = pts[pts.length - 1][0]
  let lo = Math.min(...pts.map((p) => p[1])), hi = Math.max(...pts.map((p) => p[1]))
  if (hi - lo < hi * 0.002) {
    // flat (or nearly): centre it
    lo -= Math.max(1, hi * 0.01)
    hi += Math.max(1, hi * 0.01)
  }
  const x = (t) => (t1 === t0 ? w - pad : pad + ((t - t0) / (t1 - t0)) * (w - 2 * pad))
  const y = (v) => h - pad - ((v - lo) / (hi - lo)) * (h - 2 * pad)
  const xy = pts.map(([t, v]) => [Math.round(x(t) * 10) / 10, Math.round(y(v) * 10) / 10])
  const line = xy.map((p) => p.join(',')).join(' ')
  const area = `${xy[0][0]},${h} ${line} ${xy[xy.length - 1][0]},${h}`
  return { line, area, dot: xy[xy.length - 1], single: pts.length === 1 }
}

// "14:24" today, "yesterday 03:00", "3 Dec 03:00"
export function when(at, now) {
  if (at == null) return '--'
  const d = new Date(at), n = new Date(now)
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.round((day(n) - day(d)) / 86_400_000)
  if (diff === 0) return hm
  if (diff === 1) return `yesterday ${hm}`
  if (diff === -1) return `tomorrow ${hm}`
  return `${d.getDate()} ${d.toLocaleString('en', { month: 'short' })} ${hm}`
}

// how long a run took: 26 s · 3 min · 1 h 05
export function took(secs) {
  if (secs == null) return '--'
  if (secs < 90) return `${Math.round(secs)} s`
  if (secs < 3600) return `${Math.round(secs / 60)} min`
  return `${Math.floor(secs / 3600)} h ${String(Math.round((secs % 3600) / 60)).padStart(2, '0')}`
}

// the last run went wrong long enough ago that the next one should have happened: a stale backup is a failed backup
export const STALE_MS = 36 * 3_600_000
export const stale = (b, now) => Boolean(b?.last?.at && now - b.last.at > STALE_MS && b.status !== 'running')

// the targets worth a row: all but an SSD that was never plugged in (not mounted, and no snapshot ever). One that made
// snapshots and is gone now stays ("not mounted": that is news).
export const shownTargets = (targets) =>
  (targets ?? []).filter((t) => !(t.id === 'ssd' && t.state === 'offline' && t.used == null && !t.history?.length))

export const LABEL = { ssd: 'SSD', r2: 'R2', gdrive: 'Drive' }
export const NAME = { ssd: 'Backup SSD', r2: 'Cloudflare R2', gdrive: 'Google Drive' }

// normalize single-host or multi-host payload into a list of host backup summaries
export const hostsOf = (b) => (!b ? [] : Array.isArray(b.hosts) ? b.hosts : [b])

// shared Cloudflare R2 free-tier summary across multiple hosts (same bucket / account).
// Returns null if no reachable host reports an R2 target with a max size.
export function sharedR2(hosts) {
  const list = hosts ?? []
  let max = null, mine = 0, maxAccount = 0
  const rawParts = []
  for (const h of list) {
    if (!h?.reachable) continue
    const r2 = (h.targets ?? []).find((t) => t.id === 'r2')
    if (!r2) continue
    if (max == null && r2.max) max = r2.max
    if (r2.used != null) {
      mine += r2.used
      rawParts.push({ name: h.name || 'Server', used: r2.used })
    }
    if (r2.account != null && r2.account > maxAccount) maxAccount = r2.account
  }
  if (!max || !rawParts.length) return null
  const pct = (v) => Math.min(100, Math.max(0, Math.round((v / max) * 1000) / 10))
  const parts = rawParts.map((p) => ({ ...p, pct: pct(p.used) }))
  const account = Math.max(mine, maxAccount)
  const other = Math.max(0, account - mine)
  const sumPct = parts.reduce((a, p) => a + p.pct, 0)
  const otherPct = other > 0 ? Math.min(Math.max(0, 100 - sumPct), pct(other)) : 0
  return {
    parts,
    max,
    mine,
    account,
    other,
    otherPct,
    free: Math.max(0, max - account),
    full: Math.min(100, Math.round((account / max) * 100)),
  }
}

// single-line summary across multiple hosts for the Server card header
export function combinedRun(hosts, now) {
  const list = hosts ?? []
  if (!list.length) return { kind: 'never', count: 0 }
  const running = list.find((h) => h.reachable && h.status === 'running')
  if (running) return { kind: 'running', host: running.name, count: list.length }
  const offline = list.filter((h) => !h.reachable)
  if (offline.length === list.length) return { kind: 'all-offline', count: list.length }
  if (offline.length) return { kind: 'offline', host: offline[0].name, count: list.length }
  const failed = list.find((h) => h.status === 'failed')
  if (failed) return { kind: 'failed', host: failed.name, lastAt: failed.last?.at ?? null, count: list.length }
  const late = list.find((h) => stale(h, now))
  if (late) return { kind: 'late', host: late.name, lastAt: late.last?.at ?? null, count: list.length }
  const ran = list.filter((h) => h.last?.at)
  if (!ran.length) return { kind: 'never', count: list.length }
  const lastAt = Math.max(...ran.map((h) => h.last.at))
  const warnings = list.reduce((a, h) => a + (h.last?.warnings ?? 0), 0)
  const errors = list.reduce((a, h) => a + (h.last?.errors ?? 0), 0)
  return { kind: errors ? 'failed' : warnings ? 'warning' : 'ok', lastAt, warnings, errors, count: list.length }
}
