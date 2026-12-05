// Grouping and search helpers for the Hosted Applications card (app/page.js).
// Internal services (private-services.json) may declare a "group" (e.g. "Media", "Network");
// items without one fall back to "Internal". When unlocked, each internal group gets its own tab;
// while locked or empty, the single "Internal" tab remains.

export function groupInternal(services) {
  if (!Array.isArray(services) || !services.length) return []
  const map = new Map()
  for (const s of services) {
    const raw = typeof s?.group === 'string' ? s.group.trim() : ''
    const section = raw || 'Internal'
    if (!map.has(section)) map.set(section, [])
    map.get(section).push(s)
  }
  return [...map.entries()].map(([section, items]) => ({ section, items, priv: true }))
}

export function tabsFor(publicGroups, internalGroups) {
  const pub = ['All', ...publicGroups.map((g) => g.section)]
  if (!internalGroups.length) return [...pub, 'Internal']
  const seen = new Set(pub)
  const priv = []
  for (const g of internalGroups) {
    if (!seen.has(g.section)) {
      seen.add(g.section)
      priv.push(g.section)
    }
  }
  return [...pub, ...priv]
}

// Search across every visible group by name, description, URL/host, or category name.
// Empty/whitespace query -> null (caller shows the active tab instead).
export function filterGroups(groups, query) {
  const terms = String(query ?? '')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
  if (!terms.length) return null
  const out = []
  for (const g of groups) {
    const sec = String(g.section ?? '').toLowerCase()
    const items = g.items.filter((item) => {
      const hay = `${item.name ?? ''} ${item.desc ?? ''} ${item.href ?? ''} ${sec}`.toLowerCase()
      return terms.every((t) => hay.includes(t))
    })
    if (items.length) out.push({ ...g, items })
  }
  return out
}
