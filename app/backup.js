'use client'

// Backup on the Server card (under the gaming PC): the home server's nightly backup (backupd, lib/backup.js).
//   header: BACKUP · last run (when, how long, warnings) or "failed" / "running…" / "service offline" · next run
//   a row per target (SSD, R2): used / max with a bar, and the repository size over the last months as a line with
//   the change since the night before. R2's bar also shows the account's other buckets (the free tier is per account).
// Numbers and chart maths: lib/backup-view.js. Nothing here sends anything; running a backup stays on the server.
import { useEffect, useState } from 'react'
import { LABEL, NAME, changes, delta, fill, size, spark, stale, took, when } from '../lib/backup-view'

// the clock for "today / yesterday" and the stale check: a minute is plenty
function useNow() {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(id)
  }, [])
  return now
}

export function BackupBlock({ b }) {
  const now = useNow()
  if (!b) return null
  const header = (status, right) => (
    <div className="flex flex-wrap justify-between items-center gap-x-4 gap-y-1 text-[10px] font-mono text-lofi-muted">
      <p className="flex flex-wrap items-center gap-2 min-w-0">
        <i className="fa-solid fa-box-archive text-lofi-text/80" aria-hidden="true" />
        <span className="text-lofi-text/80 uppercase tracking-widest">Backup</span>
        {status}
      </p>
      {right}
    </div>
  )
  if (!b.reachable) return <section aria-label="Backup" className="flex flex-col gap-3">{header(<span className="text-red-400">service offline</span>)}</section>

  const l = b.last
  const late = stale(b, now)
  const status =
    b.status === 'running' ? (
      <span className="text-amber-300" role="status"><i className="fa-solid fa-spinner fa-spin mr-1" aria-hidden="true" />running…</span>
    ) : !l ? (
      <span>no backup yet</span>
    ) : (
      <span>
        <span className={b.status === 'failed' || late ? 'text-red-400' : undefined}>
          {b.status === 'failed' ? 'failed ' : late ? 'late · last ' : 'last '}
          {when(l.at, now)}
        </span>
        {` · ${took(l.secs)}`}
        {l.errors > 0 && <span className="text-red-400">{` · ${l.errors} error${l.errors > 1 ? 's' : ''}`}</span>}
        {l.warnings > 0 && (
          <span className="text-amber-300" title="Details are in the Discord alert">{` · ${l.warnings} warning${l.warnings > 1 ? 's' : ''}`}</span>
        )}
      </span>
    )
  const next = b.next && b.status !== 'running' && <span className="shrink-0">next {when(b.next, now)}</span>

  return (
    <section aria-label="Backup" className="flex flex-col gap-3">
      {header(status, next)}
      {b.targets.map((t) => <Target key={t.id} t={t} now={now} />)}
    </section>
  )
}

function Target({ t, now }) {
  const f = fill(t)
  const c = changes(t.history)
  const line = spark(t.history)
  const off = t.state === 'offline'
  const state =
    off ? <span className="text-amber-300">not mounted</span>
    : t.state === 'failed' ? <span className="text-red-400">failed</span>
    : t.state === 'never' ? <span>waiting for first run</span>
    : null
  const other = t.account != null && t.used != null && t.account > t.used ? t.account - t.used : null
  const barTitle = [
    `${NAME[t.id]}: this backup ${size(t.used)}`,
    other != null && `other buckets ${size(other)}`,
    t.max != null && `${t.id === 'r2' ? 'free tier' : 'disk'} ${size(t.max)}`,
    t.free != null && `${size(t.free)} free`,
  ].filter(Boolean).join(' · ')
  const runTitle = t.lastAt
    ? `${t.snapshots} snapshot${t.snapshots === 1 ? '' : 's'} kept · last ${when(t.lastAt, now)}: added ${size(t.added)} (covers ${size(t.scanned)})`
    : undefined
  const chartTitle = c.span != null ? `${c.days} day${c.days === 1 ? '' : 's'}: ${size(t.history[0][1])} → ${size(t.used)} (${delta(c.span)})` : runTitle

  return (
    <div className={`grid grid-cols-[2.25rem_minmax(0,1fr)_minmax(4.5rem,28%)] items-center gap-x-3 font-mono transition-opacity ${off ? 'opacity-50' : ''}`}>
      <div className="text-[10px] text-lofi-text/80 uppercase tracking-widest" title={NAME[t.id]}>{LABEL[t.id]}</div>

      <div className="min-w-0" title={barTitle}>
        <p className="flex items-baseline gap-1.5 min-w-0 truncate">
          <span className="text-sm text-white font-medium tabular-nums">{size(t.used)}</span>
          <span className="text-[10px] text-lofi-muted tabular-nums">/ {size(t.max)}</span>
          {state && <span className="text-[10px] truncate">{state}</span>}
        </p>
        <div className="h-1 mt-1 rounded-full bg-lofi-base/60 overflow-hidden flex" aria-hidden="true">
          {f && <div className={`h-full transition-all duration-500 ${f.full > 85 ? 'bg-red-400' : 'bg-lofi-primary'}`} style={{ width: `${Math.max(f.mine, f.mine > 0 ? 1 : 0)}%` }} />}
          {f?.other > 0 && <div className="h-full bg-lofi-text/25" style={{ width: `${f.other}%` }} />}
        </div>
        <span className="sr-only">{barTitle}</span>
      </div>

      <div className="min-w-0 flex flex-col items-end gap-0.5" title={chartTitle}>
        {line ? (
          <svg viewBox="0 0 100 24" preserveAspectRatio="none" className="w-full h-6 text-lofi-primary overflow-visible" aria-hidden="true">
            {!line.single && <polygon points={line.area} className="fill-current opacity-15" />}
            {!line.single && <polyline points={line.line} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />}
            <circle cx={line.dot[0]} cy={line.dot[1]} r="2" className="fill-current" vectorEffect="non-scaling-stroke" />
          </svg>
        ) : (
          <div className="w-full h-6 border-b border-dashed border-lofi-text/15" aria-hidden="true" />
        )}
        <span className="text-[10px] text-lofi-muted tabular-nums" title={runTitle}>
          {c.night != null ? delta(c.night) : t.lastAt && t.added != null ? `+${size(t.added)}` : '--'}
          <span className="sr-only"> since the night before. {chartTitle}</span>
        </span>
      </div>
    </div>
  )
}
