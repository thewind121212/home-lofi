'use client'

// Backup on the Server card (under the gaming PC): the home server's nightly backup (backupd, lib/backup.js).
// One line, so the card stays short and Weather stays where it is:
//   BACKUP · last 03:00 (or failed / late / running… / service offline, warnings)        R2 1.06 / 10 GB ▬ ›
// A click opens a sheet with the detail: last / next run, and per target (SSD, R2) used / max with a bar (R2: plus the
// account's other buckets, the free tier is per account), the size after every run as a line, and the change since the
// night before. The SSD shows only once it has been plugged in (a backup disk that was never there is not news; one
// that made snapshots and is gone now is: "not mounted").
// Numbers and chart maths: lib/backup-view.js. Nothing here sends anything; running a backup stays on the server.
import { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { closeDialog, useStillPage } from './settings'
import { LABEL, NAME, changes, delta, fill, shownTargets, size, spark, stale, took, when } from '../lib/backup-view'

// the clock for "today / yesterday" and the stale check: a minute is plenty
function useNow() {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(id)
  }, [])
  return now
}

// the run's state as a short coloured phrase (the line and the sheet's subtitle)
function RunState({ b, now, long = false }) {
  if (!b.reachable) return <span className="text-red-400">service offline</span>
  const l = b.last
  if (b.status === 'running') return <span className="text-amber-300" role="status"><i className="fa-solid fa-spinner fa-spin mr-1" aria-hidden="true" />running…</span>
  if (!l) return <span>no backup yet</span>
  const late = stale(b, now)
  return (
    <span>
      <span className={b.status === 'failed' || late ? 'text-red-400' : undefined}>
        {b.status === 'failed' ? 'failed ' : late ? 'late · last ' : 'last '}
        {when(l.at, now)}
      </span>
      {long && ` · took ${took(l.secs)}`}
      {l.errors > 0 && <span className="text-red-400">{` · ${l.errors} error${l.errors > 1 ? 's' : ''}`}</span>}
      {l.warnings > 0 && <span className="text-amber-300">{` · ${l.warnings} warning${l.warnings > 1 ? 's' : ''}`}</span>}
    </span>
  )
}

const tone = (f) => (f && f.full > 85 ? 'bg-red-400' : 'bg-lofi-primary')

export function BackupBlock({ b }) {
  const now = useNow()
  const dlg = useRef(null)
  if (!b) return null
  const targets = b.reachable ? shownTargets(b.targets) : []
  const open = () => dlg.current?.open || dlg.current?.showModal()
  return (
    <>
      <button
        type="button"
        onClick={open}
        disabled={!b.reachable}
        aria-haspopup="dialog"
        aria-label="Backup: show the detail"
        className="group w-full flex items-center justify-between gap-3 text-[10px] font-mono text-lofi-muted text-left rounded-md -mx-1 px-1 py-0.5 hover:bg-lofi-text/5 transition-colors disabled:hover:bg-transparent"
      >
        <span className="flex items-center gap-2 min-w-0 truncate">
          <i className="fa-solid fa-box-archive text-lofi-text/80" aria-hidden="true" />
          <span className="text-lofi-text/80 uppercase tracking-widest">Backup</span>
          <RunState b={b} now={now} />
        </span>
        <span className="flex items-center gap-3 shrink-0">
          {targets.map((t) => {
            const f = fill(t)
            return (
              <span key={t.id} className="flex items-center gap-1.5 tabular-nums">
                <span className="text-lofi-text/70">{LABEL[t.id]}</span>
                <span className={t.state === 'offline' ? 'text-amber-300' : 'text-lofi-text'}>
                  {t.state === 'offline' ? 'not mounted' : `${size(t.used)} / ${size(t.max)}`}
                </span>
                {f && t.state !== 'offline' && (
                  <span className="hidden sm:flex w-10 h-1 rounded-full bg-lofi-base/60 overflow-hidden" aria-hidden="true">
                    <span className={`h-full ${tone(f)}`} style={{ width: `${Math.max(f.mine, f.mine > 0 ? 4 : 0)}%` }} />
                    {f.other > 0 && <span className="h-full bg-lofi-text/25" style={{ width: `${f.other}%` }} />}
                  </span>
                )}
              </span>
            )
          })}
          {b.reachable && <i className="fa-solid fa-chevron-right text-[9px] opacity-50 group-hover:opacity-100 transition-opacity" aria-hidden="true" />}
        </span>
      </button>
      {b.reachable && <BackupSheet dlg={dlg} b={b} targets={targets} now={now} />}
    </>
  )
}

function BackupSheet({ dlg, b, targets, now }) {
  useStillPage(dlg)
  const close = () => closeDialog(dlg.current)
  return (
    <dialog
      ref={dlg}
      aria-labelledby="bk-title"
      onClick={(e) => e.target === dlg.current && close()}
      onCancel={(e) => (e.preventDefault(), close())}
      onClose={() => delete dlg.current.dataset.closing}
      className="wx-sheet sm:max-w-lg glass-panel text-lofi-text overscroll-contain"
    >
      <section aria-labelledby="bk-title" className="p-5 sm:p-6 flex flex-col gap-5 font-mono">
        <div className="flex items-start gap-3">
          <i className="fa-solid fa-box-archive text-lofi-primary mt-1" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <h2 id="bk-title" className="text-sm uppercase tracking-widest text-lofi-text">Backup</h2>
            <p className="text-[11px] text-lofi-muted mt-0.5"><RunState b={b} now={now} long /></p>
            {b.next && b.status !== 'running' && <p className="text-[11px] text-lofi-muted">next {when(b.next, now)}</p>}
          </div>
          <button type="button" onClick={close} aria-label="Close" className="shrink-0 p-1.5 rounded-full text-lofi-muted hover:text-lofi-text hover:bg-lofi-text/10 transition-colors">
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        {targets.length ? targets.map((t) => <Target key={t.id} t={t} now={now} />) : <p className="text-xs text-lofi-muted">No backup target has run yet.</p>}
        {(b.last?.warnings > 0 || b.last?.errors > 0) && <p className="text-[10px] text-lofi-muted">What the warnings and errors were: the Discord alert.</p>}
      </section>
    </dialog>
  )
}

function Target({ t, now }) {
  const f = fill(t)
  const c = changes(t.history)
  const line = spark(t.history, 100, 32)
  const off = t.state === 'offline'
  const state =
    off ? <span className="text-amber-300">not mounted</span>
    : t.state === 'failed' ? <span className="text-red-400">last run failed</span>
    : t.state === 'never' ? <span>waiting for its first run</span>
    : null
  const other = t.account != null && t.used != null && t.account > t.used ? t.account - t.used : null
  const facts = [
    t.lastAt && `${t.snapshots} snapshot${t.snapshots === 1 ? '' : 's'} kept`,
    t.lastAt && `last ${when(t.lastAt, now)} added ${size(t.added)} (covers ${size(t.scanned)})`,
    other != null && `other buckets ${size(other)}`,
    t.free != null && `${size(t.free)} free`,
  ].filter(Boolean)

  return (
    <div className={`flex flex-col gap-2 ${off ? 'opacity-60' : ''}`}>
      <div className="flex items-baseline justify-between gap-3">
        <p className="flex items-baseline gap-2 min-w-0">
          <span className="text-[10px] text-lofi-text/80 uppercase tracking-widest">{NAME[t.id]}</span>
          {state && <span className="text-[10px]">{state}</span>}
        </p>
        <p className="tabular-nums shrink-0">
          <span className="text-sm text-white font-medium">{size(t.used)}</span>
          <span className="text-[10px] text-lofi-muted"> / {size(t.max)}{t.id === 'r2' ? ' free tier' : ''}</span>
        </p>
      </div>
      <div className="h-1.5 rounded-full bg-lofi-text/10 overflow-hidden flex" aria-hidden="true">
        {f && <div className={`h-full transition-all duration-500 ${tone(f)}`} style={{ width: `${Math.max(f.mine, f.mine > 0 ? 1 : 0)}%` }} />}
        {f?.other > 0 && <div className="h-full bg-lofi-text/25" style={{ width: `${f.other}%` }} />}
      </div>
      {line && (
        <div className="flex items-end gap-3">
          <svg viewBox="0 0 100 32" preserveAspectRatio="none" className="flex-1 h-10 text-lofi-primary overflow-visible" aria-hidden="true">
            {!line.single && <polygon points={line.area} className="fill-current opacity-15" />}
            {!line.single && <polyline points={line.line} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />}
            {/* the newest point: a zero-length round-capped stroke stays a circle in a stretched viewBox */}
            <polyline points={`${line.dot} ${line.dot}`} fill="none" stroke="currentColor" strokeWidth="6" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
          </svg>
          <div className="shrink-0 text-right text-[10px] text-lofi-muted tabular-nums leading-relaxed">
            <p><span className="text-lofi-text">{c.night != null ? delta(c.night) : t.lastAt && t.added != null ? `+${size(t.added)}` : '--'}</span> last run</p>
            {c.span != null && <p>{delta(c.span)} in {c.days} d</p>}
          </div>
        </div>
      )}
      {facts.length > 0 && <p className="text-[10px] text-lofi-muted">{facts.join(' · ')}</p>}
    </div>
  )
}
