'use client'

import { createContext, Fragment, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { AUTH_URL, DAY_SCENES, DEFAULT_LOC, SCENES, SCENES_URL, SERVICES } from '../lib/data'
import { filterGroups, groupInternal, tabsFor } from '../lib/services'
import { privateAnswer, retryIn } from '../lib/private-poll'
import { useVolume } from './media'
import { PlayerMini, PlayerPanel, usePlayer } from './player'
import { SP_LOCK_REST, autoTab, musicSource, spOn, startedTab } from '../lib/player'
import { isStationDevice, pollCounts, volumeAnswer } from '../lib/spotify-volume'
import { DEFAULTS, SETTINGS_KEY, clockParts, dayVariant, isDaytime, parseSettings, sceneBase, sceneWeather, themeColors, toUnit } from '../lib/settings'
import { AQI_BANDS, aqiBand, aqiPos, chartPoints, memoCache, spread } from '../lib/weather'
import { useCloudSync } from './cloud'
import { WAKE_GUARD_MS, eatNextClick, holdScroll } from '../lib/wake'
import { ambientTick, ambientView, ambientWake, dockLift } from '../lib/ambient'
import { FULLSCREEN_EVENTS, fullscreenApi, isFullscreenKey } from '../lib/fullscreen'
import { SongSheet } from './song-card'
import { Gallery, LockLook, Prefs, ScenePicker, Settings, closeDialog, load, motionOff, randomScene, save, useStillPage } from './settings'
import { SoundsCard, SoundsChip, SoundsPanel, useSounds } from './sounds'
import { AmbientChip, Bell, Inbox, LockNotices, SaverNote, Toasts, popUnder, useNotify } from './notify'
import { AgentsIcon, AgentsInbox } from './agents'
import { counts as agentCounts } from '../lib/agents'
import { HabitsCard, useHabits } from './habits'
import { LinkPicker, PinsIcon, PinsSheet, usePins } from './pins'
import { ReadingIcon, ReadingSheet, useReading } from './reading'
import { NewsIcon, NewsModal, useNews } from './news'
import { GithubIcon, GithubModal, useGithub } from './github'
import { HeadIcon } from './head-icon'
import { JadeIcon, JadeSheet } from './jade'
import { FocusChip, FocusIcon, FocusSheet, LockFocus, focusShowing, useFocus } from './focus'
import { QuickPalette, quickActions } from './quick'
import { BackupBlock } from './backup'
import { isQuickKey } from '../lib/quick'
import { LockReminders, RemindersChip, RemindersLine, RemindersPopup, RemindersSheet, remindersShowing, useReminders } from './reminders'
import { useTimed } from './timed'
import { Bone, rememberChips, rememberShape, rememberedChips } from './skeleton'
import { SK_MAX } from '../lib/skeleton'
import { useLazyCard } from './lazy-card'
import { ambientNote, lockNotes, notifyPlaces } from '../lib/notify'

const ACCENTS = ['text-lofi-primary', 'text-blue-400', 'text-lofi-secondary', 'text-lofi-highlight', 'text-purple-400', 'text-emerald-400']
const ICON_COLOR = {
  'fa-sun': 'text-lofi-highlight',
  'fa-moon': 'text-lofi-highlight',
  'fa-cloud': 'text-gray-400',
  'fa-smog': 'text-gray-400',
  'fa-cloud-rain': 'text-blue-400',
  'fa-cloud-showers-heavy': 'text-blue-400',
  'fa-cloud-showers-water': 'text-blue-400',
  'fa-cloud-bolt': 'text-lofi-secondary',
}
const DOT = {
  loading: 'bg-gray-400',
  ok: 'bg-green-400 shadow-[0_0_8px_rgba(74,222,128,0.8)]',
  error: 'bg-red-400 shadow-[0_0_8px_rgba(248,113,113,0.8)]',
}

// ponytail: details-panel responses per location for 10 min (same as the server revalidate), lost on reload
const detailCache = memoCache(20, 10 * 60 * 1000)
const locQuery = (l) => new URLSearchParams({ lat: l.lat, lon: l.lon, tz: l.tz, id: l.id, name: l.name ?? '' })
// Settings > Dim scene: 50 = the original overlay (75 / 45 / 85 % of the base color), 0 = bare scene, 100 = ~opaque
function dimOverlay(dim) {
  const a = (p) => Math.min(100, Math.round((p * dim) / 50))
  const stop = (p) => `color-mix(in oklab, var(--color-lofi-base) ${a(p)}%, transparent)`
  return `linear-gradient(to bottom, ${stop(75)}, ${stop(45)}, ${stop(85)})`
}


// keys that only switch windows or modify others: they never count as someone being here (Ambient's timers)
const QUIET_KEYS = new Set(['Alt', 'AltGraph', 'Control', 'Meta', 'OS', 'Shift', 'Tab', 'CapsLock'])
const AMB_OFF = { ambient: false, calm: false }

export default function Home() {
  const [now, setNow] = useState(null)
  const [scene, setScene] = useState(null)
  const [settings, setSettings] = useState(null) // null until read from localStorage (after hydration)
  const [sysReduced, setSysReduced] = useState(false)
  const set = settings ?? DEFAULTS
  const reduced = set.motion === 'reduce' || sysReduced
  // Ambient (lib/ambient.js): { ambient: false | 'hand' | 'auto', calm: the bar has faded }. The ref is for the input
  // listeners and the 1 s timer below, which read it between renders; setAmb skips a re-render when nothing changed
  const [amb, setAmbState] = useState(AMB_OFF)
  const ambRef = useRef(AMB_OFF)
  const setAmb = (next) => {
    const a = ambRef.current
    if (next.ambient === a.ambient && next.calm === a.calm) return
    ambRef.current = next
    setAmbState(next)
  }
  const lastInput = useRef(0) // when someone last moved, pressed, typed or scrolled (Date.now())
  const barRef = useRef(null) // the ambient bar, and whether the mouse rests on it or on the dock (they don't fade then)
  const barHover = useRef(false)
  const dockRef = useRef(null) // the dock on the right (in Ambient it fades with the bar)
  // Soft lock: the clock screen stays until the swipe to unlock is dragged across. In memory only, so a reload opens unlocked.
  const [softLock, setSoftLock] = useState(false)
  const lockRef = useRef(false)
  lockRef.current = softLock
  const [status, setStatus] = useState('loading')
  const [priv, privFailed] = usePrivate()
  const [spotify, applySpotify] = useSpotify()
  const steam = useSteam()
  const videoRef = useRef(null)
  const setDlg = useRef(null)
  const galDlg = useRef(null)
  const sndDlg = useRef(null)
  const remDlg = useRef(null) // the Reminders, Pins and Reading sheets (their bars under Sounds open them)
  const pinDlg = useRef(null)
  const jadeDlg = useRef(null) // Talk to Jade (its dock button, the owner's)
  const readDlg = useRef(null)
  const newsDlg = useRef(null) // the News modal (its header icon)
  const ghDlg = useRef(null) // the GitHub list (its header icon)
  const focusDlg = useRef(null) // the Focus sheet (its header icon, Ambient's chip)
  const inboxDlg = useRef(null) // the notifications inbox (app/notify.js)
  const quickDlg = useRef(null) // Quick actions, the ⌘K palette (app/quick.js)
  const weather = useRef(null) // the Weather card's { openDetail } (Quick actions opens its details)
  const bellRef = useRef(null) // its bell: the inbox hangs under it from sm
  const agentsDlg = useRef(null) // the agents' inbox (app/agents.js), and its 🤖
  const agentsRef = useRef(null)
  // cloud sync holds incoming changes while Settings or Sounds is open (nothing moves under the cursor): it reads
  // .current, so this hands it whichever of the two is open
  const [syncHold] = useState(() => ({ get current() { return [setDlg.current, sndDlg.current].find((d) => d?.open) ?? setDlg.current } }))
  const [wx, setWx] = useState() // the Weather card's /api/weather data: undefined = loading, null = failed
  const [cloudLoc, setCloudLoc] = useState(null) // a weather location picked on another device (cloud sync)
  // sounds play in this page (set below, once useSounds has run): the live sync stream stays open with the tab hidden
  // then, so a mix changed on another device reaches a phone playing them with its screen off
  const soundsOn = useRef(false)
  // the notification hub listens on sync's live stream (one connection per device); set once useNotify has run below
  const notifyLive = useRef(() => {})
  const habitsLive = useRef(() => {}) // the Habits card too ('habits', and 'hello' after a reconnect)
  const pinsLive = useRef(() => {}) // and Pins ('pins', and 'hello')
  const remindersLive = useRef(() => {}) // and Reminders ('reminders', 'hello')
  const focusLive = useRef(() => {}) // and Focus ('focus': another device or the server's phase change; 'hello')
  const newsLive = useRef(() => {}) // and News ('news': a story read / an edition opened on another device; 'hello')
  const ghLive = useRef(() => {}) // and GitHub ('github', the same; 'hello')
  const remote = useRef(() => {}) // the owner's assistant asking for the music ('remote'): set below, next to Quick actions' list
  // owner-only cloud sync (app/cloud.js): it saves remote changes to localStorage, this puts them on screen
  const cloud = useCloudSync((keys) => {
    if (keys.some((k) => k.startsWith('settings.'))) {
      // colors cross-fade instead of jumping (html[data-fade] in globals.css)
      const html = document.documentElement
      html.dataset.fade = ''
      setTimeout(() => delete html.dataset.fade, 800)
      let raw
      try {
        raw = localStorage.getItem(SETTINGS_KEY)
      } catch {}
      setSettings(parseSettings(raw))
    }
    if (keys.includes('scene') && set.onLoad === 'keep') setScene(load('scene', 'london'))
    if (keys.includes('location')) setCloudLoc(load('location', null))
  }, syncHold, soundsOn, (kind) => (kind !== 'habits' && kind !== 'pins' && kind !== 'reminders' && kind !== 'focus' && kind !== 'news' && kind !== 'github' && notifyLive.current(kind), kind !== 'notify' && habitsLive.current(kind), pinsLive.current(kind), kind !== 'notify' && remindersLive.current(kind), focusLive.current(kind), newsLive.current(kind), ghLive.current(kind)), (ev) => remote.current(ev))
  // Scene weather: the wanted variant (null = Live, still waiting for the weather), and the one actually shown.
  // A variant that failed to load falls back to the signature files for that scene.
  // ponytail: failures are remembered until reload, so variants uploaded later show up after a refresh
  const [badVariants, setBadVariants] = useState(() => new Set())
  const wantMode = set.weather !== 'live' ? set.weather : wx === undefined ? null : sceneWeather(wx?.code)
  const mode = wantMode && badVariants.has(`${wantMode}/${scene}`) ? 'signature' : wantMode
  // Day / night: DAY_SCENES play their day/ files from sunrise to sunset (checked on every 1 s clock tick, so the
  // switch is on time); a missing day file falls back to the night one the same way. A new base = a new variant for
  // SceneCanvas, so it cross-fades at the same playback time.
  const wantDay = !!now && DAY_SCENES.includes(scene) && isDaytime(wx, now)
  const variant = mode && dayVariant(mode, scene, wantDay, badVariants)
  const base = scene && variant && sceneBase(SCENES_URL, scene, variant)
  const [sceneDown, setSceneDown] = useState(false) // signature files missing / host down -> night sky fallback
  useEffect(() => void setSceneDown(false), [base])
  const onSceneFail = (m) => (m === 'signature' ? setSceneDown(true) : setBadVariants((b) => new Set(b).add(`${m}/${scene}`)))

  useEffect(() => {
    let raw
    try {
      raw = localStorage.getItem(SETTINGS_KEY)
    } catch {}
    const st = parseSettings(raw)
    setSettings(st)
    const s = load('scene', 'london')
    // On load: Random picks a new scene each visit without overwriting the saved one
    setScene(st.onLoad === 'random' ? randomScene(s) : SCENES.includes(s) ? s : 'london')
    const mq = matchMedia('(prefers-reduced-motion: reduce)')
    const onMq = () => setSysReduced(mq.matches)
    onMq()
    mq.addEventListener('change', onMq)
    // right away (not after the re-render), so mount-time animations below already see it
    document.documentElement.dataset.motion = st.motion === 'reduce' || mq.matches ? 'reduce' : ''
    // the page's time: on the minute (everything it shows is minutes: the clocks, "5m", the greeting, day or night), so
    // the whole page isn't drawn again every second for a clock that changes once a minute. Back on screen (a timer
    // held back in a hidden tab, a laptop waking): at once
    let t = 0
    const tick = () => {
      clearTimeout(t)
      setNow(new Date())
      t = setTimeout(tick, 60_000 - (Date.now() % 60_000) + 50)
    }
    tick()
    const wake = () => document.visibilityState === 'visible' && tick()
    document.addEventListener('visibilitychange', wake)
    // (not while a dialog is open: Esc closes just that, as its ✕ or a tap outside it does, and Ambient stays)
    const onKey = (e) => e.key === 'Escape' && !lockRef.current && !document.querySelector('dialog[open]') && leaveAmbient()
    addEventListener('keydown', onKey)
    return () => {
      clearTimeout(t)
      document.removeEventListener('visibilitychange', wake)
      removeEventListener('keydown', onKey)
      mq.removeEventListener('change', onMq)
    }
  }, [])

  // one reduced-motion switch for everything: CSS ([data-motion] rule in globals.css), motionOff(), Prefs
  useEffect(() => {
    if (!settings) return
    document.documentElement.dataset.motion = reduced ? 'reduce' : ''
    const v = videoRef.current
    if (v) reduced ? v.pause() : v.play().catch(() => {})
  }, [settings, reduced])

  // Ambient's clock (lib/ambient.js). Every input counts as someone being here; every second ambientTick() decides
  // whether Ambient comes on by itself (Settings > Ambient after: never while locked, a dialog or the location dropdown
  // is open, or text is typed in a field) and whether the bar and the dock fade (not while the mouse rests on one of them
  // or the keyboard is in it). It never locks: only the 🔒 button / L do (the soft lock below).
  // An input while calm only brings them back (ambientWake): it's swallowed, so it doesn't also act.
  const afterRef = useRef(0)
  afterRef.current = set.idle
  useEffect(() => {
    lastInput.current = Date.now()
    const busy = () => {
      const a = document.activeElement
      return Boolean(document.querySelector('dialog[open], [role="combobox"][aria-expanded="true"]') || (a?.matches('input[type="text"], input[type="search"], textarea') && a.value))
    }
    const input = (e) => {
      if (e.type === 'pointermove' && !e.movementX && !e.movementY) return // synthetic moves from layout changes
      if (e.type === 'keydown' && QUIET_KEYS.has(e.key)) return // Alt+Tab & co. to another window don't count
      lastInput.current = Date.now()
      const next = ambientWake({ ...ambRef.current, locked: lockRef.current })
      if (!next) return
      setAmb(next)
      // the waking key doesn't also act: not on our own listeners (Esc / H would leave Ambient, L would lock)
      if (e.type === 'keydown') e.preventDefault(), e.stopPropagation()
      // swallow the click that ends this tap/press, so it doesn't land on the bar or the dock that just came back, or on
      // the bare scene (which would leave Ambient)
      if (e.type === 'pointerdown' || e.type === 'touchstart') eatNextClick(window, { from: e })
    }
    const events = ['pointermove', 'pointerdown', 'keydown', 'touchstart', 'wheel']
    events.forEach((n) => addEventListener(n, input, { capture: true, passive: n !== 'keydown' }))
    const t = setInterval(() => {
      // a hidden page (another tab, a locked phone still playing music) has no Ambient to show: no work, no render
      if (document.visibilityState !== 'visible') return
      if (lockRef.current) lastInput.current = Date.now() // locked time isn't time away: the lock has its own screen
      const a = document.activeElement
      const held = barHover.current || Boolean([barRef, dockRef].some((r) => r.current?.contains(a)) && a.matches(':focus-visible'))
      setAmb(ambientTick({ ...ambRef.current, locked: lockRef.current, busy: busy(), held, since: Date.now() - lastInput.current, after: afterRef.current }))
    }, 1000)
    return () => {
      clearInterval(t)
      events.forEach((n) => removeEventListener(n, input, { capture: true }))
    }
  }, [])

  // theme = the three @theme color variables, overridden on <html>
  useEffect(() => {
    if (!settings) return
    const [a, b, c] = themeColors(settings)
    const st = document.documentElement.style
    st.setProperty('--color-lofi-primary', a)
    st.setProperty('--color-lofi-secondary', b)
    st.setProperty('--color-lofi-highlight', c)
    // the tab icon too (app/icon.svg with the accent dot)
    const icon = document.querySelector('link[rel="icon"]')
    if (icon) icon.href = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="15" fill="#1a1a2e"/><circle cx="16" cy="16" r="10" fill="#2a2a4a"/><circle cx="16" cy="16" r="5" fill="${a}"/><circle cx="16" cy="16" r="1.5" fill="#1a1a2e"/></svg>`)}`
  }, [settings])

  // owner = settings sync reached the server as OWNER_USER (the same check guards the Spotify controls).
  // wasOwner: this browser has been signed in as the owner before, so a lapsed login gets a "sign in" hint
  const owner = ['synced', 'syncing', 'offline'].includes(cloud.status)
  // the owner's notifications (app/notify.js): pulled on load, when the tab shows, and when the live stream says so
  const hub = useNotify(owner, set, inboxDlg)
  // and the agents' messages (lib/agents.js): the same hub and stream, a channel of its own behind the 🤖
  const agents = useNotify(owner, set, agentsDlg, { ch: 'agents', counts: agentCounts })
  notifyLive.current = () => (hub.live(), agents.live())
  const habits = useHabits(owner, cloud.id)
  habitsLive.current = habits.live
  const pins = usePins(owner, cloud.id)
  pinsLive.current = pins.live
  // the ones with a time (app/timed.js: the owner's reminders API, through this server): they ring at their time, and a
  // sentence without one goes on the carry-over list below (its hook pulls then)
  const remPull = useRef(() => {})
  const timed = useTimed(owner, cloud.id, () => remPull.current())
  const reminders = useReminders(owner, cloud.id, timed.due, timed.on)
  remPull.current = reminders.pull
  remindersLive.current = (kind) => (reminders.live(kind), timed.live(kind))
  // the books in progress in Kavita (app/reading.js): asked on load, when the tab shows again and when its sheet opens
  const reading = useReading(owner)
  // the news agent's digest (app/news.js): asked on load, when the tab shows again, every few minutes and on 'news'
  const news = useNews(owner, cloud.id, cloud.known)
  newsLive.current = news.live
  // the same agent's GitHub list (app/github.js): the repos of the day, asked the same way (and every 15 min)
  const github = useGithub(owner, cloud.id, cloud.known)
  ghLive.current = github.live
  // the owner's focus session (app/focus.js): the server's, the same on every device; its chip follows to Ambient and
  // the lock screen while one runs. useFocus's start / pause / resume / skip / stop are the API for anything else
  const focus = useFocus(owner, cloud.id)
  focusLive.current = focus.live
  const focusOn = focusShowing(focus)
  // today's reminders, due and open: they follow to Ambient (its bar, under its clock) and the lock screen too
  const remDue = remindersShowing(reminders)
  // opening the inbox reads everything (on every device); the pop-ups go, the inbox has them
  function openInbox() {
    const d = inboxDlg.current
    if (!d || d.open) return
    hub.markAllRead()
    hub.clearToasts()
    popUnder(d, bellRef.current)
    d.showModal()
    // the popover has no close button: focus would land on the first notice's ✕ (Enter = gone), so the title takes it
    if (matchMedia('(min-width: 640px)').matches) d.querySelector('#ntf-title')?.focus()
  }
  function openAgents() {
    const d = agentsDlg.current
    if (!d || d.open) return
    agents.markAllRead()
    agents.clearToasts()
    popUnder(d, agentsRef.current)
    d.showModal()
    if (matchMedia('(min-width: 640px)').matches) d.querySelector('#agt-title')?.focus()
  }
  const inboxKey = useRef(null) // N, for the key handler below (it's set up once): only for the owner
  inboxKey.current = hub.on ? openInbox : null
  // the music card's tab: Spotify | Tavarian (the owner's), the last one picked in this browser
  const [audioTab, setAudioTab] = useState('spotify')
  useEffect(() => {
    const t = load('audioTab', 'spotify')
    if (AUDIO_TABS.some(([id]) => id === t)) setAudioTab(t)
  }, [])
  const autoPicked = useRef(false) // the page-open pick below is done (or a tab was picked by hand first)
  const pickAudio = (t) => ((autoPicked.current = true), setAudioTab(t), save('audioTab', t))
  // the Tavarian tab's home station (app/player.js) and the music volume it plays at (app/media.js)
  const player = usePlayer({ owner })
  const vol = useVolume()
  useEffect(() => void player.setVolume(vol.muted ? 0 : vol.volume), [vol.muted, vol.volume])
  // the home station (Tavarian tab, ambient bar, lock screen) is the owner's own: visitors don't see it (a visitor's
  // saved Tavarian tab shows Spotify; not saved, so the owner's pick on this browser stays)
  const tvOn = owner && !player.off && !player.revoked
  const tvPlaying = tvOn && Boolean(player.state?.song) && player.state.status === 'playing'
  const musicTab = !owner && audioTab === 'player' ? 'spotify' : audioTab
  const source = musicSource(musicTab, spotify, { listening: player.listening, song: tvOn ? player.state?.song : null, playing: tvPlaying, owner })
  // the owner's music card opens on what plays: the home station, then Spotify, else the tab picked last (lib autoTab).
  // Once per page load, when both have answered; not saved, so the last pick by hand stays the default
  useEffect(() => {
    if (autoPicked.current || !owner) return
    const tvKnown = !tvOn || !player.reachable || player.state != null
    if (!tvKnown || spotify === undefined) return
    autoPicked.current = true
    const t = autoTab({ tvPlaying, spPlaying: spOn(spotify) && Boolean(spotify.playing) })
    if (t) setAudioTab(t)
  }, [owner, tvOn, tvPlaying, player.reachable, player.state, spotify])
  // and later, while the page stays open: the station or Spotify starting to play switches to its tab (lib startedTab;
  // a song change or a short pause isn't a start). Not saved either
  const seenPlay = useRef({})
  const tvActive = tvOn && Boolean(player.state?.song) && ['playing', 'loading'].includes(player.state.status)
  // an error answer from /api/spotify says nothing about playing: keep the last known value through it
  const spLast = useRef(false)
  const spPlaying = spotify?.error ? spLast.current : (spLast.current = spOn(spotify) && Boolean(spotify.playing))
  useEffect(() => {
    const t = startedTab(seenPlay.current, { tvPlaying: tvActive, spPlaying })
    if (t && owner && autoPicked.current) setAudioTab(t)
  }, [owner, tvActive, spPlaying])
  // the bar's ☰ (owner): back to the dashboard, the Player tab, its queue open (openQueue: when it was asked for)
  const [openQueue, setOpenQueue] = useState(0)
  // (cleared once used, so a later remount of the Player tab doesn't open it unasked)
  const showQueue = () => (leaveAmbient(), pickAudio('player'), setOpenQueue(Date.now()), setTimeout(() => setOpenQueue(0), 800))
  // the owner's Spotify controls (⏯ ⏭): one for the page, so the music card, Ambient's bar, the lock screen and Quick
  // actions press the same buttons (each spins and shows Spotify's no, wherever it was pressed from)
  const spCtl = useSpotifyControl(applySpotify)
  const mini = { source, sp: spotify, owner, spCtl, player, onQueue: owner ? showQueue : undefined }
  const [wasOwner, setWasOwner] = useState(false)
  useEffect(() => {
    if (owner) save('owner', true)
    setWasOwner(owner || load('owner', false) === true)
  }, [owner])
  // the owner's skeletons (the bell, Habits) on the next visit's first paint: only for the owner (lib/skeleton.js)
  useEffect(() => {
    if (cloud.sure) rememberShape({ owner }) // (a failed first sync doesn't count as "not the owner")
  }, [cloud.sure, owner])

  function lock() {
    ;[setDlg.current, galDlg.current, sndDlg.current, inboxDlg.current, agentsDlg.current, quickDlg.current].forEach((d) => d?.open && d.close()) // nothing left open behind the lock
    document.activeElement?.blur()
    setSoftLock(true)
  }
  function unlock() {
    // swallow the click that may follow the hold, so it doesn't land on a card (or the bar) that just reappeared
    eatNextClick(window)
    lastInput.current = Date.now()
    barHover.current = false // (the bar / dock went away under the mouse when 🔒 locked: no pointerleave came)
    if (ambRef.current.ambient) setAmb({ ambient: 'hand', calm: false }) // back to Ambient, bar showing, as before
    setSoftLock(false)
  }
  // Ambient by hand: the dock's ⛰ or H. Left by the dock's 👁 Show panels, Esc, H or a tap on the bare scene
  function enterAmbient() {
    lastInput.current = Date.now()
    barHover.current = false
    setAmb({ ambient: 'hand', calm: false })
  }
  function leaveAmbient() {
    barHover.current = false
    setAmb(AMB_OFF)
  }
  // what's on screen: the dashboard, or Ambient's bar / clock / hint, and the lock over everything (lib/ambient.js)
  const view = ambientView({ ...amb, locked: softLock, idleShow: set.idleShow })
  // where notifications show right now (lib/notify.js): pop-ups + the bell on the dashboard, a chip on Ambient's bar,
  // a line when it fades (screensaver), a stack on the lock screen
  const places = notifyPlaces(view, { locked: softLock, set })
  const tNow = +(now ?? 0)
  // (Ambient and the lock screen show the services' unread and the agents' unread needs-you / failed, as one list: each
  // channel's own read state picks its unread first; ids are shared, so newest first across both)
  const unreadAll = [
    ...(hub.on ? hub.items.filter((i) => i.id > hub.read) : []),
    ...(agents.on ? agents.items.filter((i) => i.id > agents.read && !i.silent) : []),
  ].sort((a, b) => b.id - a.id)
  const anyOn = hub.on || agents.on
  const chipNote = anyOn && places.chip ? ambientNote(unreadAll, 0, tNow) : null
  const saverNote = anyOn && places.saver ? ambientNote(unreadAll, 0, tNow, { saver: true }) : null
  const lockNote = anyOn && places.lock ? lockNotes(unreadAll, 0, tNow, places.lock) : null
  const openNote = (item) => (item?.kind === 'agent' ? openAgents() : openInbox())
  const dismissNote = (id) => (agents.items.some((i) => i.id === id) ? agents.dismiss(id) : hub.dismiss(id))
  const seenNotes = () => (hub.markAllRead(), agents.markAllRead())
  // the lock's Clear all: the services' inbox emptied (its own Clear all), the agents' unread on the lock dismissed
  const clearNotes = () => (hub.on && hub.clear(), unreadAll.filter((i) => agents.items.some((a) => a.id === i.id)).forEach((i) => agents.dismiss(i.id)))
  const toastsOn = anyOn && places.toasts
  useEffect(() => {
    if (!toastsOn) hub.clearToasts(), agents.clearToasts() // (what came meanwhile is on the chip / the lock / in the inbox)
  }, [toastsOn])
  // the dashboard just came back (from Ambient or the lock): it ignores the pointer for a moment, so the tap that
  // brought it back (or a second one right after) can't open a card that's only just appearing, and the page doesn't
  // scroll while it fades back in (holdScroll). The bar the same when it comes back (woken, unlocked)
  const settling = useSettling(view.dashboard, true)
  const barSettling = useSettling(view.bar === 'shown', false)
  // the dock ignores the pointer like what it came back with: the dashboard on the dashboard, the bar in Ambient
  const dockSettling = view.dockSet === 'ambient' ? barSettling : settling
  const [lift, liftMoves] = useDockLift(view.dockSet === 'ambient', barRef, dockRef)
  const full = useFullscreen()
  useEffect(() => {
    // H toggles Ambient, L locks, A opens Sounds, N the notifications (the owner's), Space three times quickly locks too
    // (not while typing, not with a dialog open, not while locked; Space also not on a focused button / link / tab /
    // slider, where it presses that control).
    // F toggles full screen by the same rules, but on the lock screen too (lib/fullscreen.js: never an unlock).
    // ⌘K / Ctrl+K opens Quick actions (or closes it), in a text field too but not over another dialog; "/" opens it
    // outside a field (lib/quick.js isQuickKey); neither while locked
    let spaces = [] // times of the last Space presses
    const onKey = (e) => {
      const typing = Boolean(e.target.closest?.('input, textarea, select, [contenteditable="true"]'))
      const open = document.querySelector('dialog[open]')
      if (isFullscreenKey(e, { typing, dialog: Boolean(open) })) return e.preventDefault(), fullscreenApi(document).toggle()
      if (isQuickKey(e, { typing, dialog: Boolean(open), open: open === quickDlg.current, locked: lockRef.current })) return e.preventDefault(), toggleQuick()
      const k = e.key.toLowerCase()
      const space = e.code === 'Space'
      if (k !== 'h' && k !== 'l' && k !== 'a' && k !== 'n' && !space) return
      if (e.ctrlKey || e.metaKey || e.altKey || lockRef.current) return
      if (e.target.closest?.('input, textarea, select, [contenteditable="true"]') || document.querySelector('dialog[open]')) return
      if (space) {
        if (e.repeat || e.target.closest?.('button, a, [role=tab], [role=slider], summary')) return
        const now = performance.now()
        spaces = [...spaces.filter((t) => now - t < 1200), now]
        if (spaces.length < 3) return
        spaces = []
        e.preventDefault()
        return lock()
      }
      if (k === 'n') return inboxKey.current && (e.preventDefault(), inboxKey.current())
      e.preventDefault()
      if (k === 'a') return sndDlg.current?.showModal()
      k === 'l' ? lock() : ambRef.current.ambient ? leaveAmbient() : enterAmbient()
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [])

  // Sounds (app/sounds.js): the mix is a setting (saved, synced for the owner); playing or not is this page's only.
  // music: the Tavarian tab's Listen plays here, so it keeps the phone's lock screen (Spotify plays elsewhere)
  const snd = useSounds(set.sounds, { music: player.listening })
  soundsOn.current = snd.playing
  useEffect(() => void cloud.live(), [snd.playing]) // started from the lock screen with the stream shut: open it again
  const setMix = (sounds) => update({ sounds })
  const openSounds = () => sndDlg.current.open || sndDlg.current.showModal() // (the music card's Sounds row, A)
  // a bar's sheet; 'add': straight on its field (a reminder to type, a link to paste)
  const openSheet = (dlg, field) => (how) => {
    const d = dlg.current
    if (!d) return
    d.open || d.showModal()
    if (how === 'add') d.querySelector(field)?.focus()
  }
  const openReminders = openSheet(remDlg, '.rm-input')
  const openSettings = () => setDlg.current.open || setDlg.current.showModal()
  const openPins = openSheet(pinDlg, '.pn-input')
  const openReading = openSheet(readDlg)
  const openNews = openSheet(newsDlg)
  const openGithub = openSheet(ghDlg)
  const openFocus = openSheet(focusDlg)
  // Talk to Jade: the box takes the focus (type straight away; Space in the empty box holds to talk). Not on a phone:
  // its keyboard would cover the chat, so the sheet's title takes it there
  const openJade = () => {
    const d = jadeDlg.current
    if (!d) return
    d.open || d.showModal()
    const touch = matchMedia('(hover: none)').matches
    d.querySelector(touch ? '#jd-title' : '.jd-input')?.focus()
  }
  // Quick actions (app/quick.js): ⌘K / Ctrl+K, "/", the dock's 🔍. Its keys close it again
  // (the field takes the focus inside the key press or tap itself: iOS opens its keyboard only then)
  function toggleQuick() {
    const d = quickDlg.current
    if (!d || lockRef.current) return
    if (d.open) return closeDialog(d)
    d.showModal()
    d.querySelector('input')?.focus()
  }
  function update(patch) {
    const next = { ...set, ...patch }
    setSettings(next)
    save('settings', next)
    cloud.touch(Object.keys(patch).map((k) => `settings.${k}`))
  }
  function openGallery() {
    const d = galDlg.current
    if (d.open) return
    d.showModal()
    const cur = d.querySelector('[aria-current]') // start on the current scene
    cur?.focus({ preventScroll: true })
    cur?.scrollIntoView({ block: 'center' })
  }
  function pickScene(id) {
    setScene(id)
    save('scene', id)
    cloud.touch(['scene'])
    closeDialog(galDlg.current)
  }
  function reset() {
    setSettings(DEFAULTS)
    try {
      localStorage.removeItem(SETTINGS_KEY)
    } catch {}
    cloud.touch(Object.keys(DEFAULTS).map((k) => `settings.${k}`))
  }

  // a hidden tab pauses the scene
  useEffect(() => {
    if (reduced) return
    const onVis = () => {
      const v = videoRef.current
      if (!v) return
      if (document.hidden) v.pause()
      else v.play().catch(() => {})
    }
    if (document.hidden) onVis()
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [reduced])

  // what Quick actions can do (app/quick.js quickActions): handed over fresh on every render, read only while it's open
  const quick = {
    owner, ambient: Boolean(amb.ambient), enterAmbient, leaveAmbient, lock, full,
    openSettings,
    scene, openGallery, pickScene, shuffleScene: () => pickScene(randomScene(scene)),
    openInbox: hub.on ? openInbox : null,
    openAgents: agents.on ? openAgents : null,
    snd, mix: set.sounds, setMix, openSounds,
    // (spShow: the card turns to Spotify, not saved, like startedTab, so the change and any no from Spotify show there)
    music: { source, sp: spotify, spAct: spCtl.act, spShow: () => amb.ambient || setAudioTab('spotify'), player, tvOn },
    wx, openWeather: () => weather.current?.openDetail(),
    rm: reminders, tm: timed, openReminders, pn: pins, openPins, rd: reading, openReading, nw: news, openNews, gh: github, openGithub, fc: focus, openFocus,
    priv,
  }
  // the owner's assistant on the LAN (app/api/private/assistant/music): this page, if it's showing, presses its music
  // card's ⏯ / ⏭ (Quick actions' "Play" and "Next": whatever the card plays now). play / pause only when that changes
  // something
  remote.current = ({ action } = {}) => {
    if (!owner || document.visibilityState !== 'visible') return
    const acts = quickActions(quick)
    const press = (id) => acts.find((a) => a.id === id)?.run()
    const m = quick.music
    const playing =
      m.source === 'spotify' && spOn(m.sp) ? Boolean(m.sp.playing) : m.source === 'tavarian' && m.tvOn && m.player?.state?.song ? Boolean(m.player.listening) : false
    if (action === 'next') press('next')
    else if (action === 'toggle' || (action === 'play' && !playing) || (action === 'pause' && playing)) press('music')
  }

  const hour = now?.getHours()
  const [greeting, icon, iconBg] =
    hour == null
      ? ['\u00a0', '', 'from-lofi-surface to-lofi-base']
      : hour >= 5 && hour < 12
      ? ['Good morning', 'fa-sun', 'from-lofi-highlight to-lofi-primary']
      : hour >= 12 && hour < 18
        ? ['Good afternoon', 'fa-cloud-sun', 'from-lofi-primary to-lofi-secondary']
        : ['Good evening', 'fa-moon', 'from-lofi-base to-lofi-surface border border-white/10']

  return (
    <Prefs value={{ ...set, reduced }}>
    <SteamData value={steam}>
      {/* Night sky: shows while the scene loads, and stays as the fallback if it can't load */}
      <NightSky />
      {/* Full-screen animated scene (decorative) */}
      {base && !sceneDown && (
        <SceneCanvas key={scene} base={base} mode={variant} videoRef={videoRef} reduced={reduced} onFail={onSceneFail} />
      )}
      <div
        className={`fixed top-0 left-0 w-full h-lvh pointer-events-none transition-opacity duration-500 ${view.dim ? '' : 'opacity-0'}`}
        style={{ background: dimOverlay(set.dim) }}
      />

      <div
        className={`relative z-10 max-w-7xl 2xl:max-w-[1720px] mx-auto px-4 sm:px-6 lg:px-8 pt-8 pb-44 2xl:pb-8 min-h-screen flex flex-col transition-[opacity,filter,visibility] duration-700 ${view.dashboard ? '' : 'opacity-0 invisible'} ${view.blur ? 'blur-md' : ''} ${settling ? 'pointer-events-none' : ''}`}
      >
        {/* phones and small tablets: greeting, then clock | scene, the owner's icons, the bell on one row (under 640 px the
            icons get a row of their own). From 900 px: all one row (narrower, the four icons squeeze the greeting) */}
        <header className="flex flex-col min-[900px]:flex-row justify-between items-stretch min-[900px]:items-center gap-4 mb-8 glass-panel rounded-2xl p-4 sm:p-6">
          <div className="flex items-center gap-4 min-w-0">
            <div className={`w-12 h-12 shrink-0 rounded-full bg-linear-to-tr ${iconBg} ${icon ? '' : 'sk-pulse'} flex items-center justify-center text-xl shadow-lg`}>
              {icon && <i className={`fa-solid ${icon} text-white`} aria-hidden="true" />}
            </div>
            {/* (the hour is the browser's: a stand-in until the page runs) */}
            <h1 className="text-2xl font-semibold tracking-tight text-white">{hour == null ? <Bone w="9.5ch" /> : greeting}</h1>
          </div>
          <div className="flex max-sm:flex-wrap items-center gap-2 min-[900px]:gap-4 shrink-0">
            <ScenePicker
              className="order-2 min-[900px]:order-none ml-auto min-[900px]:ml-0"
              set={set}
              update={update}
              scene={{ id: scene, base, down: sceneDown, want: wantMode, mode, from: wx?.name, desc: wx?.desc, wantDay, day: variant?.startsWith('day/') }}
              onGallery={openGallery}
            />
            {/* ⚙️ Settings (everyone's), the owner's Pins, Reading (only while a book is in progress), News and GitHub (everyone's), then the bell:
                one tight group (the owner's stand-ins while they may be on the way). Reminders have no icon here: their
                pop-up / pill bottom left, Ambient's chip and ⌘K open them. Phones: a row of its own under the clock, the
                icons sharing its width (four don't fit beside it), allowed to go a little under 44 px so seven fit a 360 px phone
                without pushing the page sideways. Talk to Jade is on the dock */}
            <div className="order-3 min-[900px]:order-none flex items-center gap-2 max-sm:gap-1.5 empty:hidden max-sm:basis-full max-sm:[&>*]:flex-1 max-sm:[&>*]:min-w-0 max-sm:[&>*]:w-auto">
              <HeadIcon label="Settings" fa="fa-gear" onOpen={openSettings} />
              <PinsIcon pn={pins} wait={!cloud.known || (owner && pins.pending)} force={owner} onOpen={openPins} />
              <ReadingIcon rd={reading} wait={!cloud.known || (owner && reading.pending)} force={owner} onOpen={openReading} />
              <NewsIcon nw={news} wait={!cloud.known || news.pending} force onOpen={openNews} />
              <GithubIcon gh={github} wait={!cloud.known || github.pending} force onOpen={openGithub} />
              {agents.on && <AgentsIcon ref={agentsRef} hub={agents} onOpen={openAgents} />}
              {hub.on ? (
                <Bell ref={bellRef} unread={hub.unread} onOpen={openInbox} />
              ) : (
                // the bell's place while it's not known yet whether this is the owner (the owner's browser only), or
                // the owner's inbox is on its way
                (!cloud.known || (owner && !hub.tried)) && <span aria-hidden="true" className={`sk-owner ${owner ? 'sk-force' : ''} w-11 h-11 shrink-0 rounded-xl bg-lofi-base/50 border border-white/5 sk-pulse`} />
              )}
            </div>
            <div className="order-1 min-[900px]:order-none shrink-0 text-left min-[900px]:text-right">
            <div className="text-3xl font-mono font-bold text-white neon-text">
              {now ? <Clock now={now} clock={set.clock} /> : <Bone w="5ch" />}
            </div>
            <div className="text-xs text-lofi-muted uppercase tracking-widest">
              {now?.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) ?? <Bone w="11ch" />}
            </div>
            </div>
          </div>
        </header>

        {/* Each block is mounted once (the music never restarts) and placed by the grid:
            phones: one column, Steam · Music · Sounds · Weather · Hub · Habits (owner) · Services
            lg (laptops): two columns, Steam + Music + Sounds + Weather on the left, Hub + Habits +
              Services on the right
              (the Hub + Weather wrapper is display: contents there, so each one is its own grid item)
            2xl (≥1536 px, e.g. 1920×1080): three columns, Steam + Music | Services | Hub + Weather, so nothing scrolls;
              the side columns stay put (sticky) while a long app group scrolls the middle */}
        <main className="grow grid grid-cols-1 lg:grid-cols-12 lg:grid-rows-[auto_auto_1fr] 2xl:grid-rows-1 gap-6 lg:items-start">
          <div className="lg:col-span-4 lg:col-start-1 lg:row-start-1 lg:row-span-2 2xl:col-span-3 2xl:row-span-1 2xl:sticky 2xl:top-8 flex flex-col gap-6">
            <SteamCard d={steam} />
            <Music spotify={spotify} spCtl={spCtl} owner={owner} wasOwner={wasOwner} tab={musicTab} pick={pickAudio} player={player} vol={vol} openQueue={openQueue} />
            {/* (the owner's Reminders, Pins and Reading: icons by the header's bell) */}
            <SoundsCard snd={snd} mix={set.sounds} onOpen={openSounds} />
          </div>
          <div className="flex flex-col gap-6 lg:contents 2xl:flex 2xl:col-span-3 2xl:col-start-10 2xl:row-start-1 2xl:sticky 2xl:top-8">
            <div className="max-lg:order-1 lg:col-span-8 lg:col-start-5 lg:row-start-1">
              <Hub status={status} priv={priv} privFailed={privFailed} owner={owner} />
            </div>
            <div className="lg:col-span-4 lg:col-start-1 lg:row-start-3">
              <Weather ctl={weather} status={status} setStatus={setStatus} setWx={setWx} cloudLoc={cloudLoc} onPick={() => cloud.touch(['location'])} />
            </div>
          </div>
          {/* the owner's Habits bar sits on top of the hosted apps, their width (nothing for guests) */}
          <div className="lg:col-span-8 lg:col-start-5 lg:row-start-2 lg:row-span-2 2xl:col-span-6 2xl:col-start-4 2xl:row-start-1 2xl:row-span-1 flex flex-col gap-6">
            {/* its skeleton while it may be on its way: the owner not known yet (the owner's browser), or loading */}
            <HabitsCard hb={habits} pn={pins} wait={!cloud.known || (owner && habits.pending)} force={owner} />
            <Services priv={priv} privFailed={privFailed} />
          </div>
        </main>
      </div>

      {softLock && (
        <LockScreen onUnlock={unlock} set={set} update={update} full={full} screen={<ClockScreen now={now} clock={set.clock} look={lockLook(set)} wx={wx} />} notices={(remDue || (anyOn && places.lock)) && <>{remDue && <LockReminders rm={reminders} />}{anyOn && places.lock && <LockNotices notes={lockNote} now={tNow} onDismiss={dismissNote} onSeen={seenNotes} onClear={clearNotes} />}</>}>
          {(set.lockMusic !== 'hide' || snd.on || focusOn) && (
            <div className="flex flex-col items-center gap-2">
              {set.lockMusic !== 'hide' && <MiniPlayer {...mini} variant="lock" />}
              {(snd.on || focusOn) && (
                <div className="flex flex-wrap items-center justify-center gap-2">
                  {focusOn && <LockFocus fc={focus} />}
                  {snd.on && <SoundsChip snd={snd} mix={set.sounds} className="glass-panel h-9 px-3.5 rounded-full" />}
                </div>
              )}
            </div>
          )}
        </LockScreen>
      )}
      {/* Ambient: the big clock fades in when the bar fades (Settings > When the bar fades = Scene + clock), and out
          when it comes back; "move to wake" once when Ambient came on by itself */}
      {view.clock !== 'none' && (
        <ClockScreen
          now={now}
          clock={set.clock}
          look={AMBIENT_LOOK}
          shown={view.clock === 'shown'}
          note={<>{places.saver === 'clock' && saverNote && <SaverNote note={saverNote} now={tNow} />}<RemindersLine rm={reminders} /></>}
        />
      )}
      {places.saver === 'pill' && saverNote && <SaverNote pill note={saverNote} now={tNow} />}
      {view.hint && <WakeHint />}
      {/* a tap on the bare scene (under the bar and the dock, not on them) goes back to the dashboard, only while the bar
          shows: the tap that brings the bar back is swallowed (and the bar's guard holds a quick second one) */}
      {view.catcher && <div className={`fixed inset-0 z-[15] ${barSettling ? 'pointer-events-none' : ''}`} onClick={leaveAmbient} aria-hidden="true" />}
      {view.bar !== 'none' && (
        <AmbientBar now={now} wx={wx} priv={priv} mini={mini} sounds={snd.on && <SoundsChip snd={snd} mix={set.sounds} />} notice={chipNote && <AmbientChip note={chipNote} onOpen={() => openNote(chipNote.item)} />} reminders={remDue && <RemindersChip rm={reminders} onOpen={openReminders} />} focus={focusOn && <FocusChip fc={focus} onOpen={openFocus} />} calm={view.bar === 'faded'} settling={barSettling} barRef={barRef} hover={barHover} />
      )}
      {/* The dock, bottom right. On the dashboard: the owner's 🎙 Talk to Jade and ⏱ Focus, ⛰ Ambient, 🔒 Lock (⚙️ Settings sits by the
          header's bell, ⌘K / / open Quick actions, F is full screen). In Ambient (the
          dashboard is hidden, so this is the way back, with Esc / H / the bare scene): 👁 Show panels, 🔒 Lock and ⛶, fading and coming back
          with the bar (lib/ambient.js), raised above the bar where the two would meet (a phone). Its own key per set:
          it fades in afresh when the set changes */}
      {view.dock !== 'none' && (
        <Dock key={view.dockSet} calm={view.dock === 'faded'} settling={dockSettling} lift={lift} liftMoves={liftMoves} dockRef={dockRef} hover={view.dockSet === 'ambient' ? barHover : null}>
          {view.dockSet === 'dashboard' ? (
            <>
              {/* the owner's Talk to Jade and Focus on top, over ⛰ (Focus's ring while a session runs; nothing for guests) */}
              <JadeIcon owner={owner} wait={!cloud.known} onOpen={openJade} />
              <FocusIcon fc={focus} wait={!cloud.known || (owner && focus.pending)} force={owner} onOpen={openFocus} />
              <DockButton icon="fa-mountain-sun" label="Ambient (H)" title="Ambient: the scene, with music at hand (H)" onClick={enterAmbient} />
              <DockButton icon="fa-lock" label="Lock screen (swipe to unlock)" title="Lock screen (L)" onClick={lock} />
            </>
          ) : (
            <>
              <DockButton icon="fa-eye" label="Show panels" title="Show panels (Esc)" onClick={leaveAmbient} />
              <DockButton icon="fa-lock" label="Lock screen (swipe to unlock)" title="Lock screen (L)" onClick={lock} />
            </>
          )}
        </Dock>
      )}
      <Settings dlg={setDlg} set={set} update={update} reset={reset} sync={cloud.status} notify={hub.on} />
      <SoundsPanel dlg={sndDlg} snd={snd} mix={set.sounds} setMix={setMix} now={now} synced={owner} />
      <RemindersSheet rm={reminders} dlg={remDlg} pn={pins} tm={timed} />
      <PinsSheet pn={pins} dlg={pinDlg} />
      <JadeSheet dlg={jadeDlg} />
      {/* (pins onto a habit or a reminder: one picker, over whichever sheet opened it) */}
      <LinkPicker pn={pins} />
      <ReadingSheet rd={reading} dlg={readDlg} />
      <NewsModal nw={news} pn={pins} dlg={newsDlg} />
      <GithubModal gh={github} pn={pins} dlg={ghDlg} />
      <FocusSheet fc={focus} dlg={focusDlg} />
      <Gallery dlg={galDlg} scene={scene} variant={wantMode} onPick={pickScene} />
      <QuickPalette dlg={quickDlg} ctx={quick} />
      <Inbox dlg={inboxDlg} anchor={bellRef} hub={hub} now={tNow || null} />
      <AgentsInbox dlg={agentsDlg} anchor={agentsRef} hub={agents} now={tNow || null} />
      {toastsOn && <Toasts hubs={[{ hub, onOpen: openInbox }, { hub: agents, onOpen: openAgents }]} now={tNow || null} />}
      {/* the owner's open reminders from 06:00, floating over the dashboard until each is held done (app/reminders.js) */}
      <RemindersPopup rm={reminders} hidden={!view.dashboard} pn={pins} tm={timed} onAll={openReminders} />
    </SteamData>
    </Prefs>
  )
}

// true for WAKE_GUARD_MS after `shown` turns on (the dashboard or Ambient's bar coming back), so the tap that brought it
// back, or a quick second one, can't press what's only just appearing. hold: no scrolling while it fades in either
function useSettling(shown, hold) {
  const was = useRef(shown)
  const [settling, setSettling] = useState(false)
  useLayoutEffect(() => {
    const back = !was.current && shown
    was.current = shown
    setSettling(back)
    if (!back) return
    const t = setTimeout(() => setSettling(false), WAKE_GUARD_MS)
    const letGo = hold ? holdScroll(window) : null
    return () => (clearTimeout(t), letGo?.())
  }, [shown])
  return settling
}

// '21:05', or '9:05' + a small 'PM'. tick: the colon breathes (the big clock on the lock screen / in Ambient)
function Clock({ now, clock, tick }) {
  if (!now) return '--:--'
  const { time, ampm } = clockParts(now, clock)
  const [h, m] = time.split(':')
  return (
    <>
      {tick ? (
        <>
          {h}
          <span className="motion-safe:animate-colon">:</span>
          {m}
        </>
      ) : (
        time
      )}
      {ampm && <span className="text-[0.45em] ml-1 align-[0.15em]">{ampm}</span>}
    </>
  )
}

// The floating buttons, bottom right (the dashboard's ⏱ / ⛰ / 🔒, Ambient's 👁 / 🔒). calm: faded out with Ambient's
// bar (and inert: no Tab into invisible buttons), mounted still so it fades back in; settling: just came back, it ignores
// the pointer for a moment; lift: px to rise above Ambient's bar (useDockLift), liftMoves: a change of it glides (not
// the first one: the dock opens where it belongs). hover: Ambient's "the mouse rests on the
// bar" ref, so resting on the dock keeps both (null on the dashboard, where nothing fades)
function Dock({ calm, settling, lift, liftMoves, dockRef, hover, children }) {
  return (
    <nav
      ref={dockRef}
      inert={calm}
      aria-label="Dock"
      onPointerEnter={(e) => hover && e.pointerType !== 'touch' && (hover.current = true)}
      onPointerLeave={() => hover && (hover.current = false)}
      style={lift ? { transform: `translateY(-${lift}px)` } : undefined}
      className={`fixed z-20 right-4 sm:right-6 bottom-[max(1rem,env(safe-area-inset-bottom))] flex flex-col gap-2 ${liftMoves ? 'transition-[opacity,transform]' : 'transition-opacity'} duration-700 ${calm ? 'opacity-0 pointer-events-none' : 'motion-safe:animate-[fade-in_0.4s_ease-out]'} ${settling ? 'pointer-events-none' : ''}`}
    >
      {children}
    </nav>
  )
}

// In Ambient (on): how far the dock rises so it doesn't sit on the bar (lib/ambient.js dockLift), measured again when
// the bar changes size (a title, the sounds chip coming and going) or the window does. 0 on the dashboard.
// -> [lift, moves]: moves turns on a frame after the first lift is on screen, so only later changes glide (measuring
// reads the layout, which fixes the dock's style without the lift: a transition on transform would slide it up then)
// (offset* are the layout boxes, without transforms: the bar's entrance animation and the dock's own rise don't count;
// both are position: fixed, so they're viewport coordinates)
const layoutBox = (el) => ({ left: el.offsetLeft, top: el.offsetTop, right: el.offsetLeft + el.offsetWidth, bottom: el.offsetTop + el.offsetHeight })
function useDockLift(on, barRef, dockRef) {
  const [lift, setLift] = useState(0)
  const [moves, setMoves] = useState(false)
  useLayoutEffect(() => {
    setMoves(false)
    if (!on) return setLift(0)
    const bar = barRef.current, dock = dockRef.current
    if (!bar || !dock) return
    const measure = () => setLift(dockLift(layoutBox(bar), layoutBox(dock)))
    measure()
    const raf = requestAnimationFrame(() => setMoves(true))
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    ro?.observe(bar)
    addEventListener('resize', measure)
    return () => (cancelAnimationFrame(raf), ro?.disconnect(), removeEventListener('resize', measure))
  }, [on])
  return [lift, moves]
}

// Full screen (lib/fullscreen.js): ok = this browser can (no button otherwise: an iPhone), on = the page is full screen
// now (followed through the change events, so the browser's own Esc / ✕ shows too), toggle() from a click or F.
// Going full screen only resizes the page: Ambient's clock counts real input, never a resize (the synthetic pointer moves
// a layout change makes are ignored), so it doesn't wake a calm bar or keep Ambient from coming on.
function useFullscreen() {
  const [st, setSt] = useState({ ok: false, on: false })
  useEffect(() => {
    const api = fullscreenApi(document)
    const sync = () => setSt({ ok: api.supported, on: api.active() })
    sync()
    FULLSCREEN_EVENTS.forEach((n) => document.addEventListener(n, sync))
    return () => FULLSCREEN_EVENTS.forEach((n) => document.removeEventListener(n, sync))
  }, [])
  return { ...st, toggle: () => fullscreenApi(document).toggle() }
}
// ⛶ / its way back, for the lock screen's corner (the dock has none: F)
const fullButton = (full) => ({
  icon: full.on ? 'fa-compress' : 'fa-expand',
  label: full.on ? 'Exit full screen (F)' : 'Full screen (F)',
  onClick: full.toggle,
})

// one of the dock's buttons
function DockButton({ icon, label, title = label, onClick }) {
  return (
    <button
      onClick={onClick}
      aria-label={label}
      title={title}
      className="glass-panel w-11 h-11 rounded-full flex items-center justify-center text-lofi-text hover:text-lofi-primary hover:scale-105 transition"
    >
      <i className={`fa-solid ${icon} text-sm`} aria-hidden="true" />
    </button>
  )
}

// The clock screen behind Lock and Ambient: blur, then overlay over the scene, then the clock and the date.
// The lock has its own look (Settings > Lock screen); Ambient's calm clock keeps the plain one (big, date, soft shade).
// Decorative: the header clock is the accessible one.
const lockLook = (s) => ({ clock: s.lockClock, date: s.lockDate, overlay: s.lockOverlay, blur: s.lockBlur, weather: s.lockWeather })
const AMBIENT_LOOK = { clock: 'big', date: true, overlay: 'soft', blur: 0, weather: false }
// look.blur: px. Re-blurs the moving scene every frame: GPU work, so 0 (off) by default.
// shown: Ambient keeps it mounted while the bar is there, faded out, so it can fade out and back in (mounting, or
// shown again, it fades in: the animation; hidden, it fades out: the transition)
function ClockScreen({ now, clock, look, wx, shown = true, note }) {
  const { unit } = useContext(Prefs)
  const blur = look.blur > 0 ? look.blur : 0
  const weather = look.weather && wx?.temp != null
  return (
    <div className={`fixed inset-0 z-20 pointer-events-none select-none transition-opacity duration-700 ${shown ? 'motion-safe:animate-[fade-in_1.2s_ease-out]' : 'opacity-0'}`} aria-hidden="true">
      {blur > 0 && <div className="absolute inset-0" style={{ backdropFilter: `blur(${blur}px)`, WebkitBackdropFilter: `blur(${blur}px)` }} />}
      {look.overlay !== 'off' && <div className={`absolute inset-0 lock-overlay-${look.overlay}`} />}
      {(look.clock !== 'off' || weather) && (
        <div className="idle-clock relative h-full flex flex-col items-center justify-center px-4 text-center">
          {look.clock !== 'off' && (
            <div className={`font-mono font-bold text-white leading-none whitespace-nowrap ${look.clock === 'small' ? 'text-5xl sm:text-6xl' : 'text-7xl sm:text-9xl short:text-7xl'}`}>
              <Clock now={now} clock={clock} tick />
            </div>
          )}
          {look.clock !== 'off' && look.date && (
            <div className="mt-4 sm:mt-6 font-mono font-bold text-xs sm:text-base uppercase tracking-[0.3em] text-white/90">
              {now?.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}
            </div>
          )}
          {/* the weather, quiet: icon, temperature · sky · place (the Weather card's data) */}
          {weather && (
            <div className="mt-3 sm:mt-4 flex items-center justify-center gap-2.5 font-mono text-sm sm:text-base text-white/90 whitespace-nowrap">
              <i className={`fa-solid ${wx.icon ?? 'fa-cloud'} ${ICON_COLOR[wx.icon] ?? 'text-white'}`} />
              <span className="font-bold">
                {toUnit(wx.temp, unit)}°<span className="text-white/60">{unit}</span>
              </span>
              {wx.desc && (
                <>
                  <span className="text-white/35">·</span>
                  <span className="text-white/75">{wx.desc}</span>
                </>
              )}
              {wx.name && (
                <>
                  <span className="max-sm:hidden text-white/35">·</span>
                  <span className="max-sm:hidden text-white/75 truncate max-w-52">{wx.name}</span>
                </>
              )}
            </div>
          )}
          {/* the screensaver's notification line (app/notify.js SaverNote) */}
          {note}
        </div>
      )}
    </div>
  )
}

// Ambient that came on by itself: a faint hint in the lock controls' spot, gone after a few seconds (so the two are easy
// to tell apart)
function WakeHint() {
  return (
    <p
      className="fixed z-30 inset-x-0 bottom-[max(2.75rem,env(safe-area-inset-bottom))] text-center font-mono text-xs text-white/70 pointer-events-none select-none opacity-0 motion-safe:animate-[hint_4s_ease-in-out]"
      aria-hidden="true"
    >
      move to wake
    </p>
  )
}

// The lock screen: the clock layer, what's playing (Lock screen › Music: bright, or dim = fades when nobody's there) and a
// breathing "swipe to unlock" at the bottom, 🎨 (its look: the only settings that change while locked) top right.
// Unlock: swipe up anywhere (mouse or finger): the screen follows, and far enough (or a quick flick) it slides away;
// a short swipe springs back, so a bump, a cat or a stray key can't unlock. Or hold Space ~1 s, or press ↑ five times: a
// small bar fills in place of the hint (letting go of Space, or 2 s without another ↑, empties it), and full, the
// screen slides away like a swipe. 🎨 (and ⛶ Full screen beside it, where the browser can) shows while the pointer is in
// the top right corner and for 3 s after a click / tap anywhere; other keys (Alt+Tab to another window) and moving the
// mouse elsewhere don't wake anything. full: Home's useFullscreen.
const REST_MS = 3000
const SPACE_MS = 1000
function LockScreen({ onUnlock, set, update, full, screen, notices, children }) {
  const [dy, setDy] = useState(0) // how far the screen is pushed up, px
  const [held, setHeld] = useState(false) // a finger / the mouse or Space is moving it: no spring transition
  const [leaving, setLeaving] = useState(false)
  const [awake, setAwake] = useState(true) // a recent click / tap
  const [over, setOver] = useState({ corner: false, music: false }) // the pointer is there
  const [look, setLook] = useState(false)
  const timer = useRef(null)
  const press = useRef(null) // the pointer that went down: { id, y, last: [y, t], moved }
  const raf = useRef(0)
  const dyRef = useRef(0)
  dyRef.current = dy
  const [hold, setHold] = useState(0) // Space / ↑ progress to unlocking, 0..1
  const holdRef = useRef(0)
  const holdTimer = useRef(null)
  const gone = useRef(false) // unlock fired: once
  const fill = (v) => {
    holdRef.current = Math.max(0, Math.min(1, v))
    setHold(holdRef.current)
    if (holdRef.current >= 1 && !gone.current) (gone.current = true), leave()
  }
  const goal = () => Math.min(260, innerHeight * 0.3) // pushed this far, it unlocks
  const rest = () => {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setAwake(false), REST_MS)
  }
  const leave = () => {
    if (motionOff()) return onUnlock()
    setLeaving(true)
    setHeld(false)
    setDy(innerHeight)
    setTimeout(onUnlock, 320)
  }
  useEffect(() => {
    rest()
    const onDown = () => (setAwake(true), rest()) // a click / tap anywhere wakes it (keys don't: Alt+Tab)
    const stop = () => (cancelAnimationFrame(raf.current), (raf.current = 0))
    const keyDown = (e) => {
      if (e.code === 'Space') {
        e.preventDefault() // no page scroll, no press on a focused button
        if (e.repeat || raf.current) return
        setAwake(true)
        clearTimeout(holdTimer.current)
        const t0 = performance.now() - holdRef.current * SPACE_MS // carries on from ↑ presses, if any
        const step = (t) => {
          fill((t - t0) / SPACE_MS)
          raf.current = holdRef.current < 1 ? requestAnimationFrame(step) : 0
        }
        raf.current = requestAnimationFrame(step)
      } else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.target.closest?.('[data-noswipe]')) {
        e.preventDefault()
        if (raf.current) return
        fill(holdRef.current + (e.key === 'ArrowUp' ? 0.2 : -0.2))
        clearTimeout(holdTimer.current)
        holdTimer.current = setTimeout(() => fill(0), 2000)
      }
    }
    const keyUp = (e) => {
      if (e.code !== 'Space' || !raf.current) return
      e.preventDefault()
      stop()
      fill(0) // let go early: the bar empties
      rest()
    }
    addEventListener('pointerdown', onDown, true)
    addEventListener('keydown', keyDown, true)
    addEventListener('keyup', keyUp, true)
    return () => {
      clearTimeout(timer.current)
      clearTimeout(holdTimer.current)
      cancelAnimationFrame(raf.current)
      removeEventListener('pointerdown', onDown, true)
      removeEventListener('keydown', keyDown, true)
      removeEventListener('keyup', keyUp, true)
    }
  }, [])
  useEffect(() => void (look ? clearTimeout(timer.current) : rest()), [look]) // the look panel keeps 🎨 there

  // swipe: only upward moves count; past 8 px it's a swipe (so a tap still presses a button)
  const down = (e) => {
    if (leaving || (e.pointerType === 'mouse' && e.button !== 0) || e.target.closest('[data-noswipe]')) return
    press.current = { id: e.pointerId, y: e.clientY, last: [e.clientY, e.timeStamp], v: 0, moved: false }
  }
  const move = (e) => {
    const p = press.current
    if (!p || p.id !== e.pointerId) return
    const d = p.y - e.clientY
    if (!p.moved) {
      if (d < 8) return
      p.moved = true
      e.currentTarget.setPointerCapture?.(e.pointerId)
      setHeld(true)
    }
    const dt = e.timeStamp - p.last[1]
    if (dt > 0) p.v = (p.last[0] - e.clientY) / dt // px / ms, upward
    p.last = [e.clientY, e.timeStamp]
    setDy(Math.max(0, d))
  }
  const up = (e) => {
    const p = press.current
    if (!p || p.id !== e.pointerId) return
    press.current = null
    if (!p.moved) return
    setHeld(false)
    const flick = p.v > 0.4 && e.timeStamp - p.last[1] < 120 && dyRef.current > 40
    dyRef.current >= goal() || flick ? leave() : setDy(0)
  }
  const cancel = () => press.current && ((press.current = null), setHeld(false), setDy(0))
  // the hint, clicked: a little lift to show which way
  const nudge = () => {
    if (motionOff() || dyRef.current) return
    setDy(36)
    setTimeout(() => setDy((v) => (v === 36 ? 0 : v)), 220)
  }

  const hover = (k, on) => (setOver((o) => ({ ...o, [k]: on })), on ? setAwake(true) : rest())
  const tools = awake || over.corner || look
  const fb = full?.ok && fullButton(full)
  const dim = set.lockMusic === 'dim' && !awake && !over.music && !dy
  const p = Math.min(1, dy / goal())
  return (
    <div
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={cancel}
      className="fixed inset-0 z-30 select-none touch-none [-webkit-touch-callout:none]"
      style={{
        transform: `translateY(${-dy}px)`,
        opacity: leaving ? 0 : 1 - p * 0.5,
        transition: held ? 'none' : 'transform 0.35s cubic-bezier(0.2, 0.8, 0.2, 1), opacity 0.35s ease-out',
      }}
    >
      {/* the clock screen (z-20: its blur and overlay cover the scene); the 🎨 corner and the bottom (music, unlock
          slider) sit above it (z-30), so the blur never blurs them */}
      {screen}
      {/* ⛶ and 🎨 top right: they come with the pointer in the corner or a click / tap; the look panel opens below them */}
      <div
        onPointerEnter={() => hover('corner', true)}
        onPointerLeave={() => hover('corner', false)}
        className="absolute z-30 top-0 right-0 pl-20 pb-20 pt-[max(1rem,env(safe-area-inset-top))] pr-4 sm:pt-6 sm:pr-6 flex items-start gap-3"
      >
        {fb && (
          // never part of a swipe: the page resizing under a press that started here mustn't read as a push up
          <button
            onClick={fb.onClick}
            aria-label={fb.label}
            title={fb.label}
            data-noswipe
            onPointerDown={(e) => e.stopPropagation()}
            className={`glass-panel w-12 h-12 rounded-full flex items-center justify-center text-lofi-text hover:text-lofi-primary transition-[opacity,translate,color] duration-500 ${tools ? 'opacity-100' : 'opacity-0 -translate-y-2 pointer-events-none'}`}
          >
            <i className={`fa-solid ${fb.icon} text-sm`} aria-hidden="true" />
          </button>
        )}
        <button
          onClick={() => setLook((v) => !v)}
          aria-label="Lock screen look"
          aria-expanded={look}
          title="Lock screen look"
          className={`glass-panel w-12 h-12 rounded-full flex items-center justify-center transition-[opacity,translate,color] duration-500 ${look ? 'text-lofi-primary' : 'text-lofi-text hover:text-lofi-primary'} ${tools ? 'opacity-100' : 'opacity-0 -translate-y-2 pointer-events-none'}`}
        >
          <i className="fa-solid fa-palette text-sm" aria-hidden="true" />
        </button>
        {look && (
          <section
            data-noswipe
            aria-label="Lock screen look"
            onKeyDown={(e) => e.key === 'Escape' && setLook(false)}
            className="glass-panel absolute right-4 sm:right-6 top-full -mt-14 rounded-3xl p-5 w-[min(28rem,calc(100vw-2rem))] max-h-[calc(100dvh-8rem)] overflow-y-auto overscroll-contain touch-auto select-text text-lofi-text motion-safe:animate-[panel-in_0.3s_cubic-bezier(0.2,0.8,0.2,1)]"
          >
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-sm font-medium text-white flex items-center gap-2">
                <i className="fa-solid fa-palette text-lofi-primary text-xs" aria-hidden="true" /> Lock screen
              </h2>
              <button
                onClick={() => setLook(false)}
                aria-label="Close"
                className="w-7 h-7 rounded-full bg-lofi-base/50 border border-white/10 flex items-center justify-center text-lofi-muted hover:text-white transition-colors"
              >
                <i className="fa-solid fa-xmark text-xs" aria-hidden="true" />
              </button>
            </div>
            <LockLook id="lock" set={set} update={update} />
          </section>
        )}
      </div>
      {/* bottom center: notifications (app/notify.js LockNotices), what's playing, then the breathing hint */}
      <div className="absolute z-30 inset-x-0 bottom-0 pb-[max(2rem,env(safe-area-inset-bottom))] flex flex-col items-center px-4">
        {/* (empty:hidden: the notifications keep their place mounted while a stack read elsewhere fades out, then
            render nothing) */}
        {/* (data-noswipe: a press that starts on a notice is never the unlock swipe: sideways clears it, a tap opens it) */}
        {notices && <div data-noswipe className="mb-3 flex flex-col items-center gap-2 empty:hidden">{notices}</div>}
        {children && (
          <div
            onPointerEnter={() => hover('music', true)}
            onPointerLeave={() => hover('music', false)}
            className={`mb-3 transition-opacity duration-700 ${dim ? 'opacity-30' : 'opacity-100'}`}
          >
            {children}
          </div>
        )}
        {hold > 0 && !leaving ? (
          // Space / ↑: the bar in the hint's place
          <div role="progressbar" aria-label="Unlocking" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(hold * 100)} className="h-8 px-4 flex items-center gap-3 font-mono text-xs tracking-[0.2em] text-white/90">
            <i className="fa-solid fa-lock-open text-[10px] text-lofi-primary" aria-hidden="true" />
            <span className="relative w-40 h-1.5 rounded-full bg-white/15 overflow-hidden">
              <span className="absolute inset-y-0 left-0 rounded-full bg-lofi-primary shadow-[0_0_10px_var(--color-lofi-primary)] transition-[width] duration-75 ease-linear" style={{ width: `${hold * 100}%` }} />
            </span>
          </div>
        ) : (
          <button
            onClick={nudge}
            aria-label="Swipe up to unlock (or hold Space, or press the up arrow five times)"
            className="h-8 px-4 flex items-center gap-2 font-mono text-xs tracking-[0.2em] text-white/80 motion-safe:animate-breathe"
            style={{ opacity: 1 - p }}
          >
            <i className="fa-solid fa-chevron-up text-[10px]" aria-hidden="true" />
            swipe to unlock
          </button>
        )}
      </div>
    </div>
  )
}

// Ambient's slim bar: music (MiniPlayer) | sounds (mute chip, while they play) | focus (its countdown, while one runs) |
// notifications (the newest unread) | weather | time | server. Segments without data are left out (the music too, while
// nothing plays or is picked); 👁 Show panels and 🔒 Lock are on the dock, bottom right.
// Phones: labels (track, place, date) drop, below 375px the equalizer too, and the server stats get their own row.
// calm: faded out (and inert: no Tab into an invisible bar), mounted still so it fades back in; settling: just came
// back, it ignores the pointer for a moment. hover: a ref Home reads, true while the mouse rests on it (it stays then)
const SEG = 'flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-4 border-l border-white/10 first:border-l-0'
const FIRST_SEG = 'flex items-center gap-1.5 sm:gap-2 pl-0.5 pr-2.5 sm:pr-4' // the music, first: no divider before it
function AmbientBar({ now, wx, priv, mini, sounds, notice, reminders, focus, calm, settling, barRef, hover }) {
  const { unit, clock } = useContext(Prefs)
  const st = priv?.stats
  const ram = pctOf(st?.mem)
  return (
    <aside
      ref={barRef}
      inert={calm}
      aria-label="Ambient bar"
      onPointerEnter={(e) => e.pointerType !== 'touch' && (hover.current = true)}
      onPointerLeave={() => (hover.current = false)}
      className={`glass-panel fixed z-20 inset-x-4 bottom-[max(1rem,env(safe-area-inset-bottom))] mx-auto w-fit max-w-[calc(100%-2rem)] rounded-3xl sm:rounded-full p-1.5 flex flex-wrap items-center justify-center gap-y-1.5 font-mono text-sm text-white transition-opacity duration-700 ${calm ? 'opacity-0 pointer-events-none' : 'motion-safe:animate-[panel-in_0.45s_cubic-bezier(0.2,0.8,0.2,1)]'} ${settling ? 'pointer-events-none' : ''}`}
    >
      {mini.source && (
        <div className={FIRST_SEG}>
          <MiniPlayer {...mini} variant="bar" />
        </div>
      )}

      {sounds && <div className={SEG}>{sounds}</div>}
      {/* the focus session's countdown (app/focus.js FocusChip): only while one runs */}
      {focus && <div className={SEG}>{focus}</div>}

      {/* the newest unread notification (app/notify.js AmbientChip): only while there is one */}
      {notice && <div className={SEG}>{notice}</div>}
      {reminders && <div className={SEG}>{reminders}</div>}

      {wx && (
        <div className={SEG} title={wx.desc}>
          <i className={`fa-solid ${wx.icon ?? 'fa-cloud'} ${ICON_COLOR[wx.icon] ?? 'text-white'}`} aria-hidden="true" />
          <span className="sr-only">{wx.desc}, </span>
          <span className="whitespace-nowrap">
            {toUnit(wx.temp, unit) ?? '--'}°<span className="text-lofi-muted">{unit}</span>
          </span>
          {wx.name && <span className="max-sm:hidden max-w-32 truncate font-sans text-xs text-lofi-muted">{wx.name}</span>}
        </div>
      )}

      <div className={SEG}>
        <span className="whitespace-nowrap">
          <Clock now={now} clock={clock} />
        </span>
        <span className="max-sm:hidden text-[10px] uppercase tracking-widest text-lofi-muted whitespace-nowrap">
          {now?.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}
        </span>
      </div>

      {/* signed in / LAN only (same data as the Server card); otherwise no segment at all */}
      {st && (
        <div className={`${SEG} text-xs max-sm:basis-full max-sm:justify-center max-sm:border-l-0 max-sm:border-t max-sm:pt-1.5`}>
          <span className="whitespace-nowrap" title="CPU">
            <i className="fa-solid fa-microchip text-lofi-primary mr-1.5" aria-hidden="true" />
            <span className="sr-only">CPU </span>
            {st.cpu ?? '--'}%
          </span>
          {st.temp != null && (
            <span className="whitespace-nowrap" title="CPU temperature">
              <i className="fa-solid fa-temperature-half text-lofi-secondary mr-1.5" aria-hidden="true" />
              <span className="sr-only">temperature </span>
              {toUnit(st.temp, unit)}°{unit}
            </span>
          )}
          {ram != null && (
            <span className="whitespace-nowrap" title="RAM">
              <i className="fa-solid fa-memory text-blue-400 mr-1.5" aria-hidden="true" />
              <span className="sr-only">RAM </span>
              {ram}%
            </span>
          )}
          {st.power && (
            <span className="whitespace-nowrap" title={powerTitle(st.power)}>
              <i className="fa-solid fa-bolt text-yellow-300 mr-1.5" aria-hidden="true" />
              <span className="sr-only">power </span>
              {st.power.watts} W
            </span>
          )}
        </div>
      )}
    </aside>
  )
}

// the audio card's tabs: [id, label, icon] (Tavarian: the owner's home station)
const AUDIO_TABS = [
  ['spotify', 'Spotify', 'fa-brands fa-spotify'],
  ['player', 'Tavarian', 'fa-solid fa-house-signal'],
]
function Music({ spotify, spCtl, owner, wasOwner, tab, pick, player, vol, openQueue }) {
  const live = { spotify: Boolean(spotify?.enabled && spotify.track && spotify.playing), player: !player.off && !player.revoked && player.state?.status === 'playing' }
  return (
    <div className="glass-panel rounded-3xl p-6 relative overflow-hidden flex flex-col h-[320px]">
      {/* Spotify | Tavarian: the picked tab is filled (Spotify in its green); a dot marks a source that's playing */}
      <div role="tablist" aria-label="Audio" className="shrink-0 flex items-center gap-1.5 mb-3 z-20">
        {AUDIO_TABS.filter(([id]) => owner || id !== 'player').map(([id, label, icon]) => {
          const on = tab === id
          const fill = id === 'spotify' ? 'bg-[#1db954] text-lofi-base font-bold' : 'bg-lofi-primary text-lofi-base font-bold'
          return (
            <button
              key={id}
              role="tab"
              id={`audio-tab-${id}`}
              aria-selected={on}
              aria-controls="audio-panel"
              onClick={() => pick(id)}
              className={`relative h-8 px-3 rounded-full flex items-center gap-1.5 text-xs font-mono transition-colors ${on ? fill : 'bg-white/5 border border-white/10 text-lofi-muted hover:text-white'}`}
            >
              <i className={`${icon} text-xs`} aria-hidden="true" />
              {label}
              {live[id] && (
                <>
                  <span className={`absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full border-2 border-lofi-base ${id === 'spotify' ? 'bg-[#1db954]' : 'bg-lofi-primary'} motion-safe:animate-pulse`} aria-hidden="true" />
                  <span className="sr-only"> (playing)</span>
                </>
              )}
            </button>
          )
        })}
      </div>

      {/* above the tabs (z-20) only while an Up next popup is open */}
      <div role="tabpanel" id="audio-panel" aria-labelledby={`audio-tab-${tab}`} className="grow min-h-0 flex flex-col z-10 has-[[role=dialog]]:z-30">
        {tab === 'spotify' && <SpotifyPanel sp={spotify} owner={owner} wasOwner={wasOwner} ctl={spCtl} />}
        {tab === 'player' && <PlayerPanel p={player} owner={owner} vol={vol} openQueue={openQueue} />}
      </div>
    </div>
  )
}

function Weather({ ctl, status, setStatus, setWx, cloudLoc, onPick }) {
  const [loc, setLoc] = useState(null)
  const [w, setW] = useState(null)
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const [res, setRes] = useState({ state: 'idle', items: [] })
  const [active, setActive] = useState(-1)
  const ctrl = useRef(null) // AbortController of the latest search
  const debounce = useRef(null)
  const box = useRef(null)
  const card = useRef(null)
  const dlg = useRef(null)
  useStillPage(dlg) // (the weather details sheet)
  const [detail, setDetail] = useState({ state: 'idle' }) // details panel: { key, state, data }
  const { unit } = useContext(Prefs)
  const wait = !w && status !== 'error' // the first answer (or a new city's) is on its way: stand-ins
  // next visit's skeleton: an AQI pill, an "Observed at" line
  const aqi = w ? w.aqi != null : null, station = w ? Boolean(w.station) : null
  useEffect(() => {
    if (aqi != null) rememberShape({ wxAqi: aqi, wxStation: station })
  }, [aqi, station])

  useEffect(() => {
    const l = load('location', null)
    const ok = l && Number.isFinite(l.lat) && Number.isFinite(l.lon) && typeof l.tz === 'string' && /^\d+$/.test(String(l.id))
    setLoc(ok ? l : DEFAULT_LOC)
  }, [])
  useEffect(() => {
    if (cloudLoc) setLoc(cloudLoc) // picked on another device; already validated and saved by the sync
  }, [cloudLoc])

  useEffect(() => {
    if (!loc) return
    let alive = true
    setW(null) // never show the previous city's numbers while/if this one fails
    const get = async () => {
      setStatus('loading')
      try {
        const r = await fetch('/api/weather?' + locQuery(loc))
        if (!r.ok) throw new Error(r.status)
        const data = await r.json()
        if (alive) {
          setW(data)
          setWx(data)
          setStatus('ok')
        }
      } catch {
        if (alive) {
          setWx(null)
          setStatus('error')
        }
      }
    }
    get()
    const t = setInterval(get, 5 * 60 * 1000)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [loc, setStatus, setWx])

  useEffect(() => {
    if (!open) return
    const onDown = (e) => box.current?.contains(e.target) || close()
    document.addEventListener('pointerdown', onDown)
    return () => document.removeEventListener('pointerdown', onDown)
  }, [open])

  function close() {
    clearTimeout(debounce.current)
    debounce.current = null
    setOpen(false)
    setActive(-1)
  }

  function search(text) {
    clearTimeout(debounce.current)
    debounce.current = null
    ctrl.current?.abort()
    const t = text.trim()
    if (t.length < 2) return close()
    const c = (ctrl.current = new AbortController())
    setOpen(true)
    setActive(-1)
    setRes({ state: 'loading', items: [] })
    fetch('/api/geo?q=' + encodeURIComponent(t), { signal: c.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((items) => ctrl.current === c && setRes({ state: items.length ? 'ok' : 'empty', items }))
      .catch(() => ctrl.current === c && !c.signal.aborted && setRes({ state: 'error', items: [] }))
  }

  function pick(place) {
    ctrl.current?.abort()
    close()
    setQ('')
    setLoc(place)
    save('location', place)
    onPick()
  }

  // lazy: fetched only when the panel opens, then served from detailCache
  function loadDetail() {
    const key = locQuery(loc).toString()
    const hit = detailCache.get(key)
    if (hit) return setDetail({ key, state: 'ok', data: hit })
    setDetail({ key, state: 'loading' })
    fetch('/api/weather/detail?' + key)
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((data) => {
        detailCache.set(key, data)
        setDetail((d) => (d.key === key ? { key, state: 'ok', data } : d))
      })
      .catch(() => setDetail((d) => (d.key === key ? { key, state: 'error' } : d)))
  }

  function openDetail() {
    if (!loc || dlg.current.open) return // also ignores clicks while the close animation runs
    dlg.current.showModal()
    loadDetail()
  }

  const closeDetail = () => closeDialog(dlg.current)
  useEffect(() => {
    ctl.current = { openDetail } // (Quick actions)
  })

  function onKeyDown(e) {
    const items = open && res.state === 'ok' ? res.items : []
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!open) return res.items.length ? setOpen(true) : search(q)
      if (items.length) setActive((a) => (e.key === 'ArrowDown' ? (a + 1) % items.length : a <= 0 ? items.length - 1 : a - 1))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      // typed since the last search -> search now; otherwise pick highlighted (or first)
      if (!debounce.current && items.length) pick(items[Math.max(active, 0)])
      else search(q)
    } else if (e.key === 'Escape' || e.key === 'Tab') {
      if (open && e.key === 'Escape') e.stopPropagation()
      close()
    }
  }

  return (
    <>
    <div
      ref={card}
      tabIndex={-1}
      // whole card opens the panel, except the search box and its dropdown, and real controls
      onClick={(e) => e.target.closest('input, button, a, [role="listbox"]') || openDetail()}
      className="group glass-panel rounded-3xl p-6 interactive-hover flex flex-col h-auto min-h-[320px] relative overflow-hidden cursor-pointer"
    >
      <div className="absolute -right-10 -top-10 w-40 h-40 bg-lofi-primary/5 rounded-full blur-2xl pointer-events-none" />

      <div ref={box} className="relative mb-5 z-20">
        <input
          type="text"
          role="combobox"
          aria-label="Search location"
          aria-expanded={open}
          aria-controls="geo-list"
          aria-autocomplete="list"
          aria-activedescendant={open && active >= 0 ? `geo-opt-${active}` : undefined}
          placeholder="Search city…"
          maxLength={80}
          value={q}
          onChange={(e) => {
            const v = e.target.value
            setQ(v)
            clearTimeout(debounce.current)
            if (v.trim().length < 2) {
              ctrl.current?.abort()
              return close()
            }
            debounce.current = setTimeout(() => search(v), 300)
          }}
          onKeyDown={onKeyDown}
          className="w-full bg-lofi-base/80 border border-white/10 rounded-xl py-2.5 pl-10 pr-20 text-white placeholder:text-lofi-muted focus:outline-none focus:border-lofi-primary/50 transition-all font-mono text-sm shadow-inner"
        />
        <i className="fa-solid fa-magnifying-glass absolute left-3.5 top-1/2 -translate-y-1/2 text-lofi-muted text-sm" aria-hidden="true" />
        <div className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center gap-2" title={`weather.wliafdew.dev: ${status}`}>
          <span className="text-[9px] font-mono text-lofi-muted hidden sm:block opacity-50">
            {{ loading: 'API ...', ok: 'API OK', error: 'API ERR' }[status]}
          </span>
          <div className={`w-2 h-2 rounded-full ${DOT[status]} ${status === 'loading' ? 'animate-pulse' : ''}`} />
        </div>
        {/* stays inside the card (fits above its content), so the card's overflow-hidden never clips it */}
        <ul
          id="geo-list"
          role="listbox"
          aria-label="Locations"
          hidden={!open}
          className="absolute left-0 right-0 top-full mt-2 max-h-64 overflow-y-auto rounded-xl border border-white/10 bg-lofi-base/95 backdrop-blur-md shadow-xl py-1 font-mono text-sm"
        >
          {res.state === 'ok' ? (
            res.items.map((r, i) => (
              <li
                key={r.id}
                id={`geo-opt-${i}`}
                role="option"
                aria-selected={i === active}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActive(i)}
                onClick={() => pick(r)}
                className={`px-3 py-2 cursor-pointer transition-colors ${i === active ? 'bg-lofi-primary/15 text-lofi-primary' : 'text-white'}`}
              >
                <div className="truncate">{r.name}</div>
                {(r.region || r.country) && (
                  <div className="text-[10px] text-lofi-muted truncate">{[r.region, r.country].filter(Boolean).join(', ')}</div>
                )}
              </li>
            ))
          ) : (
            <li role="option" aria-selected={false} aria-disabled="true" className={`px-3 py-2 text-xs ${res.state === 'error' ? 'text-red-400' : 'text-lofi-muted'}`}>
              {{ loading: 'Searching…', empty: 'No places found', error: 'Search unavailable' }[res.state]}
            </li>
          )}
        </ul>
      </div>

      <div className="flex justify-between items-start mb-4 z-10">
        <div className="min-w-0">
          <h2 className="text-xs text-lofi-text/80 mb-1 uppercase tracking-wider font-mono">Current Conditions</h2>
          <h3 className="text-xl font-medium text-white truncate max-w-[180px]" title={w?.name || loc?.name}>
            {w?.name || loc?.name || <Bone w="9ch" />}
          </h3>
        </div>
        {/* (a fixed box: the icon font arriving from the CDN would otherwise make the row 2px taller) */}
        <div className={`h-12 leading-none text-5xl ${ICON_COLOR[w?.icon] ?? 'text-white'} drop-shadow-[0_0_15px_currentColor] transition-all duration-500`}>
          <i className={`fa-solid ${w?.icon ?? 'fa-cloud'}`} aria-hidden="true" />
        </div>
      </div>

      <div className="mb-6 z-10">
        <div className="text-6xl font-light text-white mb-1 tracking-tighter leading-none">
          {toUnit(w?.temp, unit) ?? (wait ? <Bone w="1.1em" /> : '--')}
          <span className="text-2xl text-lofi-muted font-normal">°{unit}</span>
        </div>
        <div className="text-sm text-lofi-primary font-medium mt-2">
          {w?.desc ?? (status === 'error' ? 'Weather unavailable' : <><Bone w="16ch" /><span className="sr-only">Loading…</span></>)}
          {w && <span className="text-lofi-muted font-normal"> · feels like {toUnit(w.feelsLike, unit)}°</span>}
        </div>
        {wait && (
          <div className="sk-wx-station font-mono text-[10px] uppercase tracking-wider mt-1" aria-hidden="true"><Bone w="30ch" /></div>
        )}
        {w?.station && (
          <div className="font-mono text-[10px] uppercase tracking-wider text-lofi-muted mt-1">
            Observed at {w.station.name} · {new Date(w.station.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 mt-2.5">
          {w?.aqi != null ? (
            <AqiPill aqi={w.aqi} className="grow basis-48" />
          ) : wait ? (
            <div className="sk-wx-aqi @container min-w-0 grow basis-48" aria-hidden="true">
              <span className="inline-flex rounded-full border border-white/5 px-2.5 py-0.5 font-mono text-[11px]"><Bone w="13ch" /></span>
            </div>
          ) : (
            <span />
          )}
          <button
            onClick={openDetail}
            aria-haspopup="dialog"
            // padding + negative margin: a 32px+ tap target, same look
            className="py-2 -my-2 px-1 -mx-1 font-mono text-[11px] uppercase tracking-wider text-lofi-muted group-hover:text-lofi-primary hover:text-lofi-primary transition-colors"
          >
            Details <span aria-hidden="true">›</span>
          </button>
        </div>
      </div>

      {/* one compact row (the icons once the card is wide), so the side column fits a 1080p desktop without scrolling */}
      <div className="@container mt-auto z-10">
        <div className="grid grid-cols-4 gap-2 @lg:gap-3">
          <Stat fit icon="fa-cloud-rain text-lofi-secondary" label="Rain" title="Rain chance" value={w?.rainChance != null ? `${w.rainChance}%` : wait ? <Bone /> : '--'} />
          <Stat fit icon="fa-sun text-lofi-highlight" label="UV" title={w?.uv != null ? `UV index ${w.uv} (${w.uvLabel})` : 'UV index'} value={w?.uv != null ? `${w.uv} (${w.uvLabel})` : wait ? <Bone w="6ch" /> : '--'} />
          <Stat fit icon="fa-droplet text-blue-400" label="Humidity" value={w ? `${w.humidity}%` : wait ? <Bone /> : '--'} />
          <Stat fit icon="fa-wind text-gray-400" label="Wind" value={w ? `${w.wind} km/h` : wait ? <Bone w="6ch" /> : '--'} />
        </div>
      </div>
    </div>

    {/* native modal: focus trap, Esc and top layer for free. Click on the backdrop = click on <dialog> itself */}
    <dialog
      ref={dlg}
      aria-labelledby="wx-title"
      onClick={(e) => e.target === dlg.current && closeDetail()}
      onCancel={(e) => {
        e.preventDefault() // Esc: animate out first
        closeDetail()
      }}
      // the browser restores focus to the opener; a click on the card had none -> back to the card
      onClose={() => {
        delete dlg.current.dataset.closing
        card.current.contains(document.activeElement) || card.current.focus({ preventScroll: true })
      }}
      className="wx-sheet glass-panel text-lofi-text overscroll-contain"
    >
      <WeatherDetail w={w} loc={loc} detail={detail} onRetry={loadDetail} onClose={closeDetail} />
    </dialog>
    </>
  )
}

const Label = ({ icon, children }) => (
  <h3 className="flex items-center gap-2 mb-3 text-[10px] font-mono uppercase tracking-widest text-lofi-muted">
    <i className={`fa-solid ${icon} text-lofi-primary`} aria-hidden="true" />
    {children}
  </h3>
)

const weekday = (date, i) => (i ? new Date(date + 'T12:00Z').toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' }) : 'Today')

function WeatherDetail({ w, loc, detail, onRetry, onClose }) {
  const { unit } = useContext(Prefs)
  const tc = (v) => toUnit(v, unit) // °C from the API -> display unit
  const d = detail.state === 'ok' ? detail.data : null
  // header: the panel's own fresh data once loaded, the card's meanwhile
  const now = d?.now ?? w
  const span = d?.range ? Math.max(1, d.range.max - d.range.min) : 1
  const band = aqiBand(d?.air.aqi)
  return (
    <div className="p-5 sm:p-7 flex flex-col gap-6">
      {/* wx-sticky: title + close stay pinned on phones and short (landscape) screens. A direct child of the
          scrolling content (not inside <header>), so it can stick for the whole panel */}
      <div className="wx-sticky flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="text-[10px] font-mono uppercase tracking-widest text-lofi-muted mb-1 short:hidden">Weather details</p>
          <h2 id="wx-title" className="text-xl sm:text-2xl short:text-lg font-medium text-white truncate">{d?.name || w?.name || loc?.name}</h2>
        </div>
        <button
          onClick={onClose}
          aria-label="Close weather details"
          className="w-9 h-9 shrink-0 rounded-full bg-lofi-base/50 border border-white/10 flex items-center justify-center text-lofi-muted hover:text-white hover:border-lofi-primary/40 transition-colors"
        >
          <i className="fa-solid fa-xmark" aria-hidden="true" />
        </button>
      </div>
      <header>
        {/* short screens: one compact row (icon, temp, condition, AQI) instead of two big ones */}
        <div className="flex flex-col gap-3 -mt-3 short:flex-row short:flex-wrap short:items-center short:gap-x-4 short:gap-y-1">
          <div className="flex items-center gap-4 short:gap-3">
            <i className={`fa-solid ${now?.icon ?? 'fa-cloud'} text-4xl short:text-2xl ${ICON_COLOR[now?.icon] ?? 'text-white'} drop-shadow-[0_0_12px_currentColor]`} aria-hidden="true" />
            <div className="text-5xl short:text-3xl font-light text-white tracking-tighter leading-none">
              {tc(now?.temp) ?? '--'}
              <span className="text-xl short:text-base text-lofi-muted font-normal">°{unit}</span>
            </div>
            <div className="text-sm text-lofi-primary font-medium min-w-0">{now?.desc ?? ' '}</div>
          </div>
          {now?.aqi != null && <AqiPill aqi={now.aqi} className="short:grow short:basis-48" />}
        </div>
      </header>

      {!d ? (
        <div className="py-10 text-center font-mono text-xs" aria-live="polite">
          {detail.state === 'error' ? (
            <>
              <p className="text-red-400 mb-3">Details unavailable</p>
              <button onClick={onRetry} className="px-3 py-1.5 rounded-full border border-white/10 text-lofi-text hover:text-lofi-primary hover:border-lofi-primary/40 transition-colors">
                Retry
              </button>
            </>
          ) : (
            <p className="text-lofi-muted animate-pulse">Loading forecast…</p>
          )}
        </div>
      ) : (
        <>
          <section className="min-w-0">
            <div className="flex items-start justify-between gap-3">
              <Label icon="fa-clock">Next 24 hours</Label>
              <div className="flex items-center gap-3 text-[10px] font-mono text-lofi-muted" aria-hidden="true">
                <span className="flex items-center gap-1.5">
                  <span className="w-3 h-0.5 rounded-full bg-gradient-to-r from-lofi-highlight to-lofi-primary" />
                  Temp
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="w-1 h-2.5 rounded-t-sm bg-blue-400" />
                  Rain
                </span>
              </div>
            </div>
            {d.hours.length ? <HourChart hours={d.hours.map((h) => ({ ...h, temp: tc(h.temp) }))} unit={unit} /> : <p className="text-xs font-mono text-lofi-muted">No hourly data</p>}
          </section>

          <section>
            <Label icon="fa-calendar-days">7 days</Label>
            <ul className="flex flex-col">
              {d.days.map((x, i) => (
                <li key={x.date} className="grid grid-cols-[3rem_1.5rem_2.25rem_1fr_2.25rem_2.75rem] items-center gap-2 sm:gap-3 py-2 border-b border-white/5 last:border-0 font-mono text-sm">
                  <span className={i ? 'text-lofi-text' : 'text-lofi-primary font-bold'}>{weekday(x.date, i)}</span>
                  <i className={`fa-solid ${x.icon} text-center ${ICON_COLOR[x.icon] ?? 'text-white'}`} aria-hidden="true" />
                  <span className="text-right text-lofi-muted">{tc(x.min) ?? '--'}°</span>
                  <span className="relative h-1.5 rounded-full bg-lofi-base/60" aria-hidden="true">
                    {x.min != null && x.max != null && d.range && (
                      <span
                        className="absolute inset-y-0 rounded-full bg-gradient-to-r from-blue-300 via-lofi-highlight to-lofi-primary"
                        style={{ left: `${((x.min - d.range.min) / span) * 100}%`, right: `${((d.range.max - x.max) / span) * 100}%` }}
                      />
                    )}
                  </span>
                  <span className="text-white">{tc(x.max) ?? '--'}°</span>
                  <span className={`text-right text-xs ${x.rain >= 50 ? 'text-blue-300' : 'text-lofi-muted'}`}>
                    <i className="fa-solid fa-droplet text-[9px] mr-1 opacity-70" aria-hidden="true" />
                    {x.rain ?? '--'}%
                  </span>
                </li>
              ))}
            </ul>
          </section>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <section className="rounded-2xl bg-lofi-base/40 border border-white/5 p-4">
              <Label icon="fa-lungs">Air quality</Label>
              {band ? (
                <>
                  <div className="flex items-baseline gap-2">
                    <span className="text-4xl font-mono font-bold leading-none" style={{ color: band.color }}>{d.air.aqi}</span>
                    <span className="text-sm text-white">{band.label}</span>
                  </div>
                  <div className="relative mt-4 mb-1" aria-hidden="true">
                    <div className="flex h-2 rounded-full overflow-hidden gap-px">
                      {AQI_BANDS.map(([max, , color]) => <span key={max} className="flex-1" style={{ backgroundColor: color }} />)}
                    </div>
                    <span
                      className="absolute top-1/2 w-3.5 h-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_8px_rgba(0,0,0,0.6)]"
                      style={{ left: `${aqiPos(d.air.aqi)}%`, backgroundColor: band.color }}
                    />
                  </div>
                  <div className="flex justify-between text-[9px] font-mono text-lofi-muted">
                    <span>0</span>
                    <span>500</span>
                  </div>
                  <p className="text-xs text-lofi-text/90 mt-3">{band.advice}</p>
                </>
              ) : (
                <p className="text-xs font-mono text-lofi-muted">No air quality data</p>
              )}
              <dl className="grid grid-cols-3 gap-2 mt-4">
                {[['PM2.5', d.air.pm25], ['PM10', d.air.pm10], ['O₃', d.air.o3]].map(([k, v]) => (
                  <div key={k} className="rounded-xl bg-lofi-surface/50 border border-white/5 px-2.5 py-2">
                    <dt className="text-[10px] font-mono text-lofi-muted">{k}</dt>
                    <dd className="text-sm font-mono text-white">
                      {v ?? '--'}
                      <span className="block text-[9px] text-lofi-muted">µg/m³</span>
                    </dd>
                  </div>
                ))}
              </dl>
            </section>

            <section className="rounded-2xl bg-lofi-base/40 border border-white/5 p-4">
              <Label icon="fa-wind">Sun &amp; wind</Label>
              <div className="grid grid-cols-2 gap-2">
                <Tile icon="fa-sun text-lofi-highlight" k="Sunrise" v={d.sun.sunrise ?? '--'} />
                <Tile icon="fa-moon text-lofi-highlight" k="Sunset" v={d.sun.sunset ?? '--'} />
                <div className="col-span-2 flex items-center gap-3 rounded-xl bg-lofi-surface/50 border border-white/5 px-3 py-2.5">
                  <span className="w-10 h-10 shrink-0 rounded-full border border-white/10 bg-lofi-base/60 flex items-center justify-center">
                    {/* arrow points where the wind blows to (direction is where it comes from) */}
                    <i
                      className="fa-solid fa-arrow-down text-lofi-primary transition-transform"
                      style={{ transform: `rotate(${d.wind.dir ?? 0}deg)` }}
                      aria-hidden="true"
                    />
                  </span>
                  <div className="min-w-0">
                    <div className="text-[10px] font-mono uppercase tracking-wider text-lofi-muted">Wind{d.wind.compass && ` from ${d.wind.compass}`}</div>
                    <div className="text-sm font-mono text-white">
                      {d.wind.speed ?? '--'} km/h
                      <span className="text-lofi-muted text-xs"> · gusts {d.wind.gust ?? '--'}</span>
                    </div>
                  </div>
                </div>
                <Tile icon="fa-gauge text-blue-400" k="Pressure" v={d.pressure != null ? `${d.pressure} hPa` : '--'} />
                <Tile icon="fa-cloud text-gray-400" k="Cloud" v={d.cloud != null ? `${d.cloud}%` : '--'} />
              </div>
            </section>
          </div>
        </>
      )}
    </div>
  )
}

// Hourly chart geometry (px; x is in % of the width so it stretches to any container)
const CH = 150, CH_TOP = 34, CH_BOT = 88, BAR = 36
const hourLabel = (h, i) => (i ? h.t.slice(11, 16) : 'Now')

// 24 hours, no scrolling: temp curve (SVG stretched to the width), rain bars, HTML labels on the same x positions.
// Desktop labels every 3 h, phones every 6 h (max-sm:hidden), the curve and bars always show every hour.
function HourChart({ hours, unit }) {
  const [sel, setSel] = useState(null)
  const n = hours.length
  const c = chartPoints(hours, 100, CH, { top: CH_TOP, bottom: CH_BOT })
  const every = (k) => hours.map((_, i) => i).filter((i) => i % k === 0)
  // min/max first so they always win a spot, then the regular steps
  const tempWide = spread([c.iHi, c.iLo, ...every(3)], 2), tempNarrow = spread([c.iHi, c.iLo, ...every(6)], 2)
  const wet = hours.map((h, i) => i).filter((i) => hours[i].rain >= 50).sort((a, b) => hours[b].rain - hours[a].rain)
  const rainNarrow = spread(wet, 2)
  // shown on wide / narrow screens -> utility classes (both false = not rendered at all)
  const vis = (wide, narrow) => `${wide ? '' : 'sm:hidden'} ${narrow ? '' : 'max-sm:hidden'}`
  const maxRain = Math.max(0, ...hours.map((h) => h.rain ?? 0))
  const summary =
    `Next 24 hours: ${c.lo} to ${c.hi}°${unit}, warmest at ${hourLabel(hours[c.iHi], c.iHi)}, coolest at ${hourLabel(hours[c.iLo], c.iLo)}; ` +
    `rain chance up to ${maxRain}%. Arrow keys step through the hours.`
  const at = (e) => {
    const r = e.currentTarget.getBoundingClientRect()
    setSel(Math.min(n - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * n))))
  }
  const s = sel == null ? null : { h: hours[sel], p: c.pts[sel] }
  const tipX = s ? (s.p.x < 18 ? '0%' : s.p.x > 82 ? '-100%' : '-50%') : 0

  return (
    <div
      tabIndex={0}
      role="group"
      aria-roledescription="chart"
      aria-label={summary}
      onPointerDown={at}
      onPointerMove={at}
      onPointerLeave={(e) => e.pointerType === 'mouse' && setSel(null)} // touch: keep the tapped hour
      onBlur={() => setSel(null)}
      onKeyDown={(e) => {
        const k = { ArrowRight: 1, ArrowLeft: -1, Home: -n, End: n }[e.key]
        if (!k) return
        e.preventDefault()
        setSel((v) => Math.min(n - 1, Math.max(0, (v ?? (k > 0 ? -1 : n)) + k)))
      }}
      className="relative select-none touch-pan-y rounded-xl cursor-crosshair"
    >
      {/* top row: icon + time */}
      <div className="relative h-11" aria-hidden="true">
        {hours.map((h, i) =>
          i % 3 ? null : (
            <div
              key={h.t}
              className={`absolute top-0 -translate-x-1/2 flex flex-col items-center gap-1 ${vis(true, i % 6 === 0)}`}
              style={{ left: `${c.pts[i].x}%` }}
            >
              <i className={`fa-solid ${h.icon} text-sm ${ICON_COLOR[h.icon] ?? 'text-white'}`} />
              <span className={`text-[10px] font-mono whitespace-nowrap ${i ? 'text-lofi-muted' : 'text-lofi-primary font-bold'}`}>{hourLabel(h, i)}</span>
            </div>
          ),
        )}
      </div>

      <div className="relative border-b border-white/10" style={{ height: CH }} aria-hidden="true">
        <svg className="absolute inset-0 w-full h-full overflow-visible" viewBox={`0 0 100 ${CH}`} preserveAspectRatio="none">
          <defs>
            <linearGradient id="wx-line" gradientUnits="userSpaceOnUse" x1="0" y1={CH_TOP} x2="0" y2={CH_BOT}>
              {/* theme colors: style, not the stopColor attribute, so var() resolves */}
              <stop offset="0" style={{ stopColor: 'var(--color-lofi-secondary)' }} />
              <stop offset="0.5" style={{ stopColor: 'var(--color-lofi-primary)' }} />
              <stop offset="1" style={{ stopColor: 'var(--color-lofi-highlight)' }} />
            </linearGradient>
            <linearGradient id="wx-area" gradientUnits="userSpaceOnUse" x1="0" y1={CH_TOP} x2="0" y2={CH}>
              <stop offset="0" stopOpacity="0.3" style={{ stopColor: 'var(--color-lofi-primary)' }} />
              <stop offset="1" stopOpacity="0" style={{ stopColor: 'var(--color-lofi-primary)' }} />
            </linearGradient>
          </defs>
          {c.pts.map((p, i) =>
            i % 3 ? null : <line key={i} x1={p.x} x2={p.x} y1="0" y2={CH} stroke="rgba(255,255,255,0.05)" strokeDasharray="2 4" vectorEffect="non-scaling-stroke" />,
          )}
          <path d={c.area} fill="url(#wx-area)" />
          <path d={c.line} fill="none" stroke="url(#wx-line)" strokeWidth="2.5" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        </svg>

        {hours.map((h, i) => {
          const barH = ((h.rain ?? 0) / 100) * BAR, x = c.pts[i].x
          return (
            <div key={h.t}>
              <span
                className={`absolute bottom-0 -translate-x-1/2 rounded-t-sm ${h.rain >= 50 ? 'bg-blue-400' : 'bg-blue-400/40'} ${sel === i ? 'brightness-125' : ''}`}
                style={{ left: `${x}%`, width: `${42 / n}%`, height: Math.max(1, barH) }}
              />
              {h.rain >= 50 && (
                <span
                  className={`absolute -translate-x-1/2 text-[9px] font-mono text-blue-300 ${vis(true, rainNarrow.has(i))}`}
                  style={{ left: `${x}%`, bottom: barH + 2 }}
                >
                  {h.rain}%
                </span>
              )}
              {(tempWide.has(i) || tempNarrow.has(i)) && c.pts[i].y != null && (
                <>
                  <span
                    className={`absolute -translate-x-1/2 -translate-y-1/2 w-1.5 h-1.5 rounded-full ${i === c.iHi ? 'bg-lofi-secondary' : i === c.iLo ? 'bg-blue-300' : 'bg-white/70'} ${vis(tempWide.has(i), tempNarrow.has(i))}`}
                    style={{ left: `${x}%`, top: c.pts[i].y }}
                  />
                  <span
                    className={`absolute -translate-x-1/2 text-[11px] font-mono whitespace-nowrap ${
                      i === c.iHi ? 'text-lofi-primary font-bold' : i === c.iLo ? 'text-blue-300 font-bold' : 'text-white/85'
                    } ${vis(tempWide.has(i), tempNarrow.has(i))}`}
                    style={{ left: `${x}%`, top: c.pts[i].y - 22 }}
                  >
                    {h.temp}°
                  </span>
                </>
              )}
            </div>
          )
        })}

        {/* now */}
        {c.pts[0].y != null && (
          <span className="absolute -translate-x-1/2 -translate-y-1/2 w-3 h-3" style={{ left: `${c.pts[0].x}%`, top: c.pts[0].y }}>
            <span className="absolute inset-0 rounded-full bg-lofi-primary/50 motion-safe:animate-ping" />
            <span className="absolute inset-0 rounded-full bg-lofi-primary border-2 border-lofi-base shadow-[0_0_10px_color-mix(in_oklab,var(--color-lofi-primary)_80%,transparent)]" />
          </span>
        )}

        {s && (
          <>
            <span className="absolute top-0 bottom-0 border-l border-dashed border-white/35 pointer-events-none" style={{ left: `${s.p.x}%` }} />
            {s.p.y != null && (
              <span
                className="absolute -translate-x-1/2 -translate-y-1/2 w-2.5 h-2.5 rounded-full bg-white border-2 border-lofi-primary pointer-events-none"
                style={{ left: `${s.p.x}%`, top: s.p.y }}
              />
            )}
          </>
        )}
      </div>

      {s && (
        <div
          role="tooltip"
          className="absolute top-11 z-10 pointer-events-none whitespace-nowrap rounded-lg border border-white/10 bg-lofi-base/95 backdrop-blur-md px-2.5 py-1.5 font-mono text-[11px] shadow-xl flex items-center gap-2"
          style={{ left: `${s.p.x}%`, transform: `translateX(${tipX})` }}
        >
          <span className={sel ? 'text-lofi-muted' : 'text-lofi-primary font-bold'}>{hourLabel(s.h, sel)}</span>
          <i className={`fa-solid ${s.h.icon} ${ICON_COLOR[s.h.icon] ?? 'text-white'}`} aria-hidden="true" />
          <span className="text-white">{s.h.temp ?? '--'}°</span>
          <span className="text-blue-300">
            <i className="fa-solid fa-droplet text-[9px] mr-0.5" aria-hidden="true" />
            {s.h.rain ?? '--'}%
          </span>
        </div>
      )}
      <p className="sr-only" aria-live="polite">
        {s ? `${hourLabel(s.h, sel)}: ${s.h.temp ?? 'no data'}°${unit}, rain ${s.h.rain ?? 'no data'}%` : ''}
      </p>
    </div>
  )
}

const Tile = ({ icon, k, v }) => (
  <div className="flex items-center gap-2.5 rounded-xl bg-lofi-surface/50 border border-white/5 px-3 py-2.5">
    <i className={`fa-solid ${icon} text-sm`} aria-hidden="true" />
    <div className="min-w-0">
      <div className="text-[10px] font-mono uppercase tracking-wider text-lofi-muted">{k}</div>
      <div className="text-sm font-mono text-white truncate">{v}</div>
    </div>
  </div>
)

// ● AQI 62 · Moderate, tinted with the EPA band color
const AQI_SHORT = { 'Unhealthy for Sensitive Groups': 'Sensitive groups' }

// One line always: a size container that swaps in the short label when the full one (~19rem) wouldn't fit.
function AqiPill({ aqi, className = '' }) {
  const b = aqiBand(aqi)
  if (!b) return null
  const short = AQI_SHORT[b.label]
  return (
    <div className={`@container min-w-0 ${className}`}>
      <span
        title={`AQI ${aqi} · ${b.label}`}
        className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 font-mono text-[11px] text-lofi-text"
        style={{ borderColor: b.color + '59', backgroundColor: b.color + '1f' }}
      >
        <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: b.color, boxShadow: `0 0 6px ${b.color}` }} aria-hidden="true" />
        AQI {aqi} ·{' '}
        {short ? (
          <>
            <span className="@max-[19rem]:hidden">{b.label}</span>
            <span className="hidden @max-[19rem]:inline">{short}</span>
          </>
        ) : (
          b.label
        )}
      </span>
    </div>
  )
}

// pct (0-100 or null) adds a thin bar; omit it for a plain tile
// CSS-only lofi night sky (gradient, twinkling pixel stars, glowing moon): the backdrop while a scene loads and the
// fallback when it can't load.
function NightSky() {
  return (
    <div className="night-sky fixed top-0 left-0 w-full h-lvh" aria-hidden="true">
      <div className="night-stars absolute inset-0" />
      <div className="night-stars night-stars-2 absolute inset-0" />
      <div className="absolute top-[5%] right-[4%] w-14 h-14 sm:w-20 sm:h-20 rounded-full bg-lofi-highlight shadow-[0_0_60px_20px_color-mix(in_oklab,var(--color-lofi-highlight)_35%,transparent)] motion-safe:animate-float" />
    </div>
  )
}

// Pixel-sharp scene: redraws each video frame onto a device-resolution canvas with smoothing off, the way
// loficities draws its own canvas. Browsers smooth a scaled <video> (Chrome ignores image-rendering on video),
// which blurs pixel edges on 4K. The videos sit underneath as frame sources (and show their poster before the
// first draw). Keyed by scene: a weather change for the same scene cross-fades in place. Every variant of a scene
// is the same loop on the same timeline, so the new video starts at the old one's currentTime and only the weather
// changes. At most two videos decode at once.
const FADE = 1000
const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2)

function sceneVideo(base, holder, preload) {
  const v = document.createElement('video')
  v.className = 'fixed top-0 left-0 w-full h-lvh object-cover'
  v.style.imageRendering = 'pixelated'
  v.muted = v.loop = v.playsInline = true
  v.setAttribute('aria-hidden', 'true')
  v.preload = preload ? 'auto' : 'none'
  v.poster = `${base}.webp`
  for (const ext of ['webm', 'mp4']) {
    const s = document.createElement('source')
    s.src = `${base}.${ext}`
    s.type = `video/${ext}`
    v.append(s)
  }
  holder.prepend(v) // under the current one
  return v
}
function dropVideo(v) {
  v.pause()
  v.querySelectorAll('source').forEach((s) => s.removeAttribute('src'))
  v.load() // frees the decoder
  v.remove()
}

function SceneCanvas({ base, mode, videoRef, reduced, onFail }) {
  const ref = useRef(null)
  const holder = useRef(null)
  const api = useRef(null)
  const live = useRef({})
  live.current = { reduced, onFail }

  useEffect(() => {
    const c = ref.current, g = c.getContext('2d')
    if (!g) return
    let cur = null // { v, base, mode }: the shown video
    let next = null // { v, base, mode, t0 }: the incoming variant; t0 set once its fade runs
    let still = null // { img, t0 }: snapshot of a mix interrupted by a newer switch, fading out over cur
    let src = null // what cur draws from: its poster until it plays, then the video
    let raf = 0, vfc = 0, vfcVideo = null
    const rvfc = 'requestVideoFrameCallback' in HTMLVideoElement.prototype

    const cover = (img, a) => {
      const w = img.videoWidth || img.naturalWidth || img.width, h = img.videoHeight || img.naturalHeight || img.height
      if (!w) return false
      const k = Math.max(c.width / w, c.height / h) // object-fit: cover
      g.globalAlpha = a
      g.drawImage(img, (c.width - w * k) / 2, (c.height - h * k) / 2, w * k, h * k)
      return true
    }
    const promote = () => {
      dropVideo(cur.v)
      cur = next
      next = null
      src = videoRef.current = cur.v
      cur.v.addEventListener('playing', onPlaying)
    }
    const draw = () => {
      g.imageSmoothingEnabled = false
      if (!src || !cover(src, 1)) return
      if (still) {
        const q = ease(Math.min(1, (performance.now() - still.t0) / FADE))
        if (q >= 1) still = null
        else cover(still.img, 1 - q)
      }
      if (next?.t0) {
        const p = ease(Math.min(1, (performance.now() - next.t0) / FADE))
        cover(next.v, p)
        if (p >= 1) promote()
      }
      g.globalAlpha = 1
    }
    const stop = () => {
      cancelAnimationFrame(raf)
      vfcVideo?.cancelVideoFrameCallback(vfc)
      vfcVideo = null
    }
    // rAF while fading, otherwise only on new video frames (rVFC); a paused video (hidden tab) lets the loop sleep
    const loop = () => {
      stop()
      draw()
      if (next?.t0 || still || !rvfc) raf = requestAnimationFrame(loop)
      else if (src instanceof HTMLVideoElement) vfc = (vfcVideo = src).requestVideoFrameCallback(loop)
    }
    function onPlaying() {
      src = cur.v
      loop()
    }

    // a fresh cur: poster first, then the video once it plays. Fails = both sources, or the poster when it's all we
    // load (reduced motion) or the file is a weather variant (not uploaded yet)
    const start = (b, m) => {
      const v = sceneVideo(b, holder.current, !live.current.reduced)
      v.autoplay = !live.current.reduced
      cur = { v, base: b, mode: m }
      videoRef.current = v
      const poster = new Image()
      poster.onload = () => cur?.v === v && src !== v && ((src = poster), draw())
      poster.onerror = () => (live.current.reduced || m !== 'signature') && cur?.v === v && live.current.onFail(m)
      poster.src = `${b}.webp`
      v.querySelector('source:last-of-type').addEventListener('error', () => cur?.v === v && live.current.onFail(m))
      v.addEventListener('playing', onPlaying)
    }

    const switchTo = (b, m) => {
      if (next?.base === b) return
      if (next) {
        // a newer switch mid-fade: keep the visible mix as a still that fades out, keep the stronger video
        if (next.t0) {
          const p = ease(Math.min(1, (performance.now() - next.t0) / FADE))
          const s = document.createElement('canvas')
          s.width = c.width
          s.height = c.height
          s.getContext('2d').drawImage(c, 0, 0)
          still = { img: s, t0: performance.now() }
          if (p >= 0.5) promote()
        }
        if (next) dropVideo(next.v)
        next = null
      }
      if (b === cur.base) return loop()
      // nothing played yet (poster only, or still loading): just replace; the canvas keeps its last frame meanwhile
      if (src !== cur.v) {
        dropVideo(cur.v)
        src = null
        return start(b, m)
      }
      const v = sceneVideo(b, holder.current, true)
      const n = (next = { v, base: b, mode: m })
      let lead = 0.05, tries = 0
      const sync = () => {
        const d = v.duration || cur.v.duration
        v.currentTime = d ? (cur.v.currentTime + (cur.v.paused ? 0 : lead)) % d : cur.v.currentTime
      }
      v.addEventListener('loadedmetadata', sync, { once: true })
      const check = () => {
        if (next !== n || n.t0 || v.paused) return
        const d = v.duration || 240
        const drift = ((((cur.v.currentTime - v.currentTime) % d) + d * 1.5) % d) - d / 2
        if (Math.abs(drift) > 0.08 && tries++ < 3) {
          lead += drift // the seek took that much longer: aim further ahead
          return sync()
        }
        c.dataset.drift = drift.toFixed(3) // for the e2e check
        n.t0 = performance.now()
        loop()
      }
      v.addEventListener('seeked', () => {
        if (next !== n) return
        // reduced motion (cur paused on a frame): swap instantly at the same time position
        if (cur.v.paused) {
          promote()
          return draw()
        }
        if (v.paused) v.play().catch(() => {})
        else check()
      })
      v.addEventListener('playing', check)
      // missing variant: cancel, keep the current video, let Home fall back to Signature
      v.querySelector('source:last-of-type').addEventListener('error', () => {
        if (next !== n) return
        dropVideo(v)
        next = null
        live.current.onFail(m)
      })
    }
    api.current = { switchTo }

    // sized from its own box (h-lvh: doesn't change when the mobile toolbar slides), not window resize, which fires
    // all through a mobile scroll. ponytail: DPR capped at 2, 3x phones cost a lot more for no visible gain
    const fit = () => {
      const k = Math.min(devicePixelRatio, 2)
      const w = Math.round(c.clientWidth * k), h = Math.round(c.clientHeight * k)
      if (w === c.width && h === c.height) return // assigning clears the canvas
      c.width = w
      c.height = h
      draw()
    }
    start(base, mode)
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(c)
    return () => {
      ro.disconnect()
      stop()
      for (const x of [cur, next]) x && dropVideo(x.v)
      cur = next = null
      api.current = null
    }
  }, [videoRef]) // base / mode changes go through switchTo below, not a remount

  useEffect(() => void api.current?.switchTo(base, mode), [base, mode])

  // fade-in: a cheap cross-fade (through the night sky) on scene switches
  return (
    <div className="motion-safe:animate-[fade-in_0.6s_ease-out]">
      <div ref={holder} aria-hidden="true" />
      <canvas ref={ref} className="fixed top-0 left-0 w-full h-lvh" aria-hidden="true" />
    </div>
  )
}

// fit: inside an @container (the Hub's server stats), compact with no icon until the container is wide
function Stat({ icon, label, value, pct, title, fit }) {
  return (
    <div className={`bg-lofi-surface/50 rounded-xl border border-white/5 flex items-center gap-3 hover:bg-lofi-surface transition-colors ${fit ? 'p-2 @lg:p-3' : 'p-3'}`}>
      {/* the wrapper hides it: Font Awesome's own display would beat a hidden on the <i> */}
      <span className={fit ? 'hidden @lg:block' : 'contents'} aria-hidden="true">
        <i className={`fa-solid ${icon} text-lg`} />
      </span>
      <div className="min-w-0 grow">
        <div className="text-[10px] text-lofi-muted font-mono uppercase tracking-wider">{label}</div>
        <div className="text-sm text-white font-medium truncate" title={title}>{value}</div>
        {pct !== undefined && (
          <div className="h-1 mt-1.5 rounded-full bg-lofi-base/60 overflow-hidden" aria-hidden="true">
            <div className={`h-full rounded-full transition-all duration-500 ${pct > 85 ? 'bg-red-400' : 'bg-lofi-primary'}`} style={{ width: `${Math.min(100, pct ?? 0)}%` }} />
          </div>
        )}
      </div>
    </div>
  )
}

// Top of the right column, so the server stats stay above the fold (1080p): status row, then Server below it.
function Hub({ status, priv, privFailed, owner }) {
  const [latency, setLatency] = useState() // undefined = the first ping is on its way, null = it failed

  useEffect(() => {
    const ping = async () => {
      const t0 = performance.now()
      try {
        await fetch('/api/health', { cache: 'no-store' })
        setLatency(Math.round(performance.now() - t0))
      } catch {
        setLatency(null)
      }
    }
    ping()
    const t = setInterval(ping, 30000)
    return () => clearInterval(t)
  }, [])

  const [label, color] = { loading: ['Checking', 'text-gray-400'], ok: ['Online', 'text-green-400'], error: ['Offline', 'text-red-400'] }[status]
  // stand-ins while the first answers are on their way (screen readers still hear "Checking"); a later refresh (the
  // weather's, every 5 min) says "Checking" as before
  const [answered, setAnswered] = useState(false)
  useEffect(() => {
    if (status !== 'loading') setAnswered(true)
  }, [status])
  const shown = status === 'loading' && !answered ? <><Bone w="7ch" /><span className="sr-only">{label}</span></> : label
  const ms = latency === undefined ? <Bone w="4ch" /> : latency == null ? '--' : `${latency}ms`

  return (
    <div className="@container glass-panel rounded-3xl p-6 flex flex-col gap-5 relative overflow-hidden">
      <div className="absolute inset-0 bg-linear-to-r from-lofi-surface/0 via-lofi-surface/20 to-lofi-surface/0 animate-shimmer pointer-events-none" />
      {/* wide: status + latency boxes on the right; narrow (the 2xl side column, phones): one small chip by the gateway */}
      <div className="flex justify-between items-center gap-4">
        <div className="z-10 grow min-w-0">
          <h2 className="text-xl font-medium text-white flex items-center gap-3">
            <i className="fa-solid fa-network-wired text-lofi-primary" aria-hidden="true" /> Home Services Hub
          </h2>
          <div className="mt-1 flex items-center justify-between gap-2">
            <p className="text-xs @lg:text-sm text-lofi-muted font-mono truncate">Gateway: home.wliafdew.dev</p>
            <p className="@lg:hidden shrink-0 flex items-center gap-1.5 rounded-full px-2.5 py-1 bg-lofi-base/50 border border-white/5 font-mono text-[11px]" title="System status · round-trip to /api/health">
              <span className={`w-1.5 h-1.5 rounded-full ${DOT[status]}`} aria-hidden="true" />
              <span className={color}>{shown}</span>
              <span className="text-lofi-muted">· {ms}</span>
            </p>
          </div>
        </div>
        <div className="hidden @lg:flex gap-4 z-10">
          <div className="text-center px-4 py-2 bg-lofi-base/50 rounded-xl border border-white/5 shadow-inner" title="Weather API proxy status">
            <div className="text-[10px] text-lofi-muted font-mono uppercase">System Status</div>
            <div className={`text-sm ${color} font-medium flex items-center gap-1.5 justify-center mt-0.5`}>
              <div className={`w-1.5 h-1.5 rounded-full ${DOT[status]}`} /> {shown}
            </div>
          </div>
          <div className="text-center px-4 py-2 bg-lofi-base/50 rounded-xl border border-white/5 shadow-inner" title="Round-trip to /api/health">
            <div className="text-[10px] text-lofi-muted font-mono uppercase">Latency</div>
            <div className="text-sm text-white font-medium mt-0.5">{ms}</div>
          </div>
        </div>
      </div>
      <Server d={priv} failed={privFailed} owner={owner} />
    </div>
  )
}

const PUBLIC_TABS = ['All', ...SERVICES.map((g) => g.section)]
// each app keeps its accent (its place in the full list, internal apps after the public ones), whichever tab shows it
const SVC_COUNT = SERVICES.reduce((a, g) => a + g.items.length, 0)
const SVC_INDEX = new Map(SERVICES.flatMap((g) => g.items).map((s, i) => [s.name + s.href, i]))
const accentOf = (s, internal = 0) => ACCENTS[(SVC_INDEX.get(s.name + s.href) ?? SVC_COUNT + internal) % ACCENTS.length]
// staggered rise-in for everything marked data-anim inside el
function enter(el) {
  el.querySelectorAll('[data-anim]').forEach((c, i) =>
    c.animate([{ opacity: 0, transform: 'translateY(16px) scale(0.95)', filter: 'blur(4px)' }, { opacity: 1, transform: 'none', filter: 'blur(0)' }], {
      duration: 420,
      delay: 60 + Math.min(i, 12) * 45,
      easing: 'cubic-bezier(0.2, 0.9, 0.3, 1.15)', // slight overshoot, like GSAP back.out
      fill: 'backwards',
    }),
  )
}
// the auth portal, coming back to this page after login
const signIn = () => `${AUTH_URL}/?rd=${encodeURIComponent(location.href)}`
const TAB_ICON = {
  All: 'fa-border-all',
  Sites: 'fa-globe',
  Apps: 'fa-cubes',
  Developer: 'fa-code',
  Contact: 'fa-address-card',
  Entertainment: 'fa-gamepad',
  Internal: 'fa-lock',
  Media: 'fa-film',
  Network: 'fa-network-wired',
  Infra: 'fa-server',
  Infrastructure: 'fa-server',
  Home: 'fa-house',
  Data: 'fa-database',
  Databases: 'fa-database',
  Tools: 'fa-screwdriver-wrench',
}
// Painted-stroke edges: straight on the left, torn on the right (two layers give the rough brush look)
const BRUSH = 'polygon(0% 6%, 93% 0%, 100% 22%, 95% 44%, 99% 66%, 93% 100%, 1% 94%)'
const BRUSH_2 = 'polygon(2% 0%, 97% 10%, 92% 34%, 100% 58%, 96% 88%, 88% 96%, 0% 100%)'

// Hosted Applications with a group picker + quick search. Internal services (/api/private) get their own tabs by
// "group" when unlocked, and collapse into the single locked Internal tab for guests.
function Services({ priv, privFailed }) {
  const [tab, setTab] = useState('Sites')
  const [query, setQuery] = useState('')
  // until the page runs, the picked tab isn't known (it's in localStorage): every group is drawn, and the pre-paint
  // stylesheet (lib/skeleton.js) shows only the picked one's, so the first paint already has its height
  const [booted, setBooted] = useState(false)
  const [health, setHealth] = useState(null) // public up/down for the Apps section; null = on its way
  const [teaser, setTeaser] = useState(null) // locked: the internal services' names + up/down only (/api/internal)
  const box = useRef(null)
  useEffect(() => {
    const get = () => fetch('/api/status').then((r) => r.json()).then(setHealth, () => setHealth((h) => h ?? {}))
    get()
    const t = setInterval(get, 60_000)
    return () => clearInterval(t)
  }, [])
  const run = useRef(0) // bumps on every click so a stale sequence stops when a newer one starts
  useEffect(() => {
    const t = load('tab', 'Sites')
    if (typeof t === 'string' && /^[A-Za-z0-9 &_-]{1,24}$/.test(t)) setTab(t)
    setBooted(true)
  }, [])

  const internalGroups = groupInternal(priv?.services)
  const tabs = tabsFor(SERVICES, internalGroups)
  const locked = priv === null
  const compactTabs = tabs.length > 8

  // once /api/private resolves, keep a saved tab only if it exists in the current tab set (e.g. Media -> Internal when locked,
  // or legacy Internal -> first internal category when unlocked with grouped services)
  useEffect(() => {
    if (priv === undefined || tabs.includes(tab)) return
    const next = locked ? 'Internal' : internalGroups[0]?.section ?? 'Sites'
    setTab(next)
  }, [priv, locked, tab, tabs.join(','), internalGroups[0]?.section])

  // GSAP-style timeline with the native Web Animations API (no library):
  // old cards stagger out -> swap -> panel height tweens -> new cards stagger in.
  async function pick(t) {
    const hadQuery = query.trim().length > 0
    if (t === tab && !hadQuery) return
    save('tab', t)
    const el = box.current
    if (!el || motionOff()) {
      setQuery('')
      return setTab(t)
    }
    const id = ++run.current
    el.getAnimations({ subtree: true }).forEach((a) => a.cancel())
    const h0 = el.offsetHeight
    const out = [...el.querySelectorAll('[data-anim]')]
    await Promise.all(
      out.map((c, i) =>
        c.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-10px) scale(0.96)', filter: 'blur(3px)' }], {
          duration: 160,
          delay: Math.min(i, 8) * 18,
          easing: 'cubic-bezier(0.4, 0, 1, 1)',
          fill: 'forwards',
        }).finished.catch(() => {}),
      ),
    )
    if (id !== run.current) return
    flushSync(() => {
      setQuery('')
      setTab(t)
    })
    el.getAnimations({ subtree: true }).forEach((a) => a.cancel())
    const h1 = el.offsetHeight
    el.style.overflow = 'clip' // only while the height tweens
    el.animate([{ height: `${h0}px` }, { height: `${h1}px` }], { duration: 320, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' })
      .finished.catch(() => {})
      .then(() => id === run.current && (el.style.overflow = ''))
    enter(el)
  }
  useEffect(() => {
    // next frame, so the tab restored from localStorage has rendered first
    const f = requestAnimationFrame(() => box.current && !motionOff() && enter(box.current))
    return () => cancelAnimationFrame(f)
  }, [])

  useEffect(() => {
    if (!locked) return
    const get = () => fetch('/api/internal').then((r) => r.json()).then((l) => Array.isArray(l) && setTeaser(l), () => {})
    get()
    const t = setInterval(get, 60_000)
    return () => clearInterval(t)
  }, [locked])

  const groups = [...SERVICES, ...internalGroups]
  const privIndex = new Map((priv?.services ?? []).map((s, i) => [s.name + s.href, i]))
  const matched = filterGroups(groups, query)
  const searching = matched !== null
  const shown = searching ? matched : !booted ? SERVICES : tab === 'All' ? groups : groups.filter((g) => g.section === tab)
  const matchCount = searching ? matched.reduce((a, g) => a + g.items.length, 0) : 0
  // the internal apps' place while /api/private is on its way (signed in last time: lib/skeleton.js), then their
  // count for next time
  const intWait = priv === undefined && !privFailed && !searching && (!booted || tab === 'All' || !PUBLIC_TABS.includes(tab))
  const intCount = priv?.services?.length
  // each internal card's chip count for that skeleton: as many as its widget showed (each card remembers its own as
  // its answer lands, ServiceTile), 3 when not known yet, none without a widget
  const intWidgets = priv?.services?.slice(0, SK_MAX.internal).map((s) => s.widget ?? '').join()
  useEffect(() => {
    if (intCount == null) return
    const known = rememberedChips()
    rememberShape({ internal: intCount, intChips: intWidgets ? intWidgets.split(',').map((w) => (w ? (known[w] ?? 3) : 0)) : [] })
  }, [intCount, intWidgets])
  const count = (t) => (t === 'All' ? groups : groups.filter((g) => g.section === t)).reduce((a, g) => a + g.items.length, 0)
  // shared by both tab variants (pills < lg, brush bookmarks >= lg); n = null while Internal is locked
  const meta = (t) => ({
    on: !searching && tab === t,
    icon: t === 'Internal' && !locked ? 'fa-lock-open' : (TAB_ICON[t] ?? 'fa-lock-open'),
    n: t === 'Internal' && locked ? (teaser?.length ?? null) : count(t),
  })
  const searchBox = (cls, placeholder) => (
    <div className={`relative ${cls}`}>
      <i className="fa-solid fa-magnifying-glass text-[10px] text-lofi-muted/70 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
      <input
        type="text"
        role="searchbox"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && query) {
            e.stopPropagation()
            setQuery('')
          }
        }}
        placeholder={placeholder}
        aria-label="Search hosted applications"
        className="w-full h-8 pl-7 pr-6 rounded-full bg-white/5 border border-white/10 text-[11px] font-mono text-white placeholder:text-lofi-muted/60 focus:outline-none focus:border-lofi-primary/50 focus:bg-white/10 transition-colors"
      />
      {query && (
        <button
          type="button"
          onClick={() => setQuery('')}
          aria-label="Clear search"
          className="absolute right-1.5 top-1/2 -translate-y-1/2 w-5 h-5 rounded-full flex items-center justify-center text-lofi-muted hover:text-white transition-colors"
        >
          <i className="fa-solid fa-xmark text-[10px]" aria-hidden="true" />
        </button>
      )}
    </div>
  )
  let n = 0
  return (
    // lg: tab stack (+ search) on the panel's right edge; the selected tab sticks out past the border like a bookmark. pr-44 keeps cards clear of it (~1/4 of the panel)
    <div className={`glass-panel rounded-3xl p-6 flex flex-col relative lg:pr-44 ${compactTabs ? 'lg:min-h-[32rem]' : 'lg:min-h-[24rem]'}`}>
      <div className="mb-6">
        <h3 className="text-sm font-mono text-lofi-text/80 uppercase tracking-widest flex items-center gap-2">
          <i className="fa-solid fa-server text-xs" aria-hidden="true" /> Hosted Applications
        </h3>
        <p key={searching ? 'search' : tab} className="mt-2 text-[11px] font-mono text-lofi-muted motion-safe:animate-card-in">
          {searching ? (
            <>
              <span className="text-lofi-primary">Search</span> · {String(matchCount).padStart(2, '0')} {matchCount === 1 ? 'app' : 'apps'}
            </>
          ) : (
            <>
              <span className="text-lofi-primary">{tab}</span> ·{' '}
              {tab === 'Internal' && locked ? 'locked' : `${String(count(tab)).padStart(2, '0')} apps`}
            </>
          )}
        </p>
      </div>
      {/* < lg: search + wrapping pills (no hidden horizontal scroll) */}
      <div className="lg:hidden mb-5 flex flex-col gap-3">
        {searchBox('w-full sm:w-64', 'Search apps…')}
        <div role="group" aria-label="Choose a group" className="flex flex-wrap gap-1.5">
          {tabs.map((t) => {
            const { on, icon, n } = meta(t)
            return (
              <button
                key={t}
                type="button"
                onClick={() => pick(t)}
                aria-pressed={on}
                className={`relative isolate h-9 pl-2.5 ${n == null ? 'pr-3' : 'pr-1.5 max-[374px]:pr-3'} rounded-full border flex items-center gap-1.5 font-mono font-bold uppercase text-[10px] tracking-[0.04em] transition-all duration-200 ease-out active:scale-95 ${
                  on ? 'text-lofi-base border-transparent scale-[1.04] shadow-[0_0_16px_color-mix(in_oklab,var(--color-lofi-primary)_45%,transparent)]' : 'text-lofi-muted bg-white/5 border-white/10 hover:text-white hover:border-white/20'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`absolute inset-0 -z-10 rounded-full bg-linear-to-r from-lofi-primary to-lofi-secondary transition-opacity duration-200 ${on ? 'opacity-100' : 'opacity-0'}`}
                />
                <i className={`fa-solid ${icon} text-[11px] ${on ? '' : 'text-lofi-primary/80'}`} aria-hidden="true" />
                {t}
                {n != null && (
                  <span className={`max-[374px]:hidden min-w-5 h-5 px-1.5 rounded-full flex items-center justify-center text-[9px] tabular-nums ${on ? 'bg-lofi-base/20' : 'bg-white/10 text-lofi-text/80'}`}>
                    {n}
                  </span>
                )}
              </button>
            )
          })}
        </div>
      </div>
      {/* lg+: search + brush-stroke bookmark tabs in the same right-hand rail. Both stick to the top of the screen
          inside it, so they stay in reach while a long group (All) scrolls the page */}
      <div className="hidden lg:block absolute top-6 bottom-6 right-0 w-40 z-20 pointer-events-none">
        <div className="sticky top-6 flex flex-col pointer-events-auto">
          {searchBox('ml-2 mr-3 mb-3', 'Search…')}
          <div role="group" aria-label="Choose a group" className={`flex flex-col flex-wrap ${compactTabs ? 'gap-1' : 'gap-1.5'}`}>
            {tabs.map((t, idx) => {
              const { on, icon, n } = meta(t)
              return (
                <Fragment key={t}>
                  {idx === PUBLIC_TABS.length && (
                    <span aria-hidden="true" className="my-1 ml-3 mr-5 border-t border-white/10" />
                  )}
                  <button
                    type="button"
                    onClick={() => pick(t)}
                    aria-pressed={on}
                    className={`group/tab relative isolate -rotate-3 ${compactTabs ? 'h-8' : 'h-8 lg:h-9'} pl-2.5 pr-4 lg:pl-3 lg:pr-5 flex items-center gap-2 font-mono font-bold uppercase text-[10px] tracking-[0.08em] transition-all duration-200 ease-out ${
                      on ? 'text-lofi-base lg:translate-x-4 motion-safe:animate-tilt drop-shadow-[0_4px_10px_color-mix(in_oklab,var(--color-lofi-primary)_35%,transparent)]' : 'text-lofi-muted hover:text-white lg:hover:translate-x-1'
                    }`}
                  >
                    {on ? (
                      <>
                        {/* back stroke: offset, highlight-tinted; front stroke: primary -> secondary */}
                        <span aria-hidden="true" className="absolute inset-0 -z-10 translate-x-1 translate-y-1 bg-lofi-highlight/70 origin-left motion-safe:animate-brush" style={{ clipPath: BRUSH_2 }} />
                        <span aria-hidden="true" className="absolute inset-0 -z-10 bg-linear-to-r from-lofi-primary to-lofi-secondary origin-left motion-safe:animate-brush" style={{ clipPath: BRUSH }} />
                      </>
                    ) : (
                      <span aria-hidden="true" className="absolute inset-0 -z-10 bg-white/5 opacity-0 group-hover/tab:opacity-100 transition-opacity" style={{ clipPath: BRUSH }} />
                    )}
                    <i className={`fa-solid ${icon} w-3.5 text-center ${on ? '' : 'text-lofi-primary/70 group-hover/tab:text-lofi-primary'}`} aria-hidden="true" />
                    <span className="truncate">{t}</span>
                    <span className={`ml-auto pl-1.5 text-[9px] tabular-nums ${on ? 'opacity-70' : 'opacity-50'} hidden lg:inline`}>
                      {n == null ? '--' : String(n).padStart(2, '0')}
                    </span>
                  </button>
                </Fragment>
              )
            })}
          </div>
        </div>
      </div>
      {/* (a gap, not space-y: the boot's hidden groups would still leave their margins) */}
      <div ref={box} className={`flex flex-col gap-6 ${booted ? '' : 'svc-boot'}`}>
        {shown.map(({ section, items, priv: internal }) => (
          <section key={section} data-sk-grp={booted ? undefined : section}>
            {(searching || tab === 'All' || !booted) && (
              <h4 data-anim data-sk-head={booted ? undefined : ''} className="text-[10px] font-mono text-lofi-text/80 uppercase tracking-widest mb-3">{section}</h4>
            )}
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-2 xl:grid-cols-3 gap-4">
              {items.map((s, i) => (
                <ServiceTile
                  key={s.name + s.href}
                  s={s}
                  internal={Boolean(internal)}
                  signedIn={Boolean(priv)}
                  accent={accentOf(s, privIndex.get(s.name + s.href) ?? i)}
                  health={health}
                  chipsPre={Boolean(s.widget && priv === undefined && !privFailed)}
                />
              ))}
            </div>
          </section>
        ))}
        {searching && shown.length === 0 && (
          <div className="text-center py-10 flex flex-col items-center gap-3">
            <p className="text-xs font-mono text-lofi-muted">No apps matching &ldquo;{query.trim()}&rdquo;.</p>
            <button
              type="button"
              onClick={() => setQuery('')}
              className="text-[11px] font-mono text-lofi-primary bg-lofi-primary/10 hover:bg-lofi-primary/20 px-3.5 py-1.5 rounded-full border border-lofi-primary/20 transition-colors"
            >
              Clear search
            </button>
          </div>
        )}
        {intWait && (
          <section className="sk-priv sk-int-grp" data-sk-grp={booted ? undefined : 'Internal'} aria-busy="true">
            <span className="sr-only">Loading internal apps…</span>
            {(tab === 'All' || !booted) && (
              <h4 aria-hidden="true" data-sk-head={booted ? undefined : ''} className="text-[10px] font-mono text-lofi-text/80 uppercase tracking-widest mb-3">Internal</h4>
            )}
            <div aria-hidden="true" className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-2 xl:grid-cols-3 gap-4">
              {Array.from({ length: SK_MAX.internal }, (_, i) => <ServiceCardSkeleton key={i} i={i} />)}
            </div>
          </section>
        )}
        {!searching && tab === 'Internal' && locked && (
          <>
            <div data-anim className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-lofi-base/40 border border-white/5 px-4 py-3">
              <p className="text-xs font-mono text-lofi-muted flex items-center gap-2.5 min-w-0">
                <i className="fa-solid fa-lock text-lofi-primary" aria-hidden="true" />
                <span>Internal apps are private.</span>
              </p>
              <a
                href={signIn()}
                className="shrink-0 text-xs font-mono text-lofi-primary bg-lofi-primary/10 hover:bg-lofi-primary/20 px-4 py-2 rounded-full border border-lofi-primary/20 transition-colors"
              >
                Sign in
              </a>
            </div>
            {/* name + live status only; the card goes nowhere and every one wears the sealed vault */}
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-2 xl:grid-cols-3 gap-4">
              {teaser?.map((s) => (
                <ServiceCard key={s.name} s={{ ...s, href: '#', host: '█████.wliafdew.dev', deco: 'vault' }} accent={accentOf(s, n++)} live={s.live} />
              ))}
            </div>
          </>
        )}
        {!searching && tab === 'Internal' && priv?.services?.length === 0 && <p className="text-sm text-lofi-muted text-center py-12">No internal apps configured.</p>}
      </div>
    </div>
  )
}

// Passbolt's card: no stats to show (its API needs an admin GPG key), so a sealed "password" that now and then
// scrambles into a cheeky message and re-seals. Pure decoration.
const SECRET_MSGS = ['NICE TRY', 'NO PEEKING', 'TOP SECRET', 'ENCRYPTED', 'SEALED', 'NOT TODAY']
const GLYPHS = 'ABCDEFGHJKLMNPQRSTUVWXYZ0123456789#$%&*@!?'
const SEAL = '•'.repeat(12)
const framed = (m) => ('•'.repeat(Math.floor((12 - m.length) / 2)) + m).padEnd(12, '•')
function Secret() {
  const [text, setText] = useState(SEAL)
  const [busy, setBusy] = useState(false)
  const { reduced } = useContext(Prefs)
  useEffect(() => {
    setText(SEAL)
    setBusy(false)
    if (reduced) return
    const timers = []
    let k = Math.floor(Math.random() * SECRET_MSGS.length)
    // decrypt-style: characters settle left to right, the rest keep flickering
    const scramble = (to, ms, done) => {
      const t0 = Date.now()
      const id = setInterval(() => {
        const p = (Date.now() - t0) / ms
        if (p >= 1) return clearInterval(id), setText(to), done?.()
        setText([...to].map((c, i) => (i / to.length < p ? c : GLYPHS[(Math.random() * GLYPHS.length) | 0])).join(''))
      }, 50)
      timers.push(id)
    }
    const cycle = () => {
      setBusy(true)
      scramble(framed(SECRET_MSGS[k++ % SECRET_MSGS.length]), 700, () =>
        timers.push(setTimeout(() => scramble(SEAL, 450, () => setBusy(false)), 1600)),
      )
    }
    timers.push(setInterval(cycle, 6500), setTimeout(cycle, 1500 + Math.random() * 2000))
    return () => timers.forEach((t) => (clearInterval(t), clearTimeout(t)))
  }, [reduced])
  return (
    <div className="z-10 w-full flex items-center justify-center gap-2 bg-lofi-base/60 border border-white/5 rounded-lg px-2 py-1.5" aria-label="Vault sealed">
      <i className={`fa-solid ${busy ? 'fa-lock-open text-lofi-primary motion-safe:animate-wiggle' : 'fa-lock text-lofi-highlight'} text-[11px] w-3`} aria-hidden="true" />
      <span className={`font-mono text-[11px] tracking-[0.18em] whitespace-pre transition-colors ${busy ? 'text-lofi-primary' : 'text-lofi-muted'}`} aria-hidden="true">
        {text}
      </span>
    </div>
  )
}

// Grafana's card: a fake live panel. A random-walk area chart scrolls behind a metric that is totally real
// and definitely not made up. Pure decoration.
const METRICS = [
  ['vibes', (v) => `${Math.round(70 + v * 30)}%`],
  ['coffee', (v) => `${(1 + v * 4).toFixed(1)}/h`],
  ['bugs', () => '0*'],
  ['chill', (v) => `${(5 + v * 5).toFixed(1)}/10`],
  ['panic', () => '0%'],
]
const POINTS = 24
const walk = (v) => Math.min(0.9, Math.max(0.15, v + (Math.random() - 0.5) * 0.3))
const seed = () => Array.from({ length: POINTS }).reduce((a) => [...a, walk(a.at(-1) ?? 0.5)], [])
function Graph() {
  const [pts, setPts] = useState(() => Array(POINTS).fill(0.5)) // flat on the server; random after mount (no hydration mismatch)
  const [k, setK] = useState(0)
  const { reduced } = useContext(Prefs)
  useEffect(() => {
    setPts(seed())
    setK(0)
    if (reduced) return
    const tick = setInterval(() => setPts((p) => [...p.slice(1), walk(p.at(-1))]), 900)
    const next = setInterval(() => setK((i) => i + 1), 4000)
    return () => (clearInterval(tick), clearInterval(next))
  }, [reduced])
  const [label, fmt] = METRICS[k % METRICS.length]
  const line = pts.map((v, i) => `${((i / (POINTS - 1)) * 100).toFixed(1)},${((1 - v) * 24).toFixed(1)}`).join(' ')
  return (
    <div className="z-10 w-full relative overflow-hidden bg-lofi-base/60 border border-white/5 rounded-lg px-2 py-1.5" aria-hidden="true">
      <svg viewBox="0 0 100 24" preserveAspectRatio="none" className="absolute inset-0 w-full h-full">
        <polygon points={`0,24 ${line} 100,24`} className="fill-lofi-primary/15" />
        <polyline points={line} fill="none" strokeWidth="1.5" vectorEffect="non-scaling-stroke" className="stroke-lofi-primary/50" />
      </svg>
      {/* halo in the panel colour keeps the text readable where the line crosses it */}
      <div className="relative flex items-center justify-center gap-1.5 font-mono text-[11px] whitespace-nowrap [text-shadow:0_0_3px_var(--color-lofi-base),0_0_6px_var(--color-lofi-base)]">
        <span className="text-lofi-muted">{label}</span>
        <span className="text-white tabular-nums">{fmt(pts.at(-1))}</span>
      </div>
    </div>
  )
}

// Termix's card: a tiny shell types a command, gets a cheeky reply, clears and goes again. Pure decoration.
// Keep both sides <= 12 chars so they fit a phone-width card untruncated.
const SHELL = [
  ['whoami', 'root (maybe)'],
  ['sudo snack', 'okay.'],
  ['rm -rf /', 'nice try'],
  ['exit', 'no escape'],
  ['ping mom', 'no reply'],
  ['git push -f', 'bold move'],
  ['vim', 'send help'],
  ['uptime', 'more than u'],
]
function Shell() {
  const [line, setLine] = useState({ text: '', reply: false })
  const { reduced } = useContext(Prefs)
  useEffect(() => {
    if (reduced) return setLine({ text: 'ssh home', reply: false })
    setLine({ text: '', reply: false })
    let t // strictly one step at a time, so a single pending timeout
    const later = (fn, ms) => (t = setTimeout(fn, ms))
    let k = Math.floor(Math.random() * SHELL.length)
    const run = () => {
      const [cmd, reply] = SHELL[k++ % SHELL.length]
      let i = 0
      const type = () => {
        setLine({ text: cmd.slice(0, ++i), reply: false })
        if (i < cmd.length) return later(type, 60 + Math.random() * 90) // uneven, like a person typing
        later(() => {
          setLine({ text: reply, reply: true })
          later(() => (setLine({ text: '', reply: false }), later(run, 700)), 1800)
        }, 450)
      }
      type()
    }
    later(run, 800 + Math.random() * 1500)
    return () => clearTimeout(t)
  }, [reduced])
  return (
    <div className="z-10 w-full flex items-center bg-black/40 border border-white/5 rounded-lg px-2 py-1.5 font-mono text-[11px] text-left" aria-hidden="true">
      <span className="text-lofi-primary mr-1.5">{line.reply ? '→' : '$'}</span>
      <span className={`truncate whitespace-pre ${line.reply ? 'text-lofi-highlight' : 'text-white'}`}>{line.text}</span>
      {!line.reply && <span className="w-[0.6em] h-[1.1em] ml-px shrink-0 bg-lofi-primary/80 motion-safe:animate-blink" />}
    </div>
  )
}

// Steam: /api/steam, polled every 60 s while the tab is visible (Steam itself is asked at most once a minute), shared
// by the Steam card under the music and the status line on the Entertainment tab's Steam link.
const SteamData = createContext(null)
function useSteam() {
  const [d, setD] = useState() // undefined = loading (the card shows a skeleton), null = unreachable (no card)
  useEffect(() => {
    let alive = true
    const get = () =>
      document.visibilityState === 'visible' &&
      fetch('/api/steam')
        .then((r) => r.json())
        .then(
          (v) => alive && setD((prev) => (v.error ? (prev ?? null) : v)), // a hiccup keeps the last answer
          () => alive && setD((prev) => prev ?? null),
        )
    get()
    const t = setInterval(get, 60_000)
    document.addEventListener('visibilitychange', get)
    return () => ((alive = false), clearInterval(t), document.removeEventListener('visibilitychange', get))
  }, [])
  return d
}
// [label, dot, text, avatar ring], in Steam's own colors
const STEAM_STATE = {
  online: ['Online', 'bg-[#57cbde]', 'text-[#57cbde]', 'ring-[#57cbde]'],
  away: ['Away', 'bg-[#57cbde]/60', 'text-[#57cbde]/80', 'ring-[#57cbde]/50'],
  'in-game': ['Playing', 'bg-[#90ba3c]', 'text-[#a4d007]', 'ring-[#90ba3c]'],
  offline: ['Offline', 'bg-lofi-muted', 'text-lofi-muted', 'ring-white/15'],
}
const steamState = (d) => STEAM_STATE[d.state] ?? STEAM_STATE.offline
function SteamDot({ d }) {
  return <span className={`w-1.5 h-1.5 shrink-0 rounded-full ${steamState(d)[1]} ${d.state === 'offline' ? '' : 'shadow-[0_0_6px_currentColor] motion-safe:animate-pulse'}`} aria-hidden="true" />
}

// The Steam card while /api/steam is on its way: the card's own markup with stand-ins for the values (the same
// lines, boxes and gaps), so nothing moves when it lands
function SteamSkeleton() {
  return (
    <section aria-label="Steam" aria-busy="true" className="glass-panel rounded-3xl p-5 flex flex-col gap-4">
      <span className="sr-only">Loading Steam…</span>
      <div className="flex items-center gap-4 min-w-0" aria-hidden="true">
        <span className="relative shrink-0 w-14 h-14 rounded-2xl bg-white/8 sk-pulse" />
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-2 min-w-0">
            <span className="text-base font-medium"><Bone w="7ch" /></span>
          </p>
          <p className="mt-0.5 flex items-center gap-1.5 text-xs font-mono"><Bone w="9ch" /></p>
          <p className="mt-0.5 text-[10px] font-mono"><Bone w="18ch" /></p>
        </div>
      </div>
      <dl className="grid grid-cols-3 gap-2" aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <div key={i} className="bg-lofi-base/50 border border-white/5 rounded-xl px-2.5 py-2 min-w-0">
            <dt className="text-[9px] font-mono uppercase tracking-wider"><Bone w="7ch" /></dt>
            <dd className="mt-0.5 text-sm font-medium"><Bone w="5ch" /></dd>
          </div>
        ))}
      </dl>
      <div className="min-w-0" aria-hidden="true">
        <p className="mb-1.5 text-[9px] font-mono uppercase tracking-widest"><Bone w="15ch" /></p>
        <div className="grid grid-cols-3 gap-2">
          {[0, 1, 2].map((i) => (
            <span key={i} className="block aspect-[460/215] rounded-lg bg-white/8 sk-pulse" />
          ))}
        </div>
      </div>
    </section>
  )
}

// The Entertainment tab's Steam link: just the live status (the numbers live on the Steam card)
function SteamStatus() {
  const d = useContext(SteamData)
  // (on its way: a stand-in line keeps the card's height)
  if (d === undefined) {
    return (
      <div aria-hidden="true" className="z-10 w-full flex items-center justify-center gap-1.5 text-[10px] font-mono min-w-0">
        <Bone w="1.5ch" round /><Bone w="10ch" />
      </div>
    )
  }
  if (!d) return null
  const [label, , text] = steamState(d)
  return (
    <div className={`z-10 w-full flex items-center justify-center gap-1.5 text-[10px] font-mono min-w-0 ${text}`} title={d.game ? `Playing ${d.game}` : label}>
      <SteamDot d={d} />
      <span className="truncate">{d.game ? `Playing · ${d.game}` : label}</span>
    </div>
  )
}

// Above the music: the Steam profile. Avatar with a ring in the status color, name, level, status (or the game being
// played), then Games / Hours / 2 weeks with icons, then the recently played games (icon + hours this fortnight).
// Public: the same things the Steam profile shows. Nothing until /api/steam answers.
function SteamCard({ d }) {
  if (d === undefined) return <SteamSkeleton />
  if (!d) return null
  const [label, , text, ring] = steamState(d)
  const tiles = [
    d.owned != null && ['fa-gamepad', 'Games', d.owned.toLocaleString('en-US')],
    d.hours != null && ['fa-clock', 'Hours', d.hours.toLocaleString('en-US')],
    ['fa-calendar-week', '2 weeks', `${d.hours2w} h`],
  ].filter(Boolean)
  return (
    <section aria-label="Steam" className="glass-panel rounded-3xl p-5 flex flex-col gap-4">
      <div className="flex items-center gap-4 min-w-0">
        <a href={d.url} target="_blank" rel="noopener noreferrer" className="relative shrink-0" aria-label={`${d.name ?? 'Steam'} on Steam: ${d.game ? `playing ${d.game}` : label}`}>
          {d.avatar ? (
            <img src={d.avatar} alt="" width={56} height={56} className={`w-14 h-14 rounded-2xl object-cover ring-2 ring-offset-2 ring-offset-lofi-base ${ring}`} />
          ) : (
            <span className={`w-14 h-14 rounded-2xl bg-lofi-surface flex items-center justify-center ring-2 ${ring}`}>
              <i className="fa-brands fa-steam text-2xl text-lofi-muted" aria-hidden="true" />
            </span>
          )}
          <i className="fa-brands fa-steam absolute -bottom-1.5 -right-1.5 text-base text-white bg-[#1b2838] rounded-full p-0.5" aria-hidden="true" />
        </a>
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-2 min-w-0">
            <a href={d.url} target="_blank" rel="noopener noreferrer" className="text-base font-medium text-white truncate hover:text-[#57cbde] transition-colors">
              {d.name ?? 'Steam'}
            </a>
            {d.level != null && (
              <span className="shrink-0 text-[10px] font-mono text-lofi-highlight border border-lofi-highlight/30 bg-lofi-highlight/10 rounded-full px-1.5 py-px" title="Steam level">
                Lv {d.level}
              </span>
            )}
          </p>
          <p className={`mt-0.5 flex items-center gap-1.5 text-xs font-mono min-w-0 ${text}`}>
            <SteamDot d={d} />
            <span className="truncate">{d.game ? `Playing · ${d.game}` : label}</span>
          </p>
          {d.since && <p className="mt-0.5 text-[10px] font-mono text-lofi-muted">on Steam since {d.since}</p>}
        </div>
      </div>
      <dl className="grid grid-cols-3 gap-2">
        {tiles.map(([icon, k, v]) => (
          <div key={k} className="bg-lofi-base/50 border border-white/5 rounded-xl px-2.5 py-2 min-w-0">
            <dt className="flex items-center gap-1.5 text-[9px] font-mono uppercase tracking-wider text-lofi-muted truncate">
              <i className={`fa-solid ${icon} text-[#57cbde]`} aria-hidden="true" />
              {k}
            </dt>
            <dd className="mt-0.5 text-sm font-medium text-white tabular-nums truncate">{v}</dd>
          </div>
        ))}
      </dl>
      {d.recent?.length > 0 && (
        <div className="min-w-0">
          <p className="mb-1.5 text-[9px] font-mono uppercase tracking-widest text-lofi-muted">Recently played</p>
          <ul className="grid grid-cols-3 gap-2">
            {d.recent.map((g) => (
              <li key={g.name} className="min-w-0">
                <a
                  href={g.appid ? `https://store.steampowered.com/app/${g.appid}` : d.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={`${g.name} · ${g.hours2w} h these 2 weeks · ${g.hours} h total`}
                  className="group relative block aspect-[460/215] rounded-lg overflow-hidden bg-lofi-surface ring-1 ring-white/10 hover:ring-[#57cbde]/60 transition"
                >
                  <span className="absolute inset-0 flex items-center justify-center text-lofi-muted" aria-hidden="true">
                    <i className="fa-solid fa-gamepad" />
                  </span>
                  {g.art && (
                    <img
                      src={g.art}
                      alt=""
                      width={460}
                      height={215}
                      loading="lazy"
                      onError={(e) => (e.currentTarget.style.display = 'none')} // the 🎮 behind it shows instead
                      className="relative w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                    />
                  )}
                  <span className="absolute bottom-0 inset-x-0 px-1.5 py-0.5 bg-linear-to-t from-black/80 to-transparent text-[10px] font-mono text-white tabular-nums">
                    {g.hours2w} h
                  </span>
                  <span className="sr-only">{g.name}: {g.hours2w} hours these 2 weeks</span>
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}

// card decorations by `deco` key (lib/data.js / private-services.json)
const DECOR = { vault: Secret, graph: Graph, shell: Shell, steam: SteamStatus }

// A Hosted apps card with its lazy data (app/lazy-card.js): an internal card asks for its up/down and chips, a public
// card with a widget (Nextcloud, n8n) for its chips once signed in (its up/down stays /api/status's). Only on screen.
const LIVE_STATS = ['live', 'stats'], LIVE_ONLY = ['live'], STATS_ONLY = ['stats'], NOTHING = []
function ServiceTile({ s, internal, signedIn, accent, health, chipsPre }) {
  const parts = internal ? (s.widget ? LIVE_STATS : LIVE_ONLY) : s.widget && signedIn ? STATS_ONLY : NOTHING
  const url = internal ? `/api/private/card?name=${encodeURIComponent(s.name)}` : `/api/private/card?widget=${encodeURIComponent(s.widget ?? '')}`
  const c = useLazyCard(internal ? `n:${s.name}` : `w:${s.widget}`, url, parts, parts.length > 0)
  const chips = Array.isArray(c.stats) ? Math.min(c.stats.length, SK_MAX.chips) : null
  useEffect(() => {
    if (s.widget && chips != null) rememberChips(s.widget, chips)
  }, [s.widget, chips])
  return (
    <ServiceCard
      cardRef={c.ref}
      s={s}
      accent={accent}
      live={internal ? c.live : s.status && health?.[s.status]}
      wait={internal ? c.waitLive : Boolean(s.status && health === null)}
      chipsWait={chipsPre}
      chipsLoading={c.waitStats}
      stats={c.stats}
    />
  )
}

// wait: its live status is on its way (a stand-in line keeps its place)
// chipsWait: its stat chips are on their way while /api/private loads: stand-ins, for the owner (lib/skeleton.js)
// chipsLoading: the card's own ask for its chips is on its way (app/lazy-card.js): stand-ins
// cardRef: the card's element (the lazy ask starts when it comes on screen)
function ServiceCard({ s, accent, live, stats, wait = false, chipsWait = false, chipsLoading = false, cardRef }) {
  const Deco = DECOR[s.deco]
  return (
    <a
      ref={cardRef}
      href={s.href}
      {...(s.href === '#' ? { onClick: (e) => e.preventDefault() } : { target: '_blank', rel: 'noopener noreferrer' })}
      data-anim
      className="@container bg-lofi-base/40 hover:bg-lofi-surface border border-white/5 hover:border-lofi-primary/40 px-3 py-5 sm:p-5 rounded-2xl transition-all duration-300 group flex flex-col items-center text-center gap-3 relative overflow-hidden card-blur"
    >
      <div className="absolute inset-0 bg-linear-to-b from-lofi-primary/10 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-500" />
      <div
        className={`w-14 h-14 rounded-2xl bg-lofi-surface flex items-center justify-center ${accent} group-hover:scale-110 group-hover:-translate-y-1 transition-all duration-300 shadow-lg group-hover:shadow-[0_0_20px_color-mix(in_oklab,var(--color-lofi-primary)_40%,transparent)] z-10 border border-white/5`}
      >
        {s.fa ? (
          <i className={`${s.fa} text-2xl`} aria-hidden="true" />
        ) : (
          <img src={s.icon} alt="" width={32} height={32} loading="lazy" className="w-8 h-8 object-contain" />
        )}
      </div>
      <div className="z-10 mt-1 w-full min-w-0">
        {/* 2 lines reserved so neighbours line up whether the name wraps or not */}
        <div className="min-h-[2lh] text-sm font-medium text-white text-balance wrap-break-word hyphens-auto group-hover:text-lofi-primary transition-colors">{s.name}</div>
        <div className="text-[10px] text-lofi-muted mt-1 font-mono tracking-tight truncate">{s.host ?? new URL(s.href).hostname}</div>
        {live && (
          <div
            title={live.up ? `Online${live.ms != null ? ` · ${live.ms} ms` : ''}` : 'Down'}
            className={`mt-1.5 text-[10px] font-mono whitespace-nowrap flex items-center justify-center gap-1.5 ${live.up ? 'text-emerald-400' : 'text-red-400'}`}
          >
            <span className={`w-1.5 h-1.5 shrink-0 rounded-full ${live.up ? 'bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.8)]' : 'bg-red-400'}`} aria-hidden="true" />
            {/* narrow cards: "● 239 ms" */}
            {live.up ? live.ms == null ? 'Online' : <span><span className="@max-[8rem]:sr-only">Online · </span>{live.ms} ms</span> : 'Down'}
          </div>
        )}
        {!live && wait && (
          <div aria-hidden="true" className="mt-1.5 text-[10px] font-mono whitespace-nowrap flex items-center justify-center gap-1.5">
            <Bone w="1.5ch" round /><Bone w="11ch" />
          </div>
        )}
      </div>
      {Deco && <Deco />}
      {chipsLoading && !Array.isArray(stats) ? (
        <div className="z-10 w-full" data-sk-w={s.widget} aria-hidden="true"><SkChips /></div>
      ) : (
        chipsWait && !Array.isArray(stats) && <div className="sk-priv z-10 w-full" data-sk-w={s.widget} aria-hidden="true"><SkChips /></div>
      )}
      {/* live widget numbers (from /api/private/card, signed in) */}
      {Array.isArray(stats) && stats.length > 0 && (
        <dl className="z-10 w-full grid grid-cols-1 @[9rem]:grid-cols-2 gap-1.5">
          {stats.filter((row) => Array.isArray(row) && row.length >= 2).map(([label, value]) => (
            <div key={label} title={`${label}: ${value ?? '--'}`} className="bg-lofi-base/60 border border-white/5 rounded-lg px-1.5 py-1 min-w-0 @[9rem]:odd:last:col-span-2">
              <dt className="text-[9px] font-mono uppercase text-lofi-muted truncate">{label}</dt>
              <dd className="text-xs font-medium text-white tabular-nums truncate">{compact(value)}</dd>
            </div>
          ))}
        </dl>
      )}
    </a>
  )
}

// an internal app's card while /api/private is on its way: the card's frame with stand-ins (data-sk-int = i: the
// pre-paint stylesheet keeps as many cards as there were last time, and as many stat chips as each had)
const SK_CHIPS = Array.from({ length: SK_MAX.chips }, (_, k) => k)
function ServiceCardSkeleton({ i }) {
  return (
    <div data-sk-int={i} className="@container bg-lofi-base/40 border border-white/5 px-3 py-5 sm:p-5 rounded-2xl flex flex-col items-center text-center gap-3">
      <div className="w-14 h-14 rounded-2xl bg-lofi-surface border border-white/5 sk-pulse" />
      <div className="mt-1 w-full min-w-0">
        <div className="min-h-[2lh] text-sm font-medium"><Bone w="9ch" /></div>
        <div className="text-[10px] mt-1 font-mono"><Bone w="16ch" /></div>
        <div className="mt-1.5 text-[10px] font-mono flex items-center justify-center gap-1.5"><Bone w="1.5ch" round /><Bone w="11ch" /></div>
      </div>
      <SkChips />
    </div>
  )
}
// stat chips' stand-ins (data-sk-chip = k: the pre-paint stylesheet keeps as many as there were)
function SkChips() {
  return (
    <div className="sk-chips z-10 w-full grid grid-cols-1 @[9rem]:grid-cols-2 gap-1.5">
      {SK_CHIPS.map((k) => (
        <div key={k} data-sk-chip={k} className="bg-lofi-base/60 border border-white/5 rounded-lg px-1.5 py-1 min-w-0">
          <div className="text-[9px] font-mono uppercase"><Bone w="6ch" /></div>
          <div className="text-xs font-medium"><Bone w="4ch" /></div>
        </div>
      ))}
    </div>
  )
}

// "154,780" -> "154.8K" (exact value stays in the chip's title)
const COMPACT = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })
const compact = (v) => {
  const s = String(v ?? '--')
  return /^\d{1,3}(,\d{3})+$/.test(s) && Number(s.replace(/,/g, '')) >= 10_000 ? COMPACT.format(Number(s.replace(/,/g, ''))) : s
}

const GB = 2 ** 30
const pctOf = (x) => (x?.total ? Math.round((x.used / x.total) * 100) : null)
const gb = (x) => (x ? `${(x.used / GB).toFixed(1)} / ${(x.total / GB).toFixed(1)} GB` : '--')
const gbUsed = (x) => (x ? `${(x.used / GB).toFixed(1)} GB` : '--') // fits the tile; the full "used / total" goes in title
function dur(sec) {
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60)
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`
}

// /api/spotify, polled every 15 s while the tab is visible (the server asks Spotify at most every 10 s).
// undefined = loading; { enabled: false } = not set up, and polling stops. Returns [state, apply(fresh state)].
// pausedAt: since when it's been paused on this same track (the lock screen lets it go after a minute of that)
const mark = (prev, d) => ({
  ...d,
  seen: Date.now(),
  pausedAt: d.playing || !d.track ? null : prev && !prev.playing && prev.track === d.track && prev.pausedAt ? prev.pausedAt : Date.now(),
})
function useSpotify() {
  const [sp, setSp] = useState()
  useEffect(() => {
    let alive = true
    const get = () =>
      document.visibilityState === 'visible' &&
      fetch('/api/spotify', { cache: 'no-store' })
        .then((r) => r.json())
        .then((d) => {
          if (!alive) return
          setSp((prev) => mark(prev, d))
          if (d.enabled === false) stop()
        }, () => alive && setSp((prev) => prev ?? { failed: true })) // (unreachable: the resting look, not a stand-in forever)
    const t = setInterval(get, 15_000)
    const stop = () => (clearInterval(t), document.removeEventListener('visibilitychange', get))
    document.addEventListener('visibilitychange', get)
    get()
    return () => ((alive = false), stop())
  }, [])
  return [sp, (d) => setSp((prev) => mark(prev, d))]
}

// Spotify tab: what I'm listening to (public: track, artists, cover, link). A still cover over a blurred, faint copy of
// it that tints the card (no spinning: calm to look at); paused dims it. Nothing playing, not connected yet or
// unreachable: SpotifyResting instead. The progress runs locally between polls.
const mmss = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`
const SP_ERR = {
  premium: 'Controls need Spotify Premium',
  device: 'Open Spotify on a device first',
  scope: 'Reconnect Spotify to allow controls',
  spotify: "Spotify didn't answer",
  slow: "Spotify hasn't confirmed it yet",
  volume: 'This device sets its own volume',
}
// The owner's controls (signed in, Premium): POST /api/private/settings/spotify -> the fresh state, shown at once.
function useSpotifyControl(onState) {
  const [busy, setBusy] = useState(null) // the action in flight
  const [err, setErr] = useState(null)
  useEffect(() => {
    if (!err) return
    const t = setTimeout(() => setErr(null), 4000)
    return () => clearTimeout(t)
  }, [err])
  async function act(action) {
    if (busy) return
    setBusy(action)
    setErr(null)
    try {
      const r = await fetch('/api/private/settings/spotify', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action }),
        redirect: 'manual',
        cache: 'no-store',
      })
      const d = await r.json().catch(() => ({}))
      if (r.ok) onState(d), d.confirmed === false && setErr(SP_ERR.slow) // shows what Spotify says now, either way
      else setErr(SP_ERR[d.error] ?? SP_ERR.spotify)
    } catch {
      setErr(SP_ERR.spotify)
    } finally {
      setBusy(null)
    }
  }
  return { act, busy, err }
}

// The owner's Spotify volume: the active device's (Premium). The device (name, volume, whether its volume can be set
// from outside: an iPhone's can't) comes from GET /api/private/settings/spotify, owner-only (the public answer never
// names a device), every 15 s while the tab shows. A drag moves the slider at once and sends the level once it rests for
// 300 ms (a few requests per drag, not one per step); if Spotify says no, the slider goes back to Spotify's last level.
// Answers that cross each other follow lib/spotify-volume.js (pollCounts, volumeAnswer): an old poll or an old answer
// never puts an old level back. on: the owner, with a track on the card. -> { dev, level (what the slider shows), set(0-100), toggleMute, err }
const SP_OWNER = '/api/private/settings/spotify'
const VOL_REST = 300
function useSpotifyVolume(on) {
  const [dev, setDev] = useState(null) // { name, type, volume, supportsVolume } | null
  const [mine, setMine] = useState(null) // the slider's level while a change is on its way (null: the device's)
  const [err, setErr] = useState(null)
  // timer: a level waiting to go out; latest: the newest change sent; applied: the newest whose OK answer was taken;
  // answered: the newest change answered (latest, once it's back); changed: when the slider last moved
  const m = useRef({ timer: 0, latest: 0, applied: 0, answered: 0, changed: 0, unmute: 50 }).current
  const busy = () => Boolean(m.timer) || m.answered !== m.latest
  useEffect(() => {
    if (!on) return setDev(null)
    let alive = true
    const get = () => {
      if (document.visibilityState !== 'visible') return
      const sent = Date.now()
      fetch(SP_OWNER, { cache: 'no-store', redirect: 'manual' })
        .then((r) => (r.ok ? r.json() : r.status === 403 || r.status === 404 ? { device: null } : null))
        .then((d) => alive && d && pollCounts(sent, { changed: m.changed, busy: busy() }) && setDev(d.device ?? null), () => {})
    }
    const t = setInterval(get, 15_000)
    document.addEventListener('visibilitychange', get)
    get()
    return () => ((alive = false), clearInterval(t), document.removeEventListener('visibilitychange', get))
  }, [on])
  useEffect(() => {
    if (!err) return
    const t = setTimeout(() => setErr(null), 4000)
    return () => clearTimeout(t)
  }, [err])
  useEffect(() => () => clearTimeout(m.timer), [])
  function set(v) {
    setMine(v)
    setErr(null)
    m.changed = Date.now()
    clearTimeout(m.timer)
    m.timer = setTimeout(async () => {
      m.timer = 0
      const seq = ++m.latest
      let r, d
      try {
        r = await fetch(SP_OWNER, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'volume', percent: v }),
          redirect: 'manual',
          cache: 'no-store',
        })
        d = await r.json().catch(() => ({}))
      } catch {}
      const a = volumeAnswer(m, seq, r?.ok)
      if (a.device) (m.applied = seq), setDev((p) => d.device ?? (p && { ...p, volume: v })) // Spotify's level, even from an older change
      if (!a.settle) return // a newer level went out after this one: its answer decides the rest
      m.answered = seq
      if (!r?.ok) {
        setErr(SP_ERR[d?.error] ?? SP_ERR.spotify)
        if (d?.error === 'volume') setDev((p) => p && { ...p, supportsVolume: false })
      }
      if (!m.timer) setMine(null) // done: the device's level again (the new one, or the last accepted one on an error)
    }, VOL_REST)
  }
  const level = mine ?? dev?.volume ?? 0
  const toggleMute = () => (level > 0 ? ((m.unmute = level), set(0)) : set(m.unmute || 50))
  return { dev, level, set, toggleMute, err }
}
// the volume row next to ⏮ ⏯ ⏭: the grey slider + %, or a note where the device keeps its own volume. The
// home station's Spotify player (go-librespot on Tavarian) ignores Spotify's volume on purpose: each listener sets
// their own in the Player tab, so it gets a note instead of a slider that does nothing
function SpVolume({ v }) {
  const { dev, level } = v
  if (isStationDevice(dev.name))
    return (
      <p className="min-w-0 flex-1 flex items-center gap-1.5 text-[10px] font-mono text-lofi-muted" title="Each listener sets their own volume in the Player tab">
        <i className="fa-solid fa-house-signal text-xs w-7 text-center shrink-0 text-lofi-primary" aria-hidden="true" />
        <span className="truncate">Home station</span>
      </p>
    )
  if (!dev.supportsVolume)
    return (
      <p className="min-w-0 flex-1 flex items-center gap-1.5 text-[10px] font-mono text-lofi-muted" title={`${dev.name} doesn't let Spotify set its volume from here`}>
        <i className="fa-solid fa-volume-off text-xs w-7 text-center shrink-0" aria-hidden="true" />
        <span className="truncate">Volume on {dev.name}</span>
      </p>
    )
  return (
    <div className="flex items-center gap-1 min-w-0 flex-1">
      <button onClick={v.toggleMute} aria-label={level ? 'Mute Spotify' : 'Unmute Spotify'} title={level ? 'Mute' : 'Unmute'} className="w-7 h-7 shrink-0 flex items-center justify-center text-lofi-muted hover:text-white transition-colors">
        <i className={`fa-solid ${level === 0 ? 'fa-volume-xmark' : level < 50 ? 'fa-volume-low' : 'fa-volume-high'} text-xs`} aria-hidden="true" />
      </button>
      <input
        type="range"
        min={0}
        max={100}
        step={1}
        value={level}
        onChange={(e) => v.set(Number(e.target.value))}
        aria-label={`Spotify volume on ${dev.name}`}
        title={`Volume on ${dev.name}`}
        className="radio-volume vol-grey min-w-0 flex-1"
        style={{ '--v': `${level}%` }}
      />
      <span className="w-8 shrink-0 text-right text-[10px] font-mono text-lofi-muted tabular-nums" aria-hidden="true">
        {level}%
      </span>
    </div>
  )
}

// relative age for the Spotify "Last played" kicker ('just now' | '12m ago' | '3h ago' | '2d ago')
function playedAgo(iso) {
  if (!iso) return ''
  const ms = Date.now() - Date.parse(iso)
  if (!Number.isFinite(ms) || ms < 0) return ''
  const m = Math.floor(ms / 60_000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ago`
  return `${Math.floor(h / 24)}d ago`
}

// ctl: the page's Spotify control (useSpotifyControl), shared with Ambient's bar, the lock screen and Quick actions
function SpotifyPanel({ sp, owner, wasOwner, ctl }) {
  const [, tick] = useState(0) // every second while playing, for the progress (this panel only)
  useEffect(() => {
    if (!sp?.playing) return
    const t = setInterval(() => tick((x) => x + 1), 1000)
    return () => clearInterval(t)
  }, [sp?.playing])
  const vol = useSpotifyVolume(Boolean(owner && sp?.enabled && sp.track))
  const [song, setSong] = useState(null) // the song card: { now: true } (the one playing) or an Up next / Last played track
  // first answer on its way: the now-playing row's shape (the card's height is fixed, this is just its look)
  if (sp === undefined) {
    return (
      <div aria-busy="true" className="flex items-center gap-4 mb-3">
        <span className="sr-only">Loading Spotify…</span>
        <span aria-hidden="true" className="shrink-0 w-20 h-20 rounded-xl bg-white/8 sk-pulse" />
        <div aria-hidden="true" className="min-w-0 flex-1">
          <p className="text-[9px] font-mono mb-1"><Bone w="11ch" /></p>
          <p className="text-base font-medium"><Bone w="14ch" /></p>
          <p className="text-xs"><Bone w="10ch" /></p>
        </div>
      </div>
    )
  }
  if (!sp.enabled || (!sp.track && !sp.lastPlayed)) return <SpotifyResting owner={owner} ctl={ctl} />
  // Nothing currently playing, but we know the last song played on Spotify
  if (!sp.track && sp.lastPlayed) {
    const lp = sp.lastPlayed
    const lpArtists = (lp.artists ?? []).join(', ')
    const ago = playedAgo(lp.playedAt)
    return (
      <>
        {lp.art && <div className="absolute inset-0 -z-10 bg-cover bg-center scale-125 blur-2xl opacity-20" style={{ backgroundImage: `url(${lp.art})` }} aria-hidden="true" />}
        <div className="flex items-center gap-4 mb-3">
          <button
            type="button"
            data-song-open
            onClick={() => setSong({ ...lp, last: true })}
            aria-haspopup="dialog"
            aria-label={`Last played on Spotify: ${lp.track} by ${lpArtists}. Details`}
            className="relative shrink-0 w-20 h-20 rounded-xl overflow-hidden shadow-2xl ring-1 ring-white/10 transition-transform duration-300 hover:scale-105"
          >
            {lp.art ? (
              <img src={lp.art} alt="" width={80} height={80} className="w-full h-full object-cover grayscale-[35%] opacity-85" />
            ) : (
              <span className="w-full h-full bg-lofi-surface flex items-center justify-center text-lofi-muted">
                <i className="fa-brands fa-spotify text-2xl text-[#1db954]/60" aria-hidden="true" />
              </span>
            )}
          </button>
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-[9px] font-mono uppercase tracking-widest text-lofi-muted mb-1">
              <i className="fa-brands fa-spotify text-[10px] text-[#1db954]/80 shrink-0" aria-hidden="true" />
              <span className="truncate">
                Last played{ago ? ` · ${ago}` : ''}
              </span>
            </p>
            <button
              type="button"
              onClick={() => setSong({ ...lp, last: true })}
              aria-haspopup="dialog"
              title={lp.album ?? undefined}
              className="block max-w-full text-left text-base font-medium text-white truncate hover:text-[#1db954] transition-colors"
            >
              {lp.track}
            </button>
            <p className="text-xs text-lofi-muted truncate">{lpArtists}</p>
          </div>
        </div>
        <div className="mt-auto pt-2 flex flex-col items-center gap-2">
          {owner && (
            <SpBtn big label="Resume on Spotify" icon="fa-play ml-0.5" onClick={() => ctl.act('play')} busy={ctl.busy === 'play'} />
          )}
          {!owner && wasOwner && <SignInToControl />}
          {ctl.err && <p className="text-[10px] font-mono text-red-400 text-center" role="status">{ctl.err}</p>}
          {lp.url && (
            <a
              href={lp.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-[11px] font-mono text-lofi-muted hover:text-[#1db954] transition-colors"
            >
              <i className="fa-brands fa-spotify text-xs" aria-hidden="true" /> Open on Spotify
            </a>
          )}
        </div>
        {song && <SongSheet t={song} kicker={ago ? `Last played · ${ago}` : 'Last played'} eq={false} onClosed={() => setSong(null)} />}
      </>
    )
  }
  const artists = sp.artists.join(', ')
  const pos = Math.min(sp.durationMs || 0, sp.progressMs + (sp.ageMs ?? 0) + (sp.playing ? Math.max(0, Date.now() - sp.seen) : 0))
  const next = (sp.upNext ?? []).slice(0, owner ? 2 : 3)
  const err = ctl.err ?? vol.err
  return (
    <>
      {/* ambient: the cover, blurred and faint, behind the whole card (static) */}
      {sp.art && <div className="absolute inset-0 -z-10 bg-cover bg-center scale-125 blur-2xl opacity-30" style={{ backgroundImage: `url(${sp.art})` }} aria-hidden="true" />}
      <div className="flex items-center gap-4 mb-3">
        <button
          type="button"
          data-song-open
          onClick={() => setSong({ now: true })}
          aria-haspopup="dialog"
          aria-label={`${sp.playing ? 'Now playing' : 'Paused'} on Spotify: ${sp.track} by ${artists}. Details`}
          className="relative shrink-0 w-20 h-20 rounded-xl overflow-hidden shadow-2xl ring-1 ring-white/10 transition-transform duration-300 hover:scale-105"
        >
          {sp.art ? (
            <img src={sp.art} alt="" width={80} height={80} className={`w-full h-full object-cover transition-[filter,opacity] duration-500 ${sp.playing ? '' : 'grayscale-[50%] opacity-75'}`} />
          ) : (
            <span className="w-full h-full bg-lofi-surface flex items-center justify-center text-lofi-muted">
              <i className="fa-solid fa-music text-xl" aria-hidden="true" />
            </span>
          )}
        </button>
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 text-[9px] font-mono uppercase tracking-widest text-lofi-muted mb-1">
            {sp.playing && (
              <span className="flex items-end gap-px h-2.5" aria-hidden="true">
                {['60%', '100%', '45%'].map((h, i) => (
                  <span key={i} className="w-[2px] rounded-full bg-[#1db954] origin-bottom animate-eq" style={{ height: h, animationDelay: `${i * -0.23}s` }} />
                ))}
              </span>
            )}
            <span className="truncate">
              {sp.playing ? 'Now playing' : 'Paused'}
              {vol.dev && ` · ${vol.dev.name}`}
            </span>
          </p>
          <button type="button" onClick={() => setSong({ now: true })} aria-haspopup="dialog" title={sp.album ?? undefined} className="block max-w-full text-left text-base font-medium text-white truncate hover:text-[#1db954] transition-colors">
            {sp.track}
          </button>
          <p className="text-xs text-lofi-muted truncate">{artists}</p>
        </div>
      </div>
      {sp.durationMs > 0 && (
        <div className="flex items-center gap-2 text-[10px] font-mono text-lofi-muted tabular-nums" aria-hidden="true">
          <span>{mmss(pos)}</span>
          <span className="grow h-1 rounded-full bg-white/10 overflow-hidden">
            <span className="block h-full bg-[#1db954] transition-[width] duration-1000 ease-linear" style={{ width: `${(pos / sp.durationMs) * 100}%` }} />
          </span>
          <span>{mmss(sp.durationMs)}</span>
        </div>
      )}
      {/* the owner's ⏮ ⏯ ⏭, centred; with the device known, left-aligned with its volume beside them */}
      {owner && (
        <div className={`mt-2 flex items-center ${vol.dev ? 'gap-3' : 'justify-center'}`}>
          <div className={`flex items-center shrink-0 ${vol.dev ? 'gap-1' : 'gap-5'}`}>
            <SpBtn label="Previous" icon="fa-backward-step" onClick={() => ctl.act('previous')} busy={ctl.busy === 'previous'} />
            <SpBtn
              big
              label={sp.playing ? 'Pause' : 'Play'}
              icon={sp.playing ? 'fa-pause' : 'fa-play ml-0.5'}
              onClick={() => ctl.act(sp.playing ? 'pause' : 'play')}
              busy={ctl.busy === 'play' || ctl.busy === 'pause'}
            />
            <SpBtn label="Next" icon="fa-forward-step" onClick={() => ctl.act('next')} busy={ctl.busy === 'next'} />
          </div>
          {vol.dev && <SpVolume v={vol} />}
        </div>
      )}
      {!owner && wasOwner && <SignInToControl />}
      {err && <p className="mt-1 text-[10px] font-mono text-red-400 text-center" role="status">{err}</p>}
      {next.length > 0 && !err && (
        <div className="mt-auto pt-2 min-w-0">
          <p className="text-[9px] font-mono uppercase tracking-widest text-lofi-muted mb-1">Up next</p>
          <ul className="space-y-1">
            {next.map((t, i) => (
              <li key={i}>
                <button
                  onClick={() => setSong(t)}
                  aria-haspopup="dialog"
                  aria-label={`Up next: ${t.track} by ${t.artists.join(', ')}. Details`}
                  className="w-full flex items-center gap-2 min-w-0 text-[11px] text-left rounded-md -mx-1 px-1 py-0.5 hover:bg-white/5 transition-colors"
                >
                  {t.thumb ? <img src={t.thumb} alt="" width={18} height={18} className="w-[18px] h-[18px] rounded shrink-0" /> : <i className="fa-solid fa-music text-lofi-muted w-[18px] text-center" aria-hidden="true" />}
                  <span className="text-white/80 truncate">{t.track}</span>
                  <span className="text-lofi-muted truncate shrink-[2]">· {t.artists.join(', ')}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {song && <SongSheet t={song.now ? sp : song} kicker={song.now ? (sp.playing ? 'Now playing' : 'Paused') : 'Up next'} eq={Boolean(song.now && sp.playing)} onClosed={() => setSong(null)} />}
    </>
  )
}

// the controls' place when this browser's owner login has lapsed (never for guests: they were never the owner here)
function SignInToControl() {
  return (
    <p className="mt-2 text-center text-[11px] font-mono">
      <a href={`${AUTH_URL}/?rd=${encodeURIComponent(location.href)}`} className="text-lofi-primary hover:underline inline-flex items-center gap-1.5">
        <i className="fa-solid fa-lock text-[10px]" aria-hidden="true" /> Sign in to control
      </a>
    </p>
  )
}

// Which music the ambient bar and the lock screen show: musicSource() in lib/player.js (whatever is playing wins).

// What's playing, small: in the ambient bar (variant "bar") and on the lock screen ("lock"). Spotify: cover, track, artists; the owner also gets play / pause and next (the button spins until Spotify
// confirms the change). The lock shows only music that plays: nothing at all when nothing does, and a paused Spotify
// for a minute (then it goes, unless it plays again or the track changes). Player (Tavarian's home station): Listen /
// stop for everyone, ⏭ for the owner; on the lock only while this tab listens or the station plays.
function MiniPlayer({ variant, source, sp, owner, spCtl: ctl, player, onQueue }) {
  const lock = variant === 'lock'
  // lock: how long Spotify has sat paused; re-render when the minute is up
  const [, tick] = useState(0)
  const resting = lock && sp && !sp.playing && sp.pausedAt ? Date.now() - sp.pausedAt : null
  useEffect(() => {
    if (resting == null || resting >= SP_LOCK_REST) return
    const t = setTimeout(() => tick((n) => n + 1), SP_LOCK_REST - resting + 50)
    return () => clearTimeout(t)
  }, [lock, sp?.playing, sp?.pausedAt])
  const spGone = resting != null && resting >= SP_LOCK_REST && !ctl.busy
  const eq = (on, color) => (
    <span className="max-[374px]:hidden flex items-end gap-0.5 h-4 shrink-0" aria-hidden="true">
      {[10, 16, 7, 13].map((h, i) => (
        <span key={i} className={`w-[3px] rounded-full ${color} origin-bottom ${on ? 'animate-eq' : 'scale-y-30 opacity-60'}`} style={{ height: h, animationDelay: `${i * -0.23}s` }} />
      ))}
    </span>
  )
  const box = lock ? 'glass-panel rounded-2xl p-2 pr-3 flex items-center gap-3 max-w-[calc(100vw-2rem)] font-mono text-sm text-white' : 'contents'

  if (source === 'spotify' && spOn(sp) && !spGone) {
    const artists = sp.artists.join(', ')
    return (
      <div className={box} role={lock ? 'group' : undefined} aria-label={lock ? 'Now playing' : undefined}>
        <a href={sp.url} target="_blank" rel="noopener noreferrer" className="relative shrink-0" aria-label={`${sp.playing ? 'Now playing' : 'Paused'} on Spotify: ${sp.track} by ${artists}`}>
          {sp.art ? (
            <img src={sp.art} alt="" width={36} height={36} className={`${lock ? 'w-11 h-11 rounded-xl' : 'w-8 h-8 rounded-lg'} object-cover ${sp.playing ? '' : 'opacity-70'}`} />
          ) : (
            <span className={`${lock ? 'w-11 h-11' : 'w-8 h-8'} rounded-lg bg-lofi-surface flex items-center justify-center`}>
              <i className="fa-solid fa-music text-lofi-muted" />
            </span>
          )}
          <i className="fa-brands fa-spotify absolute -bottom-1 -right-1 text-xs text-[#1db954] bg-lofi-base rounded-full" aria-hidden="true" />
        </a>
        <span className={`min-w-0 font-sans ${lock ? 'max-w-52' : 'max-sm:hidden max-w-40'}`}>
          <span className="block text-xs text-white truncate">{sp.track}</span>
          <span className="block text-[11px] text-lofi-muted truncate">{artists}</span>
        </span>
        {eq(sp.playing, 'bg-[#1db954]')}
        {owner && (
          <span className="flex items-center gap-1 shrink-0">
            <SpBtn small big label={sp.playing ? 'Pause' : 'Play'} icon={sp.playing ? 'fa-pause' : 'fa-play ml-0.5'} onClick={() => ctl.act(sp.playing ? 'pause' : 'play')} busy={ctl.busy === 'play' || ctl.busy === 'pause'} />
            <SpBtn small label="Next" icon="fa-forward-step" onClick={() => ctl.act('next')} busy={ctl.busy === 'next'} />
          </span>
        )}
        {ctl.err && <span className="text-[10px] text-red-400 whitespace-nowrap" role="status">{ctl.err}</span>}
      </div>
    )
  }

  if (source === 'tavarian' && player?.state?.song) {
    if (lock && !player.listening && player.state.status !== 'playing') return null
    return <PlayerMini p={player} owner={owner} lock={lock} box={box} eq={eq(player.listening && player.phase === 'playing', 'bg-lofi-primary')} onQueue={lock ? undefined : onQueue} />
  }

  return null // nothing playing or picked: no music on the bar / lock screen
}

// a Spotify control button; the big one is the green play / pause
function SpBtn({ label, icon, onClick, busy, big, small }) {
  return (
    <button
      onClick={onClick}
      aria-label={label}
      title={label}
      className={
        `${small ? 'w-8 h-8' : big ? 'w-10 h-10' : 'w-9 h-9'} rounded-full flex items-center justify-center transition ${
          big ? 'bg-[#1db954] text-lofi-base hover:scale-105' : 'text-lofi-muted hover:text-white'
        }`
      }
    >
      <i className={`fa-solid ${busy ? 'fa-spinner fa-spin' : icon} ${small ? 'text-xs' : big ? 'text-sm' : ''}`} aria-hidden="true" />
    </button>
  )
}

// Spotify tab with nothing to show: an empty cover frame and a line that changes now and then. No link, no controls.
const IDLE_LINES = ['Silence, mostly', 'Taking a music break', 'Probably debugging', 'Headphones off', 'Waiting for the next song']
function SpotifyResting({ owner, ctl }) {
  const { reduced } = useContext(Prefs)
  const [k, setK] = useState(0)
  useEffect(() => {
    if (reduced) return
    const t = setInterval(() => setK((i) => i + 1), 6000)
    return () => clearInterval(t)
  }, [reduced])
  return (
    <>
      <div className="grow flex items-center justify-center mb-3" aria-hidden="true">
        <div className="w-28 h-28 rounded-2xl border-2 border-dashed border-white/10 bg-lofi-base/30 flex items-center justify-center">
          <i className="fa-brands fa-spotify text-3xl text-[#1db954]/50" />
        </div>
      </div>
      <p className="text-[9px] font-mono uppercase tracking-widest text-lofi-muted text-center mb-1">Spotify · not playing</p>
      <p key={k} className="text-sm font-medium text-white/80 text-center truncate motion-safe:animate-card-in" aria-hidden="true">
        {IDLE_LINES[k % IDLE_LINES.length]}
      </p>
      <p className="text-xs text-lofi-muted text-center mb-2">nothing on right now</p>
      {owner && (
        <div className="flex flex-col items-center gap-1">
          <SpBtn big label="Resume on Spotify" icon="fa-play ml-0.5" onClick={() => ctl.act('play')} busy={ctl.busy === 'play'} />
          {ctl.err && <p className="text-[10px] font-mono text-red-400" role="status">{ctl.err}</p>}
        </div>
      )}
    </>
  )
}

// /api/private data, or null when locked. The proxy + Authelia decide who gets a 200. Only a real "no" locks it (a
// login redirect, 401 / 403, or 404: not through the proxy's location); a passing failure — the app restarting for a
// deploy (502 / 503), a rate limit, a timeout, no network — keeps the last stats and asks again, waiting longer each time
function usePrivate() {
  const [d, setD] = useState(undefined) // undefined = loading, null = locked
  const [failed, setFailed] = useState(false) // an ask failed while nothing's known yet: the stand-ins give up

  useEffect(() => {
    let alive = true, t = 0, fails = 0
    const next = (ms) => (clearTimeout(t), (t = setTimeout(tick, ms)))
    const tick = () => (document.visibilityState === 'visible' ? get() : next(5000))
    const get = async () => {
      let r = null
      try {
        r = await fetch('/api/private', { redirect: 'manual', cache: 'no-store' })
      } catch {}
      if (!alive) return
      const answer = privateAnswer(r?.status ?? 0, r?.type)
      if (answer === 'ok') {
        const data = await r.json().catch(() => null)
        if (!alive) return
        if (data) return (fails = 0), setD(data), next(5000)
      }
      if (answer === 'locked') return setD(null) // logged out / not allowed: stop (a reload after signing in starts again)
      setFailed(true)
      fails++
      next(retryIn(fails)) // (the last stats stay on screen meanwhile)
    }
    get()
    return () => {
      alive = false
      clearTimeout(t)
    }
  }, [])

  return [d, failed]
}

// The Router fan (lib/fans.js: an Arduino on the Razer's USB), the owner's only: read and set through
// /api/private/settings/fans, which always asks for the login, so a guest's page never learns it exists (a 401 / 403 /
// 404 / login redirect hides the row). A slider (sent once it rests for FAN_SEND_AFTER ms, so a drag is a few requests,
// not one per step) and a fan icon that spins with the speed. While the owner is setting a speed, polls don't move the
// slider; only the latest answer counts.
const FAN_POLL = 4000
const FAN_SEND_AFTER = 300
const FANS_URL = '/api/private/settings/fans'
function RouterFan({ className = '' }) {
  const { reduced } = useContext(Prefs)
  const [st, setSt] = useState(undefined) // undefined: loading, null: hidden, else { reachable, ok, speed }
  const [draft, setDraft] = useState(null) // the speed being set, shown until the service answers
  const [failed, setFailed] = useState(false) // the last set didn't go through
  const seq = useRef(0)
  const pending = useRef(null) // the slider's send waiting for the drag to rest

  useEffect(() => {
    let alive = true
    let t
    async function get() {
      if (document.visibilityState === 'visible') {
        try {
          const r = await fetch(FANS_URL, { cache: 'no-store', redirect: 'manual' })
          if (!alive) return
          if (r.type === 'opaqueredirect' || [401, 403, 404].includes(r.status)) return setSt(null) // not ours: stop asking
          if (r.ok) setSt(await r.json())
        } catch {} // (the last speed stays on screen meanwhile)
      }
      if (alive) t = setTimeout(get, FAN_POLL)
    }
    get()
    return () => {
      alive = false
      clearTimeout(t)
    }
  }, [])
  useEffect(() => {
    return () => clearTimeout(pending.current)
  }, [])

  async function send(speed) {
    const my = ++seq.current
    let ok = false
    try {
      const r = await fetch(FANS_URL, {
        method: 'POST',
        cache: 'no-store',
        redirect: 'manual',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ speed }),
      })
      if (my !== seq.current) return
      if (r.ok) {
        ok = true
        setSt(await r.json())
      }
    } catch {}
    if (my !== seq.current) return
    setFailed(!ok)
    setDraft(null)
  }
  // the slider moved: sent once it rests for FAN_SEND_AFTER
  function change(speed) {
    setDraft(speed)
    clearTimeout(pending.current)
    pending.current = setTimeout(() => {
      pending.current = null
      send(speed)
    }, FAN_SEND_AFTER)
  }

  if (!st) return null
  const live = st.reachable && st.ok
  const status = !st.reachable ? (
    <span className="text-red-400">offline</span>
  ) : !st.ok ? (
    <span className="text-amber-300">Arduino not answering</span>
  ) : failed ? (
    <span className="text-red-400" role="status">couldn&apos;t set the speed</span>
  ) : null
  const v = draft ?? st.speed ?? 0
  const spin = live && v > 0 && !reduced

  return (
    <section aria-label="Router fan" className={`flex flex-col gap-2 ${className}`}>
      <div className="flex items-center justify-between gap-3">
        <p className="flex flex-wrap items-center gap-2 min-w-0 text-[10px] font-mono text-lofi-muted">
          <i
            className={`fa-solid fa-fan text-xs text-lofi-primary ${spin ? 'fa-spin' : ''}`}
            style={spin ? { '--fa-animation-duration': `${(0.4 + ((100 - v) / 100) * 2.4).toFixed(2)}s` } : undefined}
            aria-hidden="true"
          />
          <span className="text-lofi-text/80 uppercase tracking-widest">Router fan</span>
          {status}
        </p>
        <span className="text-sm text-white font-medium tabular-nums" aria-hidden="true">
          {st.speed == null && draft == null ? '--' : `${v}%`}
        </span>
      </div>
      <input
        type="range"
        min={0}
        max={100}
        step={1}
        value={v}
        disabled={!live}
        onChange={(e) => change(Number(e.target.value))}
        aria-label="Router fan speed"
        aria-valuetext={`${v}%`}
        className={`radio-volume w-full transition-opacity ${live ? '' : 'opacity-40'}`}
        style={{ '--v': `${v}%` }}
      />
    </section>
  )
}

// The Hub's second row: host stats when unlocked, otherwise a sign-in line. Internal services render inside Services.
function Server({ d, failed, owner }) {
  const { unit } = useContext(Prefs)
  // next visit's skeleton: locked (0), or how many machines, and which show watts
  const hosts = d === undefined ? null : d ? 1 + (d.hosts?.length ?? 0) : 0
  const power = d ? [Boolean(d.stats?.power), ...(d.hosts ?? []).map((h) => Boolean(h.stats?.power))].slice(0, SK_MAX.hosts).join() : ''
  useEffect(() => {
    if (hosts != null) rememberShape({ hosts, power: power ? power.split(',').map((b) => b === 'true') : [] })
  }, [hosts, power])
  if (d === undefined) return failed ? null : <ServerSkeleton />
  const here = encodeURIComponent(location.href)

  if (!d) {
    return (
      <div className="z-10 border-t border-white/5 pt-4 flex items-center justify-between gap-4">
        <p className="text-xs font-mono text-lofi-muted flex items-center gap-3 min-w-0">
          <i className="fa-solid fa-lock text-lofi-primary" aria-hidden="true" />
          <span className="truncate">Server &amp; internal apps</span>
        </p>
        <a
          href={`${AUTH_URL}/?rd=${here}`}
          aria-label="Sign in to see server status and internal services"
          className="shrink-0 text-xs font-mono text-lofi-primary bg-lofi-primary/10 hover:bg-lofi-primary/20 px-3 py-2 rounded-full border border-lofi-primary/20 transition-colors"
        >
          Sign in
        </a>
      </div>
    )
  }

  // this server, then the other machines from HOST_AGENTS (agent/ in this repo)
  const all = [{ name: d.name ?? 'Server', st: d.stats ?? {} }, ...(d.hosts ?? []).map((h) => ({ name: h.name, st: h.stats ?? {}, offline: !h.stats }))]
  const tiles = all.map((h, i) => <HostStats key={`${i}:${h.name}`} name={h.name} st={h.st} offline={h.offline} unit={unit} />)
  // the gaming PC (PC_URL, lib/pc.js) under the machines; nothing while its relay doesn't answer
  const pc = d.pc?.reachable && <GamingPc pc={d.pc} unit={unit} owner={owner} />
  // the nightly backup (BACKUP_URL, lib/backup.js): sizes on the SSD and R2 and their history; "service offline" in red
  // when backupd doesn't answer (a backup that silently stopped is the thing to notice), nothing while it's not set up
  const backup = d.backup && <BackupBlock b={d.backup} />
  // the Router fan: the owner's only (it hides itself while FAN_URL is off or the login says no)
  if (all.length === 1) return <section aria-label="Server" className="z-10 border-t border-white/5 pt-4 flex flex-col gap-3">{tiles}{pc}{backup}{owner && <RouterFan />}</section>
  // 2+ machines: a compact table while the Hub is narrow (the 2xl side column), so Weather still fits below it on a
  // 1080p screen; the tiles once it is wide
  return (
    <section aria-label="Server" className="z-10 border-t border-white/5 pt-4">
      <HostTable hosts={all} unit={unit} />
      <div className="hidden @lg:flex flex-col gap-3">{tiles}</div>
      {pc && <div className="mt-3">{pc}</div>}
      {backup && <div className="mt-3">{backup}</div>}
      {owner && <RouterFan className="mt-3" />}
    </section>
  )
}

// The Hub's second row while /api/private is on its way, in the shape it had last time (lib/skeleton.js: the CSS keeps
// the sign-in line, or the machines' table / tiles with as many rows as there were). The real parts with stand-ins
const SK_HOSTS = Array.from({ length: SK_MAX.hosts }, (_, i) => ({ name: '', st: {}, i }))
function ServerSkeleton() {
  return (
    <>
      <div aria-hidden="true" className="sk-locked z-10 border-t border-white/5 pt-4 flex items-center justify-between gap-4">
        <p className="text-xs font-mono flex items-center gap-3 min-w-0"><Bone w="1.2em" /><Bone w="22ch" /></p>
        <span className="shrink-0 text-xs font-mono px-3 py-2 rounded-full border border-white/5 bg-white/5 sk-pulse"><span className="invisible">Sign in</span></span>
      </div>
      <section aria-label="Server" aria-busy="true" className="sk-priv z-10 border-t border-white/5 pt-4">
        <span className="sr-only">Loading server status…</span>
        <div aria-hidden="true">
          <HostTable hosts={SK_HOSTS} skel className="sk-host-table" />
          <div className="sk-host-tiles hidden @lg:flex flex-col gap-3">
            {SK_HOSTS.map((h) => <HostStats key={h.i} skel name="" st={{}} i={h.i} />)}
          </div>
        </div>
      </section>
    </>
  )
}

// the table's columns say GB, so the cells fit a number only
const gbNum = (x) => (x ? (x.used / GB).toFixed(1) : '--')

// One row per machine: name (uptime / load in its title, ⚡ watts under it), then CPU, RAM, temp, disk with thin bars
// skel: the skeleton's (stand-ins for the values; each row's cells carry data-sk-host, its index, for the CSS)
function HostTable({ hosts, unit, skel = false, className = '' }) {
  // label / more: read by screen readers only (the header row is hidden from them)
  const cell = (value, pct, title, label, more = '', i) => (
    <div className="min-w-0" title={title} data-sk-host={skel ? i : undefined}>
      <div className="text-sm text-white font-medium truncate">
        {skel ? <Bone w="3.5ch" /> : <>
          <span className="sr-only">{label} </span>
          {value}
          {more && <span className="sr-only">{more}</span>}
        </>}
      </div>
      {skel ? <div className="h-1 mt-1 rounded-full bg-lofi-base/60" /> : pct != null && (
        <div className="h-1 mt-1 rounded-full bg-lofi-base/60 overflow-hidden" aria-hidden="true">
          <div className={`h-full rounded-full transition-all duration-500 ${pct > 85 ? 'bg-red-400' : 'bg-lofi-primary'}`} style={{ width: `${Math.min(100, pct)}%` }} />
        </div>
      )}
    </div>
  )
  return (
    <div className={`@lg:hidden grid grid-cols-[auto_repeat(4,minmax(0,1fr))] items-center gap-x-3 gap-y-2.5 font-mono ${className}`}>
      {['', 'CPU', 'RAM GB', 'Temp', 'Disk GB'].map((l) => (
        <div key={l} aria-hidden="true" className="text-[10px] text-lofi-muted uppercase tracking-wider">{l}</div>
      ))}
      {hosts.map(({ name, st, offline }, i) => skel ? (
        <Fragment key={i}>
          <div className="min-w-0 text-[10px]" data-sk-host={i}>
            <p className="flex items-center gap-1.5 uppercase tracking-widest"><Bone w="8ch" /></p>
            <p><Bone w="5ch" /></p>
          </div>
          {[0, 1, 2, 3].map((k) => <Fragment key={k}>{cell(null, null, undefined, '', '', i)}</Fragment>)}
        </Fragment>
      ) : (
        <Fragment key={`${i}:${name}`}>
          <div
            className="min-w-0 text-[10px] text-lofi-muted"
            title={offline ? `${name}: its agent did not answer` : `up ${st.uptime == null ? '--' : dur(st.uptime)} · load ${st.load ? st.load.map((n) => n.toFixed(2)).join(' ') : '--'}`}
          >
            <p className="flex items-center gap-1.5 text-lofi-text/80 uppercase tracking-widest max-w-28">
              <i className="fa-solid fa-microchip" aria-hidden="true" /> <span className="truncate">{name}</span>
            </p>
            {offline ? (
              <p className="text-red-400">offline</p>
            ) : st.power ? (
              <p title={powerTitle(st.power)} className="text-yellow-200">
                <i className="fa-solid fa-bolt text-yellow-300" aria-hidden="true" /> <span className="sr-only">power </span>
                {st.power.watts} W
              </p>
            ) : (
              <p>up {st.uptime == null ? '--' : dur(st.uptime)}</p>
            )}
          </div>
          <div className={`contents ${offline ? '[&>*]:opacity-40' : ''}`}>
            {cell(st.cpu == null ? '--' : `${st.cpu}%`, st.cpu, 'CPU', 'CPU')}
            {cell(gbNum(st.mem), pctOf(st.mem), `RAM ${pctOf(st.mem) ?? '--'}% · ${gb(st.mem)}`, 'RAM', ` GB, ${pctOf(st.mem) ?? '--'}%`)}
            {cell(st.temp == null ? 'n/a' : `${toUnit(st.temp, unit)}°${unit}`, st.temp, 'Temp', 'Temp')}
            {cell(gbNum(st.disk), pctOf(st.disk), `Disk ${pctOf(st.disk) ?? '--'}% · ${gb(st.disk)}`, 'Disk', ` GB, ${pctOf(st.disk) ?? '--'}%`)}
          </div>
        </Fragment>
      ))}
    </div>
  )
}

// tooltip for the ⚡ badge
const powerTitle = (p) =>
  `CPU ${p.cpu ?? '--'} W + RAM ${p.ram ?? '--'} W, measured by the CPU (10 s average)${p.extra ? ` + ${p.extra} W estimated (EXTRA_WATTS)` : ''}. The whole PC at the wall uses more.`

// One machine: uptime / load / ⚡ watts line, then CPU, RAM, temp, disk tiles. offline: its agent didn't answer.
// skel: the skeleton's (stand-ins; data-sk-host = i, for the CSS)
function HostStats({ name, st, offline, unit, skel = false, i }) {
  if (skel) {
    const b = <Bone w="5ch" />
    return (
      <div className="flex flex-col gap-3" data-sk-host={i}>
        <div className="flex flex-wrap justify-between items-center gap-x-4 gap-y-1 text-[10px] font-mono">
          <p className="flex items-center gap-2">
            <Bone w="1.2em" /><Bone w="8ch" /><Bone w="24ch" />
            <span className="sk-power inline-flex items-center gap-1 rounded-full border border-white/5 px-2 py-0.5"><Bone w="5ch" /></span>
          </p>
        </div>
        <div className="grid grid-cols-4 gap-2 @lg:gap-3">
          {['fa-gauge', 'fa-memory', 'fa-temperature-half', 'fa-hard-drive'].map((icon) => (
            <Stat key={icon} fit icon={`${icon} text-lofi-muted/40`} label={<Bone w="6ch" />} value={b} pct={0} />
          ))}
        </div>
      </div>
    )
  }
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap justify-between items-center gap-x-4 gap-y-1 text-[10px] font-mono text-lofi-muted">
        <p className="flex items-center gap-2">
          <i className="fa-solid fa-microchip text-lofi-text/80" aria-hidden="true" />
          <span className="text-lofi-text/80 uppercase tracking-widest">{name}</span>
          {offline ? (
            <span className="text-red-400">offline</span>
          ) : (
            <span>
              up {st.uptime == null ? '--' : dur(st.uptime)} · load {st.load ? st.load.map((n) => n.toFixed(2)).join(' ') : '--'}
            </span>
          )}
          {st.power && !offline && (
            <span
              title={powerTitle(st.power)}
              className="inline-flex items-center gap-1 rounded-full border border-yellow-300/30 bg-yellow-300/10 px-2 py-0.5 text-yellow-200 shadow-[0_0_12px_-4px] shadow-yellow-300/60"
            >
              <i className="fa-solid fa-bolt text-yellow-300" aria-hidden="true" />
              <span className="sr-only">power </span>
              {st.power.watts} W
            </span>
          )}
        </p>
      </div>
      {/* narrow: four across, no icons */}
      <div className={`grid grid-cols-4 gap-2 @lg:gap-3 ${offline ? 'opacity-40' : ''}`}>
        <Stat fit icon="fa-gauge text-lofi-primary" label="CPU" value={st.cpu == null ? '--' : `${st.cpu}%`} pct={st.cpu} />
        <Stat fit icon="fa-memory text-blue-400" label={`RAM ${pctOf(st.mem) ?? '--'}%`} value={gbUsed(st.mem)} title={gb(st.mem)} pct={pctOf(st.mem)} />
        <Stat fit icon="fa-temperature-half text-lofi-secondary" label="Temp" value={st.temp == null ? 'n/a' : `${toUnit(st.temp, unit)}°${unit}`} pct={st.temp} />
        <Stat fit icon="fa-hard-drive text-emerald-400" label={`Disk ${pctOf(st.disk) ?? '--'}%`} value={gbUsed(st.disk)} title={gb(st.disk)} pct={pctOf(st.disk)} />
      </div>
    </div>
  )
}

// The gaming PC: its Moni telemetry (github.com/thewind121212/moni) through moni-relay on this host (lib/pc.js). On:
// up / fan line, then CPU, RAM, GPU, Power tiles (CPU / GPU temperature in the tile's label, like "RAM 60%"), and Turn
// off for the owner (a second click within a few seconds confirms; Windows shuts down at once). Off: just the line, a quiet
// "off · last seen" (it isn't meant to run 24/7, so off is normal, not an error; no tiles: old numbers would only push the card down), and Wake (Wake-on-LAN) for the owner;
// anyone else gets "Sign in to wake". Both go through
// /api/private/settings, which always asks for the login, even on the LAN where these numbers are open.
function GamingPc({ pc, unit, owner }) {
  const [wake, setWake] = useState('idle') // idle | sending | sent | failed | login
  const [off, setOff] = useState('idle') // idle | confirm | sending | sent | failed | login
  useEffect(() => {
    if (pc.online) setWake('idle')
    else setOff('idle')
  }, [pc.online])
  useEffect(() => {
    if (off !== 'confirm') return
    const id = setTimeout(() => setOff('idle'), 4000) // an unanswered "Turn off now?" goes back
    return () => clearTimeout(id)
  }, [off])
  const st = pc.stats ?? {}
  const t = (c) => (c == null ? '--' : `${Math.round(toUnit(c, unit))}°${unit}`)
  const pctText = (v) => (v == null ? '--' : `${Math.round(v)}%`)
  const waking = !pc.online && (pc.waking || wake === 'sent')
  const stopping = pc.online && (pc.stopping || off === 'sent')

  // -> 'sent' | 'login' (a login redirect / 401: the session ended; 403 / 404: not the owner here) | 'failed'
  async function send(action) {
    try {
      const r = await fetch('/api/private/settings/pc', {
        method: 'POST',
        cache: 'no-store',
        redirect: 'manual',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action }),
      })
      if (r.ok) return 'sent'
      return r.type === 'opaqueredirect' || [401, 403, 404].includes(r.status) ? 'login' : 'failed'
    } catch {
      return 'failed'
    }
  }
  const sendWake = async () => (setWake('sending'), setWake(await send('wake')))
  const sendOff = async () => {
    if (off !== 'confirm') return setOff('confirm')
    setOff('sending')
    setOff(await send('off'))
  }

  const pill = 'shrink-0 inline-flex items-center gap-1.5 text-xs font-mono px-3 py-1.5 rounded-full border transition-colors disabled:opacity-60'
  const offAction = !pc.online || !pc.canOff || !owner ? null : off === 'login' ? (
    <a href={signIn()} aria-label="Sign in to turn off the gaming PC" className={`${pill} text-lofi-primary bg-lofi-primary/10 hover:bg-lofi-primary/20 border-lofi-primary/20`}>
      Sign in to turn off
    </a>
  ) : (
    <button
      type="button"
      onClick={sendOff}
      disabled={off === 'sending' || stopping}
      aria-label={off === 'confirm' ? 'Confirm: turn off the gaming PC now' : 'Turn off the gaming PC'}
      className={`${pill} ${
        off === 'confirm' || off === 'sending'
          ? 'text-red-300 bg-red-500/15 hover:bg-red-500/25 border-red-400/30'
          : 'text-lofi-muted hover:text-lofi-text bg-lofi-text/5 hover:bg-lofi-text/10 border-lofi-text/10'
      }`}
    >
      <i className={`fa-solid ${off === 'sending' || stopping ? 'fa-spinner fa-spin' : 'fa-power-off'}`} aria-hidden="true" />
      {stopping ? 'Turning off…' : off === 'confirm' || off === 'sending' ? 'Turn off now?' : off === 'failed' ? 'Retry turn off' : 'Turn off'}
    </button>
  )

  const action = pc.online ? offAction : !pc.canWake ? null : owner && wake !== 'login' ? (
    <button
      type="button"
      onClick={sendWake}
      disabled={wake === 'sending' || waking}
      aria-label="Wake the gaming PC (Wake-on-LAN)"
      className="shrink-0 inline-flex items-center gap-1.5 text-xs font-mono text-lofi-primary bg-lofi-primary/10 hover:bg-lofi-primary/20 disabled:opacity-60 disabled:hover:bg-lofi-primary/10 px-3 py-1.5 rounded-full border border-lofi-primary/20 transition-colors"
    >
      <i className={`fa-solid ${wake === 'sending' || waking ? 'fa-spinner fa-spin' : 'fa-power-off'}`} aria-hidden="true" />
      {waking ? 'Waking…' : wake === 'failed' ? 'Retry wake' : 'Wake'}
    </button>
  ) : (
    <a
      href={signIn()}
      aria-label="Sign in to wake the gaming PC"
      className="shrink-0 text-xs font-mono text-lofi-primary bg-lofi-primary/10 hover:bg-lofi-primary/20 px-3 py-1.5 rounded-full border border-lofi-primary/20 transition-colors"
    >
      Sign in to wake
    </a>
  )

  return (
    <section aria-label="Gaming PC" className="flex flex-col gap-3">
      <div className="flex flex-wrap justify-between items-center gap-x-4 gap-y-2 text-[10px] font-mono text-lofi-muted">
        <p className="flex flex-wrap items-center gap-2 min-w-0">
          <i className="fa-solid fa-desktop text-lofi-text/80" aria-hidden="true" />
          <span className="text-lofi-text/80 uppercase tracking-widest">Gaming PC</span>
          {stopping ? (
            <span className="text-amber-300" role="status">turning off…</span>
          ) : pc.online ? (
            <span>
              up {st.up == null ? '--' : dur(st.up)}
              {st.fan != null && ` · fan ${Math.round(st.fan)} rpm`}
            </span>
          ) : waking ? (
            <span className="text-amber-300" role="status">waking…</span>
          ) : (
            <span>
              <span>off</span>
              {pc.lastSeen && pc.lastSeen !== 'never' && ` · last seen ${pc.lastSeen}`}
            </span>
          )}
        </p>
        {action}
      </div>
      {pc.online && (
      <div className="grid grid-cols-4 gap-2 @lg:gap-3">
        <Stat fit icon="fa-microchip text-lofi-primary" label={`CPU ${t(st.ct)}`} value={pctText(st.cpu)} pct={st.cpu ?? 0} />
        <Stat fit icon="fa-memory text-blue-400" label="RAM" value={pctText(st.ram)} title={st.ramgb == null ? undefined : `of ${Math.round(st.ramgb)} GB`} pct={st.ram ?? 0} />
        <Stat fit icon="fa-display text-emerald-400" label={`GPU ${t(st.gt)}`} value={pctText(st.gpu)} title={st.vram == null ? undefined : `VRAM ${st.vram.toFixed(1)} / ${Math.round(st.vramgb ?? 0)} GB`} pct={st.gpu ?? 0} />
        <Stat
          fit
          icon="fa-bolt text-yellow-300"
          label="Power"
          value={st.sysw == null ? '--' : `${Math.round(st.sysw)} W`}
          title={pc.parts ? 'CPU + GPU packages, measured by the chips. The whole PC at the wall uses more.' : 'Whole PC, from its power supply'}
        />
      </div>
      )}
    </section>
  )
}
