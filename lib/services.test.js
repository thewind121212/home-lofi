import { test } from 'node:test'
import assert from 'node:assert/strict'
import { filterGroups, groupInternal, tabsFor } from './services.js'

test('groupInternal: groups by s.group in order of first appearance, defaults to Internal', () => {
  const grouped = groupInternal([
    { name: 'Jellyfin', href: 'https://watch.example', group: 'Media' },
    { name: 'AdGuard', href: 'https://dns.example', group: 'Network' },
    { name: 'HolyArrs', href: 'https://movie.example', group: 'Media' },
    { name: 'Mystery', href: 'https://x.example' },
    { name: 'Trimmed', href: 'https://y.example', group: '  Network  ' },
  ])
  assert.deepEqual(
    grouped.map((g) => [g.section, g.items.map((i) => i.name), g.priv]),
    [
      ['Media', ['Jellyfin', 'HolyArrs'], true],
      ['Network', ['AdGuard', 'Trimmed'], true],
      ['Internal', ['Mystery'], true],
    ],
  )
  assert.deepEqual(groupInternal([]), [])
  assert.deepEqual(groupInternal(null), [])
})

test('tabsFor: locked/empty keeps single Internal tab; unlocked uses internal group tabs without duplicates', () => {
  const pub = [{ section: 'Sites', items: [] }, { section: 'Apps', items: [] }]
  assert.deepEqual(tabsFor(pub, []), ['All', 'Sites', 'Apps', 'Internal'])
  assert.deepEqual(
    tabsFor(pub, [
      { section: 'Media', items: [] },
      { section: 'Apps', items: [] },
      { section: 'Network', items: [] },
    ]),
    ['All', 'Sites', 'Apps', 'Media', 'Network'],
  )
})

test('filterGroups: empty query -> null; multi-term search matches name, desc, href, and section', () => {
  const groups = [
    { section: 'Sites', items: [{ name: 'Portfolio', desc: 'Personal site', href: 'https://wliafdew.dev' }] },
    {
      section: 'Media',
      items: [
        { name: 'Jellyfin', href: 'https://watch.wliafdew.dev' },
        { name: 'qBittorrent', href: 'https://qbt.wliafdew.dev' },
      ],
    },
    { section: 'Network', items: [{ name: 'AdGuard', href: 'https://dns.wliafdew.dev' }] },
  ]
  assert.equal(filterGroups(groups, ''), null)
  assert.equal(filterGroups(groups, '   '), null)
  assert.deepEqual(
    filterGroups(groups, 'watch').map((g) => [g.section, g.items.map((i) => i.name)]),
    [['Media', ['Jellyfin']]],
  )
  assert.deepEqual(
    filterGroups(groups, 'media qbt').map((g) => [g.section, g.items.map((i) => i.name)]),
    [['Media', ['qBittorrent']]],
  )
  assert.deepEqual(
    filterGroups(groups, 'dns').map((g) => [g.section, g.items.map((i) => i.name)]),
    [['Network', ['AdGuard']]],
  )
  assert.deepEqual(filterGroups(groups, 'nonexistent'), [])
})
