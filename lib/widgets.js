// Live stats for internal services (same numbers the old Homepage widgets showed). Server-only: import it
// only from app/api/private/route.js. URLs + credentials come from env (.env on the server), never the bundle.
// A widget is enabled when its *_URL env is set; any failure -> null for that widget, never throws.

const env = process.env
const TIMEOUT = 5000
const TTL = 30_000 // /api/private polls every 5 s per viewer; upstreams get hit at most once per 30 s

async function get(url, headers = {}) {
  const r = await fetch(url, { headers, cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT) })
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return r.json()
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
  const r = await post(`${env.BESZEL_URL}/api/collections/users/auth-with-password`, { identity: env.BESZEL_USER, password: env.BESZEL_PASS })
  beszelToken = { value: (await r.json()).token, until: Date.now() + 3600_000 }
  return beszelToken.value
}

// each returns [[label, value], ...]
export const WIDGETS = {
  adguard: {
    url: 'ADGUARD_URL',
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
    async stats() {
      const hosts = await get(`${env.NPM_URL}/api/nginx/proxy-hosts`, { authorization: `Bearer ${await npmAuth()}` })
      const on = hosts.filter((h) => h.enabled).length
      return [['Enabled', n(on)], ['Disabled', n(hosts.length - on)], ['Total', n(hosts.length)]]
    },
  },
  portainer: {
    url: 'PORTAINER_URL',
    async stats() {
      const list = await get(`${env.PORTAINER_URL}/api/endpoints/${env.PORTAINER_ENV}/docker/containers/json?all=1`, { 'x-api-key': env.PORTAINER_KEY })
      const running = list.filter((c) => c.State === 'running').length
      return [['Running', n(running)], ['Stopped', n(list.length - running)], ['Total', n(list.length)]]
    },
  },
  nextcloud: {
    url: 'NEXTCLOUD_URL',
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
    async stats() {
      const list = await get(`${env.WUD_URL}/api/containers`, basic(env.WUD_USER, env.WUD_PASS))
      return [['Monitored', n(list.length)], ['Updates', n(list.filter((c) => c.updateAvailable).length)]]
    },
  },
  n8n: {
    url: 'N8N_URL',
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
    async stats() {
      const [t] = await get(`${env.MYSPEED_URL}/api/speedtests?limit=1`, { password: env.MYSPEED_PASS })
      if (!t) return null
      return [['Ping', `${t.ping} ms`], ['Down', `${Number(t.download).toFixed(0)} Mb/s`], ['Up', `${Number(t.upload).toFixed(0)} Mb/s`]]
    },
  },
  cvewatch: {
    url: 'CVEWATCH_URL',
    // no login (LAN only); the newest daily scan: containers per priority (1 patch now, 2 patch soon, 4 ok)
    async stats() {
      const d = await get(`${env.CVEWATCH_URL}/latest.json`)
      return [
        ['Patch now', n(d.summary?.p1)],
        ['Patch soon', n(d.summary?.p2)],
        ['OK', n(d.summary?.p4)],
        ['Scanned', String(d.generated_at ?? '--').slice(5, 16).replace('T', ' ')],
      ]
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
      const states = await get(`${env.HA_URL}/api/states`, { authorization: `Bearer ${env.HA_TOKEN}` })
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
      const { items = [] } = await get(`${env.BESZEL_URL}/api/collections/systems/records?perPage=200&fields=status`, { authorization: await beszelAuth() })
      const up = items.filter((s) => s.status === 'up').length
      return [['Up', `${up}/${items.length}`], ['Down', n(items.filter((s) => s.status === 'down').length)], ['Paused', n(items.filter((s) => s.status === 'paused').length)]]
    },
  },
  memos: {
    url: 'MEMOS_URL',
    // MEMOS_TOKEN = an access token (Settings > My account > Access tokens)
    async stats() {
      const s = await get(`${env.MEMOS_URL}/api/instance/stats`, { authorization: `Bearer ${env.MEMOS_TOKEN}` })
      return memoStats(s)
    },
  },
  zipline: {
    url: 'ZIPLINE_URL',
    // ZIPLINE_TOKEN = the user's token (Zipline > avatar menu > Copy token), sent raw, no "Bearer"
    async stats() {
      return ziplineStats(await get(`${env.ZIPLINE_URL}/api/user/stats`, { authorization: env.ZIPLINE_TOKEN }))
    },
  },
  nocodb: {
    url: 'NOCODB_URL',
    // NOCODB_TOKEN = an API token (Account > Tokens)
    async stats() {
      const h = { 'xc-token': env.NOCODB_TOKEN }
      const bases = (await get(`${env.NOCODB_URL}/api/v2/meta/bases`, h)).list ?? []
      const tables = await Promise.all(bases.map((b) => get(`${env.NOCODB_URL}/api/v2/meta/bases/${b.id}/tables`, h).then((t) => t.list?.length ?? 0)))
      return [['Bases', n(bases.length)], ['Tables', n(tables.reduce((a, b) => a + b, 0))]]
    },
  },
}

// Memos' instance stats: the *Count numbers it returns (memos, users, attachments...), up to 4
export function memoStats(s) {
  const label = (k) => k.replace(/Count$/, '').replace(/^./, (c) => c.toUpperCase()).replace(/([a-z])([A-Z])/g, '$1 $2')
  const rows = Object.entries(s ?? {}).filter(([k, v]) => /Count$/.test(k) && Number.isFinite(Number(v)))
  return rows.length ? rows.slice(0, 4).map(([k, v]) => [label(k), n(v)]) : null
}

// Zipline's /api/user/stats -> files, storage, file views, short links
export function ziplineStats(s) {
  if (!s) return null
  return [['Files', n(s.filesUploaded)], ['Storage', size(s.storageUsed)], ['Views', n(s.views)], ['Links', n(s.urlsCreated)]]
}

// ponytail: one shared cache for all widgets; per-widget TTLs if one upstream needs a different cadence
let cache = { at: 0, value: null, pending: null }
export async function widgetStats() {
  if (cache.value && Date.now() - cache.at < TTL) return cache.value
  cache.pending ??= Promise.all(
    Object.entries(WIDGETS)
      .filter(([, w]) => env[w.url])
      .map(async ([id, w]) => [id, await w.stats().catch(() => null)]),
  ).then((pairs) => {
    cache = { at: Date.now(), value: Object.fromEntries(pairs), pending: null }
    return cache.value
  })
  return cache.pending
}
