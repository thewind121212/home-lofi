// Live stats for internal services (same numbers the old Homepage widgets showed). Server-only: import it
// only from app/api/private/card/route.js. URLs + credentials come from env (.env on the server), never the bundle.
// A widget is enabled when its *_URL env is set; any failure -> null for that widget, never throws.
import { shared, upstream } from './upstream-line.js'

const env = process.env
const TIMEOUT = 5000
// how often a card on screen asks again (the page keeps the pace; nothing is cached here): live numbers every 30 s,
// counts that barely move (`slow: true`: containers, workflows, proxy hosts, daily scans...) every 15 min, and a
// failed ask after 30 s
export const LIVE_EVERY = 30_000
export const SLOW_EVERY = 15 * 60_000
const baseOf = (key) => String(env[key] ?? '').trim().replace(/\/+$/, '')

async function get(url, headers = {}) {
  const r = await fetch(url, { headers, cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT) })
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return r.json()
}
async function ok(url, headers = {}) {
  const r = await fetch(url, { headers, cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT) })
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return r
}
const basic = (u, p) => ({ authorization: 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64') })
const n = (v) => Number(v ?? 0).toLocaleString('en-US')
const gb = (bytes) => `${(bytes / 2 ** 30).toFixed(0)} GB`
// bytes -> "512 KB" / "3.4 MB" / "12 GB"
export function size(bytes) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let v = Number(bytes) || 0, i = 0
  while (v >= 1024 && i < units.length - 1) (v /= 1024), i++
  return `${v < 10 && i ? v.toFixed(1) : Math.round(v)} ${units[i]}`
}
// ms -> "18m" / "6h" / "1d 23h" / "14d" (always compact so chips never overflow)
export function uptime(ms) {
  const mins = Math.max(0, Math.floor((Number(ms) || 0) / 60_000))
  if (mins < 60) return `${mins}m`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h`
  const days = Math.floor(hrs / 24)
  const remH = hrs % 24
  return days < 10 && remH ? `${days}d ${remH}h` : `${days}d`
}

// NPM hands out a bearer token valid ~1 day; reuse it for an hour
let npmToken = null
async function npmAuth() {
  if (npmToken && Date.now() < npmToken.until) return npmToken.value
  const r = await fetch(`${env.NPM_URL}/api/tokens`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ identity: env.NPM_USER, secret: env.NPM_PASS }),
    signal: AbortSignal.timeout(TIMEOUT),
  })
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  npmToken = { value: (await r.json()).token, until: Date.now() + 3600_000 }
  return npmToken.value
}

async function post(url, body, headers = {}) {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    cache: 'no-store',
    signal: AbortSignal.timeout(TIMEOUT),
  })
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return r
}
// bytes/s -> "1.2 MB/s"
export function rate(bps) {
  const units = ['B/s', 'KB/s', 'MB/s', 'GB/s']
  let v = Number(bps) || 0, i = 0
  while (v >= 1000 && i < units.length - 1) (v /= 1024), i++
  return `${v < 10 && i ? v.toFixed(1) : Math.round(v)} ${units[i]}`
}

// Redis INFO over a raw socket (no client library): "redis://[:password@]host:port"
async function redisInfo(url) {
  const { connect } = await import('node:net')
  const u = new URL(url)
  return new Promise((resolve, reject) => {
    const s = connect({ host: u.hostname, port: Number(u.port || 6379) })
    s.setTimeout(TIMEOUT, () => s.destroy(new Error('timeout')))
    let buf = ''
    s.on('connect', () => {
      if (u.password) s.write(`AUTH ${decodeURIComponent(u.password)}\r\n`)
      s.write('INFO\r\n')
    })
    s.on('data', (d) => {
      buf += d
      if (buf.startsWith('-')) return s.destroy(new Error(buf.split('\r\n')[0]))
      // reply = ["+OK\r\n"] "$<len>\r\n<body>\r\n"; done once the bulk string is complete
      const m = /\$(\d+)\r\n/.exec(buf)
      if (m && Buffer.byteLength(buf.slice(m.index + m[0].length)) >= Number(m[1])) {
        s.end()
        resolve(parseInfo(buf.slice(m.index + m[0].length)))
      }
    })
    s.on('error', reject)
  })
}
export function parseInfo(text) {
  const info = {}
  for (const line of text.split('\r\n')) {
    const i = line.indexOf(':')
    if (i > 0 && !line.startsWith('#')) info[line.slice(0, i)] = line.slice(i + 1)
  }
  info.keys = Object.keys(info).filter((k) => /^db\d+$/.test(k)).reduce((sum, k) => sum + Number(/keys=(\d+)/.exec(info[k])?.[1] ?? 0), 0)
  return info
}

// Deluge Web: login once, reuse the session cookie until a call fails
let delugeCookie = null
async function deluge(method, params) {
  const call = (cookie) => post(`${env.DELUGE_URL}/json`, { method, params, id: 1 }, cookie ? { cookie } : {}).then((r) => r.json())
  if (!delugeCookie) {
    const r = await post(`${env.DELUGE_URL}/json`, { method: 'auth.login', params: [env.DELUGE_PASS], id: 1 })
    if (!(await r.json()).result) throw new Error('deluge login')
    delugeCookie = (r.headers.get('set-cookie') ?? '').split(';')[0]
  }
  const res = await call(delugeCookie)
  if (res.error) {
    delugeCookie = null
    throw new Error(res.error.message)
  }
  return res.result
}

// Beszel (PocketBase): a user token, valid days; reuse it for an hour
let beszelToken = null
async function beszelAuth() {
  if (beszelToken && Date.now() < beszelToken.until) return beszelToken.value
  const r = await post(`${baseOf('BESZEL_URL')}/api/collections/users/auth-with-password`, { identity: env.BESZEL_USER, password: env.BESZEL_PASS })
  beszelToken = { value: (await r.json()).token, until: Date.now() + 3600_000 }
  return beszelToken.value
}

// qBittorrent WebUI API v2: login once, reuse SID cookie until a call returns 403
let qbtSession = { url: '', cookie: '' }
async function qbtLogin(base) {
  const body = new URLSearchParams({ username: env.QBT_USER ?? '', password: env.QBT_PASS ?? '' })
  const r = await fetch(`${base}/api/v2/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
    cache: 'no-store',
    signal: AbortSignal.timeout(TIMEOUT),
  })
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  const text = (await r.text()).trim()
  if (text !== 'Ok.') throw new Error('qbt login')
  const cookie = (r.headers.get('set-cookie') ?? '').split(';')[0]
  qbtSession = { url: base, cookie }
  return cookie
}
async function qbtGet(base, path) {
  const hasCreds = Boolean(env.QBT_USER || env.QBT_PASS)
  let cookie = qbtSession.url === base ? qbtSession.cookie : ''
  if (hasCreds && !cookie) cookie = await qbtLogin(base)
  let r = await fetch(`${base}${path}`, { headers: cookie ? { cookie } : {}, cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT) })
  if (r.status === 403 && hasCreds) {
    cookie = await qbtLogin(base)
    r = await fetch(`${base}${path}`, { headers: cookie ? { cookie } : {}, cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT) })
  }
  if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { status: r.status })
  return r.json()
}

// IMAP INBOX counts over raw TCP/TLS (no client library): "imaps://user:pass@host[:port]" or "imap://..."
async function imapInbox(url) {
  const u = new URL(url)
  const useTls = u.protocol === 'imaps:'
  const mod = await import(useTls ? 'node:tls' : 'node:net')
  const host = u.hostname
  const port = Number(u.port || (useTls ? 993 : 143))
  const user = decodeURIComponent(u.username)
  const pass = decodeURIComponent(u.password)
  const q = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
  return new Promise((resolve, reject) => {
    const opts = useTls ? { host, port, rejectUnauthorized: u.searchParams.get('tls') !== 'insecure' } : { host, port }
    const s = mod.connect(opts)
    s.setTimeout(TIMEOUT, () => s.destroy(new Error('timeout')))
    let buf = '', step = 0, inbox = null
    const fail = (err) => { s.destroy(); reject(err) }
    s.on('data', (chunk) => {
      buf += chunk.toString('utf8')
      let nl
      while ((nl = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, nl)
        buf = buf.slice(nl + 2)
        if (step === 0) {
          if (line.startsWith('* OK') || line.startsWith('* PREAUTH')) {
            step = 1
            s.write(`A1 LOGIN ${q(user)} ${q(pass)}\r\n`)
          } else if (line.startsWith('* BYE')) return fail(new Error(line))
        } else if (step === 1) {
          if (line.startsWith('A1 OK')) {
            step = 2
            s.write('A2 STATUS INBOX (MESSAGES UNSEEN)\r\n')
          } else if (/^A1 (NO|BAD)/.test(line)) return fail(new Error(line))
        } else if (step === 2) {
          if (line.startsWith('* STATUS')) {
            const m = /MESSAGES\s+(\d+)/i.exec(line)
            const un = /UNSEEN\s+(\d+)/i.exec(line)
            if (m || un) inbox = { messages: Number(m?.[1] ?? 0), unseen: Number(un?.[1] ?? 0) }
          } else if (line.startsWith('A2 OK')) {
            step = 3
            s.write('A3 LOGOUT\r\n')
            s.end()
            return resolve(inbox)
          } else if (/^A2 (NO|BAD)/.test(line)) return fail(new Error(line))
        }
      }
    })
    s.on('error', reject)
    s.on('close', () => { if (step < 3) reject(new Error('imap closed')) })
  })
}

// cvewatch's last download: its Last-Modified and the chips it gave (for If-Modified-Since)
let cveSeen = { url: '', modified: '', value: null }

// each returns [[label, value], ...]
export const WIDGETS = {
  adguard: {
    url: 'ADGUARD_URL',
    slow: true,
    async stats() {
      const s = await get(`${env.ADGUARD_URL}/control/stats`, basic(env.ADGUARD_USER, env.ADGUARD_PASS))
      const filtered = (s.num_replaced_safebrowsing ?? 0) + (s.num_replaced_safesearch ?? 0) + (s.num_replaced_parental ?? 0)
      return [
        ['Queries', n(s.num_dns_queries)],
        ['Blocked', n(s.num_blocked_filtering)],
        ['Filtered', n(filtered)],
        ['Latency', `${((s.avg_processing_time ?? 0) * 1000).toFixed(1)} ms`],
      ]
    },
  },
  npm: {
    url: 'NPM_URL',
    slow: true,
    async stats() {
      const hosts = await get(`${env.NPM_URL}/api/nginx/proxy-hosts`, { authorization: `Bearer ${await npmAuth()}` })
      const on = hosts.filter((h) => h.enabled).length
      return [['Enabled', n(on)], ['Disabled', n(hosts.length - on)], ['Total', n(hosts.length)]]
    },
  },
  portainer: {
    url: 'PORTAINER_URL',
    slow: true,
    async stats() {
      const list = await get(`${env.PORTAINER_URL}/api/endpoints/${env.PORTAINER_ENV}/docker/containers/json?all=1`, { 'x-api-key': env.PORTAINER_KEY })
      const running = list.filter((c) => c.State === 'running').length
      return [['Running', n(running)], ['Stopped', n(list.length - running)], ['Total', n(list.length)]]
    },
  },
  nextcloud: {
    url: 'NEXTCLOUD_URL',
    slow: true,
    async stats() {
      const d = (await get(`${env.NEXTCLOUD_URL}/ocs/v2.php/apps/serverinfo/api/v1/info?format=json`, { 'nc-token': env.NEXTCLOUD_TOKEN })).ocs.data
      const sys = d.nextcloud.system
      return [
        ['CPU', `${Number(sys.cpuload?.[0] ?? 0).toFixed(2)}`],
        ['Memory', sys.mem_total ? `${Math.round(100 - (sys.mem_free / sys.mem_total) * 100)}%` : '--'],
        ['Free', gb(sys.freespace ?? 0)],
        ['Users 24h', n(d.activeUsers?.last24hours)],
      ]
    },
  },
  whatsupdocker: {
    url: 'WUD_URL',
    slow: true,
    async stats() {
      const list = await get(`${env.WUD_URL}/api/containers`, basic(env.WUD_USER, env.WUD_PASS))
      return [['Monitored', n(list.length)], ['Updates', n(list.filter((c) => c.updateAvailable).length)]]
    },
  },
  n8n: {
    url: 'N8N_URL',
    slow: true,
    // needs an n8n API key (Settings -> n8n API). Only counts, no workflow names or data.
    async stats() {
      const h = { 'x-n8n-api-key': env.N8N_API_KEY }
      const workflows = []
      let cursor = ''
      do {
        const page = await get(`${env.N8N_URL}/api/v1/workflows?limit=250${cursor ? `&cursor=${cursor}` : ''}`, h)
        workflows.push(...page.data)
        cursor = page.nextCursor
      } while (cursor)
      // ponytail: last 250 executions, counted if they started in the last 24 h; page further if you run >250/day
      const runs = (await get(`${env.N8N_URL}/api/v1/executions?limit=250`, h)).data.filter((e) => Date.now() - Date.parse(e.startedAt) < 86_400_000)
      return [
        ['Active', `${workflows.filter((w) => w.active).length}/${workflows.length}`],
        ['Runs 24h', n(runs.length)],
        ['Failed 24h', n(runs.filter((e) => e.status === 'error' || e.status === 'crashed').length)],
      ]
    },
  },
  coolify: {
    url: 'COOLIFY_API_URL',
    slow: true,
    // needs an API token (Keys & Tokens -> API tokens) with the "read" permission only; "read:sensitive" isn't needed.
    // not COOLIFY_URL: Coolify injects that one into every container (the app's own URL), overriding ours
    // status is "running:healthy", "exited:unhealthy", ... -> counted as running when it starts with "running"
    async stats() {
      const h = { authorization: `Bearer ${env.COOLIFY_API_TOKEN}` }
      const lists = await Promise.all(['applications', 'services', 'databases'].map((r) => get(`${env.COOLIFY_API_URL}/api/v1/${r}`, h)))
      const [apps, services, dbs] = lists.map((l) => `${l.filter((x) => String(x.status).startsWith('running')).length}/${l.length}`)
      return [['Apps', apps], ['Services', services], ['Databases', dbs]]
    },
  },
  myspeed: {
    url: 'MYSPEED_URL',
    slow: true,
    async stats() {
      const [t] = await get(`${env.MYSPEED_URL}/api/speedtests?limit=1`, { password: env.MYSPEED_PASS })
      if (!t) return null
      return [['Ping', `${t.ping} ms`], ['Down', `${Number(t.download).toFixed(0)} Mb/s`], ['Up', `${Number(t.upload).toFixed(0)} Mb/s`]]
    },
  },
  cvewatch: {
    url: 'CVEWATCH_URL',
    slow: true,
    // no login (LAN only); the newest daily scan: containers per priority (1 patch now, 2 patch soon, 4 ok).
    // latest.json is the whole scan (~12 MB) and changes once a night: ask with If-Modified-Since, and a 304 (0 bytes)
    // keeps the chips from the last download, so the file is read about once a day
    async stats() {
      const url = `${baseOf('CVEWATCH_URL')}/latest.json`
      const known = cveSeen.url === url ? cveSeen : null
      const headers = known?.modified ? { 'if-modified-since': known.modified } : {}
      const r = await fetch(url, { headers, cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT) })
      if (r.status === 304 && known) return known.value
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      const d = await r.json()
      const value = [
        ['Patch now', n(d.summary?.p1)],
        ['Patch soon', n(d.summary?.p2)],
        ['OK', n(d.summary?.p4)],
        ['Scanned', String(d.generated_at ?? '--').slice(5, 16).replace('T', ' ')],
      ]
      cveSeen = { url, modified: r.headers.get('last-modified') ?? '', value }
      return value
    },
  },
  redis: {
    url: 'REDIS_URL',
    // REDIS_URL = redis://[:password@]host:port (INFO only)
    async stats() {
      const i = await redisInfo(env.REDIS_URL)
      return [['Keys', n(i.keys)], ['Memory', i.used_memory_human ?? '--'], ['Clients', n(i.connected_clients)], ['Ops/s', n(i.instantaneous_ops_per_sec)]]
    },
  },
  deluge: {
    url: 'DELUGE_URL',
    // DELUGE_PASS = the Web UI password
    async stats() {
      let r = await deluge('web.update_ui', [['state'], {}])
      if (r.connected === false) {
        // the Web UI isn't attached to a daemon (e.g. after a restart): attach it to the first one it knows
        const [host] = await deluge('web.get_hosts', [])
        if (!host) return null
        await deluge('web.connect', [host[0]])
        r = await deluge('web.update_ui', [['state'], {}])
      }
      const list = Object.values(r.torrents ?? {})
      return [
        ['Torrents', n(list.length)],
        ['Active', n(list.filter((t) => t.state === 'Downloading' || t.state === 'Seeding').length)],
        ['Down', rate(r.stats?.download_rate)],
        ['Up', rate(r.stats?.upload_rate)],
      ]
    },
  },
  wireguard: {
    url: 'WG_URL',
    // wg-easy /metrics/json: turn on "JSON metrics" in Admin > General and set its password = WG_METRICS_PASS
    async stats() {
      const m = await get(`${env.WG_URL}/metrics/json`, { authorization: `Bearer ${env.WG_METRICS_PASS}` })
      const traffic = (m.clients ?? []).reduce((sum, c) => sum + (c.transferRx ?? 0) + (c.transferTx ?? 0), 0)
      return [
        ['Online', n(m.wireguard_connected_peers)],
        ['Enabled', `${m.wireguard_enabled_peers ?? 0}/${m.wireguard_configured_peers ?? 0}`],
        ['Traffic', gb(traffic)],
      ]
    },
  },
  homeassistant: {
    url: 'HA_URL',
    // HA_TOKEN = a long-lived access token (Profile > Security), best from a non-admin user
    async stats() {
      const base = baseOf('HA_URL')
      if (!env.HA_TOKEN) {
        const m = await get(`${base}/manifest.json`)
        return m ? [['Status', 'Ready']] : null
      }
      const states = await get(`${base}/api/states`, { authorization: `Bearer ${env.HA_TOKEN}` })
      const on = (domain) => states.filter((s) => s.entity_id.startsWith(domain + '.') && s.state === 'on').length
      return [
        ['Entities', n(states.length)],
        ['Lights on', n(on('light'))],
        ['Switches on', n(on('switch'))],
        ['Unavailable', n(states.filter((s) => s.state === 'unavailable').length)],
      ]
    },
  },
  beszel: {
    url: 'BESZEL_URL',
    // BESZEL_USER / BESZEL_PASS = a Beszel user (a read-only one is enough)
    async stats() {
      const { items = [] } = await get(`${baseOf('BESZEL_URL')}/api/collections/systems/records?perPage=200&fields=status`, { authorization: await beszelAuth() })
      const up = items.filter((s) => s.status === 'up').length
      return [['Up', `${up}/${items.length}`], ['Down', n(items.filter((s) => s.status === 'down').length)], ['Paused', n(items.filter((s) => s.status === 'paused').length)]]
    },
  },
  memos: {
    url: 'MEMOS_URL',
    slow: true,
    // MEMOS_TOKEN = an access token (Settings > My account > Access tokens)
    async stats() {
      const base = baseOf('MEMOS_URL')
      if (!env.MEMOS_TOKEN) {
        const p = await get(`${base}/api/instance/profile`)
        return memosProfileStats(p)
      }
      const s = await get(`${base}/api/instance/stats`, { authorization: `Bearer ${env.MEMOS_TOKEN}` })
      return memoStats(s)
    },
  },
  zipline: {
    url: 'ZIPLINE_URL',
    slow: true,
    // ZIPLINE_TOKEN = the user's token (Zipline > avatar menu > Copy token), sent raw, no "Bearer"
    async stats() {
      const base = baseOf('ZIPLINE_URL')
      if (!env.ZIPLINE_TOKEN) {
        const h = await get(`${base}/api/healthcheck`)
        return h ? [['Status', h.pass ? 'Healthy' : 'Check']] : null
      }
      return ziplineStats(await get(`${base}/api/user/stats`, { authorization: env.ZIPLINE_TOKEN }))
    },
  },
  nocodb: {
    url: 'NOCODB_URL',
    slow: true,
    // NOCODB_TOKEN = an API token (Account > Tokens)
    async stats() {
      const base = baseOf('NOCODB_URL')
      if (!env.NOCODB_TOKEN) {
        const h = await get(`${base}/api/v1/health`)
        return nocodbHealthStats(h)
      }
      const h = { 'xc-token': env.NOCODB_TOKEN }
      const bases = (await get(`${base}/api/v2/meta/bases`, h)).list ?? []
      const tables = await Promise.all(bases.map((b) => get(`${base}/api/v2/meta/bases/${b.id}/tables`, h).then((t) => t.list?.length ?? 0)))
      return [['Bases', n(bases.length)], ['Tables', n(tables.reduce((a, b) => a + b, 0))]]
    },
  },
  scrutiny: {
    url: 'SCRUTINY_URL',
    slow: true,
    // Scrutiny SMART disk health (no login)
    async stats() {
      return scrutinyStats(await get(`${baseOf('SCRUTINY_URL')}/api/summary`))
    },
  },
  backup: {
    url: 'PILOUP_URL',
    slow: true,
    // Piloup multi-host backup summary (reuses PILOUP_URL)
    async stats() {
      return backupStats(await get(`${baseOf('PILOUP_URL')}/api/v1/compat/summary`))
    },
  },
  openclaw: {
    url: 'OPENCLAW_URL',
    // OpenClaw gateway /ready (OPENCLAW_TOKEN optional: unlocks uptime + failing checks)
    async stats() {
      const headers = env.OPENCLAW_TOKEN ? { authorization: `Bearer ${env.OPENCLAW_TOKEN}` } : {}
      const r = await fetch(`${baseOf('OPENCLAW_URL')}/ready`, { headers, cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT) })
      if (r.status !== 200 && r.status !== 503) throw new Error(`HTTP ${r.status}`)
      return openclawStats(await r.json())
    },
  },
  aureole: {
    url: 'AUREOLE_METRICS_URL',
    // AUREOLE_METRICS_URL = the homelab Prometheus (http://prometheus:9090 on home-lofi's network) that the Razer's
    // Alloy pushes Aureole's metrics into: one instant query, nothing reaches the Razer (its GPU may stay asleep)
    async stats() {
      const q = `{__name__=~"aureole_(${AUREOLE_METRICS.join('|')})"}`
      const d = await get(`${baseOf('AUREOLE_METRICS_URL')}/api/v1/query?query=${encodeURIComponent(q)}`)
      return aureoleStats(d?.data?.result)
    },
  },
  jellyfin: {
    url: 'JELLYFIN_URL',
    // JELLYFIN_API_KEY (Dashboard > API Keys): Movies / Series / Playing; without key: public status + version
    async stats() {
      const base = baseOf('JELLYFIN_URL')
      if (!env.JELLYFIN_API_KEY) return jellyfinPublicStats(await get(`${base}/System/Info/Public`))
      const h = { 'x-emby-token': env.JELLYFIN_API_KEY }
      const [counts, sessions] = await Promise.all([get(`${base}/Items/Counts`, h), get(`${base}/Sessions`, h)])
      return jellyfinStats(counts, sessions)
    },
  },
  holyarrs: {
    url: 'HOLYARRS_URL',
    slow: true,
    // HOLYARRS_API_KEY (Settings > API): Titles / Files / On disk; without key: /healthz status
    async stats() {
      const base = baseOf('HOLYARRS_URL')
      if (!env.HOLYARRS_API_KEY) {
        await ok(`${base}/healthz`)
        return [['Status', 'OK']]
      }
      return holyarrsStats(await get(`${base}/api/v1/library/stats`, { 'x-api-key': env.HOLYARRS_API_KEY }))
    },
  },
  qbittorrent: {
    url: 'QBT_URL',
    // QBT_USER / QBT_PASS (optional if LAN auth bypass is on): Torrents / Down / Up
    async stats() {
      const base = baseOf('QBT_URL')
      try {
        const [info, torrents] = await Promise.all([qbtGet(base, '/api/v2/transfer/info'), qbtGet(base, '/api/v2/torrents/info')])
        return qbittorrentStats(info, torrents)
      } catch (e) {
        if (e?.status === 403 && !env.QBT_USER && !env.QBT_PASS) {
          await ok(`${base}/`)
          return [['Web UI', 'Ready']]
        }
        throw e
      }
    },
  },
  prowlarr: {
    url: 'PROWLARR_URL',
    slow: true,
    // PROWLARR_API_KEY (Settings > General): Indexers / Queries / Grabs; without key: /ping status
    async stats() {
      const base = baseOf('PROWLARR_URL')
      if (!env.PROWLARR_API_KEY) {
        const p = await get(`${base}/ping`)
        return [['Status', String(p?.status || 'OK')]]
      }
      const h = { 'x-api-key': env.PROWLARR_API_KEY }
      const [indexers, stats] = await Promise.all([get(`${base}/api/v1/indexer`, h), get(`${base}/api/v1/indexerstats`, h)])
      return prowlarrStats(indexers, stats)
    },
  },
  mail: {
    url: 'MAIL_URL',
    // MAIL_URL = imaps://user:pass@host:993 (Unread / Inbox), http(s)://rspamd:11334 (+ MAIL_PASS: Scanned / Spam / Ham), or webmail URL
    async stats() {
      const url = baseOf('MAIL_URL')
      if (/^imaps?:\/\//i.test(url)) {
        const box = await imapInbox(url)
        return box ? [['Unread', n(box.unseen)], ['Inbox', n(box.messages)]] : null
      }
      if (env.MAIL_PASS || /\/stat$/i.test(url)) {
        const statUrl = /\/stat$/i.test(url) ? url : `${url}/stat`
        const h = env.MAIL_PASS ? { password: env.MAIL_PASS } : {}
        return rspamdStats(await get(statUrl, h))
      }
      await ok(url)
      return [['Webmail', 'Ready']]
    },
  },
}

// Memos' instance stats: the *Count numbers it returns (memos, users, attachments...), up to 4
export function memoStats(s) {
  const label = (k) => k.replace(/Count$/, '').replace(/^./, (c) => c.toUpperCase()).replace(/([a-z])([A-Z])/g, '$1 $2')
  const rows = Object.entries(s ?? {}).filter(([k, v]) => /Count$/.test(k) && Number.isFinite(Number(v)))
  return rows.length ? rows.slice(0, 4).map(([k, v]) => [label(k), n(v)]) : null
}

// Memos fallback without token: version + access mode from /api/instance/profile
export function memosProfileStats(p) {
  if (!p || typeof p !== 'object') return null
  const out = []
  if (p.version) out.push(['Version', String(p.version)])
  if (typeof p.accessMode === 'string') out.push(['Mode', p.accessMode.includes('PRIVATE') ? 'Private' : 'Public'])
  return out.length ? out : null
}

// NocoDB fallback without token: status + uptime from /api/v1/health
export function nocodbHealthStats(h) {
  if (!h || typeof h !== 'object') return null
  const out = [['Status', String(h.message || 'OK')]]
  if (typeof h.uptime === 'number' && Number.isFinite(h.uptime) && h.uptime >= 0) out.push(['Uptime', uptime(h.uptime * 1000)])
  return out
}

// Zipline's /api/user/stats -> files, storage, file views, short links
export function ziplineStats(s) {
  if (!s) return null
  return [['Files', n(s.filesUploaded)], ['Storage', size(s.storageUsed)], ['Views', n(s.views)], ['Links', n(s.urlsCreated)]]
}

// Scrutiny's /api/summary -> healthy drives, peak temp, total capacity (1-3 chips)
export function scrutinyStats(d) {
  const drives = Object.values(d?.data?.summary ?? {}).filter((x) => x?.device && !x.device.archived)
  if (!drives.length) return null
  const passed = drives.filter((x) => x.device.device_status === 0).length
  const temps = drives.map((x) => Number(x.smart?.temp)).filter((t) => Number.isFinite(t) && t > 0)
  const cap = drives.reduce((sum, x) => sum + (Number(x.device.capacity) > 0 ? Number(x.device.capacity) : 0), 0)
  const out = [['Drives', `${passed}/${drives.length} ok`]]
  if (temps.length) out.push(['Max temp', `${Math.round(Math.max(...temps))}°C`])
  if (cap > 0) out.push(['Capacity', size(cap)])
  return out
}

// Piloup's /api/v1/compat/summary -> healthy hosts, snapshots, R2 (or active target) storage (2-3 chips)
export function backupStats(d) {
  const hosts = Array.isArray(d?.hosts) ? d.hosts : []
  if (!hosts.length) return null
  const okHosts = hosts.filter((h) => h?.online !== false && h?.status === 'ok').length
  let snapshots = 0, r2Account = null, r2Sum = 0, hasR2 = false, usedSum = 0
  for (const h of hosts) {
    for (const t of Array.isArray(h?.targets) ? h.targets : []) {
      if (Number(t?.snapshots) > 0) snapshots += Number(t.snapshots)
      if (t?.id === 'r2') {
        hasR2 = true
        if (Number(t.account_used) >= 0 && r2Account == null) r2Account = Number(t.account_used)
        if (Number(t.used) >= 0) r2Sum += Number(t.used)
      }
      if (t?.state === 'ok' && Number(t.used) >= 0) usedSum += Number(t.used)
    }
  }
  const out = [['Hosts', `${okHosts}/${hosts.length} ok`], ['Snapshots', n(snapshots)]]
  const used = hasR2 ? (r2Account ?? r2Sum) : usedSum
  if (used > 0 || hasR2) out.push([hasR2 ? 'R2' : 'Used', size(used)])
  return out
}

// OpenClaw's /ready -> Status + Uptime (+ Failing if > 0) (1-3 chips)
export function openclawStats(d) {
  if (!d || typeof d !== 'object' || typeof d.ready !== 'boolean') return null
  const out = [['Status', d.ready ? 'Ready' : 'Degraded']]
  if (typeof d.uptimeMs === 'number' && Number.isFinite(d.uptimeMs) && d.uptimeMs >= 0) out.push(['Uptime', uptime(d.uptimeMs)])
  if (Array.isArray(d.failing) && d.failing.length > 0) out.push(['Failing', n(d.failing.length)])
  return out
}

// Aureole (the Vanguard streaming server) from Prometheus' instant query result: who's watching (films/shows + live TV),
// transcodes running / allowed, and the Razer GPU (asleep while nothing plays); "Engine Stuck" first if it stopped
// answering. No aureole_* series (the Razer off, metrics older than Prometheus' 5 min lookback) -> null.
const AUREOLE_METRICS = ['viewers_watching', 'live_viewers', 'transcodes_running', 'transcodes_max', 'engine_responsive', 'gpu_runtime_active', 'gpu_utilization_percent']
export function aureoleStats(result) {
  const v = {}
  for (const r of Array.isArray(result) ? result : []) {
    const name = String(r?.metric?.__name__ ?? '').replace(/^aureole_/, '')
    const x = Number(r?.value?.[1])
    if (AUREOLE_METRICS.includes(name) && Number.isFinite(x)) v[name] = (v[name] ?? 0) + x
  }
  if (v.transcodes_max == null && v.viewers_watching == null) return null
  const out = [
    ['Watching', n((v.viewers_watching ?? 0) + (v.live_viewers ?? 0))],
    ['Transcodes', `${n(v.transcodes_running ?? 0)}/${n(v.transcodes_max ?? 0)}`],
  ]
  if ('gpu_runtime_active' in v) out.push(['GPU', !v.gpu_runtime_active ? 'Asleep' : v.gpu_utilization_percent == null ? 'Awake' : `${Math.round(v.gpu_utilization_percent)}%`])
  if (v.engine_responsive === 0) out.unshift(['Engine', 'Stuck'])
  return out
}

// Jellyfin: authenticated library + live streams (3 chips), or public status + version (2 chips)
export function jellyfinStats(counts, sessions) {
  if (!counts || typeof counts !== 'object') return null
  const playing = (Array.isArray(sessions) ? sessions : []).filter((s) => s?.NowPlayingItem).length
  return [['Movies', n(counts.MovieCount)], ['Series', n(counts.SeriesCount)], ['Playing', n(playing)]]
}
export function jellyfinPublicStats(pub) {
  if (!pub || typeof pub !== 'object') return null
  const out = [['Status', 'Ready']]
  if (pub.Version) out.push(['Version', String(pub.Version)])
  return out
}

// HolyArrs' /api/v1/library/stats -> titles, files, on-disk storage (3 chips)
export function holyarrsStats(d) {
  const kinds = Array.isArray(d?.kinds) ? d.kinds : null
  if (!kinds) return null
  let titles = 0, files = 0, bytes = 0
  for (const k of kinds) {
    titles += Number(k?.titles) || 0
    files += Number(k?.files) || 0
    bytes += Number(k?.bytes) || 0
  }
  return [['Titles', n(titles)], ['Files', n(files)], ['On disk', size(bytes)]]
}

// qBittorrent: torrents count + live transfer speeds (3 chips)
export function qbittorrentStats(info, torrents) {
  if (!info || !Array.isArray(torrents)) return null
  return [['Torrents', n(torrents.length)], ['Down', rate(info.dl_info_speed)], ['Up', rate(info.up_info_speed)]]
}

// Prowlarr: enabled/total indexers + queries + grabs (3 chips)
export function prowlarrStats(indexers, stats) {
  if (!Array.isArray(indexers)) return null
  const enabled = indexers.filter((x) => x?.enable).length
  const list = Array.isArray(stats?.indexers) ? stats.indexers : []
  const queries = list.reduce((sum, x) => sum + (Number(x?.numberOfQueries) || 0), 0)
  const grabs = list.reduce((sum, x) => sum + (Number(x?.numberOfGrabs) || 0), 0)
  return [['Indexers', `${enabled}/${indexers.length}`], ['Queries', n(queries)], ['Grabs', n(grabs)]]
}

// Rspamd's /stat -> scanned, spam, ham (3 chips)
export function rspamdStats(d) {
  if (!d || typeof d !== 'object') return null
  const scanned = Number(d.scanned) || 0
  const a = d.actions ?? {}
  const spam = Number(d.spam_count ?? ((Number(a.reject) || 0) + (Number(a['add header']) || 0) + (Number(a['rewrite subject']) || 0))) || 0
  const ham = Number(d.ham_count ?? a['no action'] ?? Math.max(0, scanned - spam)) || 0
  return [['Scanned', n(scanned)], ['Spam', n(spam)], ['Ham', n(ham)]]
}

// a widget id the page may ask for: one of WIDGETS with its *_URL set
export const widgetOn = (id) => Object.hasOwn(WIDGETS, id) && Boolean(baseOf(WIDGETS[id].url))

// One widget's chips, asked fresh from its upstream every time (the page only asks for cards on screen). Asks for the
// same widget that arrive together share one upstream call; all go through the upstream line (a few at once).
// -> { stats: [[label, value], ...] | null, every: ms until the card should ask again }
const sharedAsk = shared()
export async function freshStats(id) {
  if (!widgetOn(id)) return { stats: null, every: SLOW_EVERY }
  const w = WIDGETS[id]
  const stats = await sharedAsk(id, () => upstream(() => w.stats()).catch(() => null))
  return { stats, every: stats == null ? LIVE_EVERY : w.slow ? SLOW_EVERY : LIVE_EVERY }
}
