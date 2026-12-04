'use client'

// What the page's sound sources share (the Tavarian tab's Listen, app/player.js; the Sounds, app/sounds.js):
// - useVolume: the music volume (one slider, one mute), kept in this browser. iOS Safari ignores volume from the page
//   (hardware buttons only): there fixedVolume is true and no slider is drawn.
// - the Media Session (media keys, headphones, the phone's lock screen): one set of handlers for the page, claimed by the
//   source that last started.
// - silentWav: two seconds of silence, looped by the Player to keep a locked phone's audio going.
import { useEffect, useState } from 'react'
import { load, save } from './settings'

export function useMounted() {
  const [on, setOn] = useState(false)
  useEffect(() => void setOn(true), [])
  return on
}

export function useVolume() {
  const [volume, setVolume] = useState(50)
  const [muted, setMuted] = useState(false)
  const [fixedVolume, setFixedVolume] = useState(false)
  const [ready, setReady] = useState(false) // the saved level and the device's rule are read (stand-ins till then)
  useEffect(() => {
    const v = Number(load('volume', 50))
    if (v >= 0 && v <= 100) setVolume(v)
    const probe = document.createElement('audio')
    probe.volume = 0.5
    const fixed = probe.volume !== 0.5
    setFixedVolume(fixed)
    setReady(true)
  }, [])
  function setLevel(v) {
    const x = Math.max(0, Math.min(100, Math.round(v)))
    setVolume(x)
    setMuted(false)
    save('volume', x)
  }
  const toggleMute = () => setMuted((m) => !m)
  return { volume, muted, fixedVolume, ready, setLevel, toggleMute }
}

const MEDIA_ACTIONS = ['play', 'pause', 'stop', 'nexttrack', 'previoustrack', 'seekto']
let mediaOwner = null
export const mediaSessionOwner = () => mediaOwner
export function claimMediaSession(owner, handlers) {
  mediaOwner = owner
  const ms = typeof navigator !== 'undefined' && navigator.mediaSession
  if (!ms) return
  for (const k of MEDIA_ACTIONS) {
    try {
      ms.setActionHandler(k, handlers?.[k] ?? null)
    } catch {}
  }
}

// Two seconds of silent WAV (8 kHz, 8-bit mono; made once), looped by the Player while a phone's audio has to keep
// going with nothing to play. Two seconds, not a tenth: a locked iPhone keeps the page running for it, and a tiny clip
// restarted its audio pipeline ten times a second the whole time
let silent = null
export function silentWav() {
  if (silent) return silent
  const n = 16000
  const b = new Uint8Array(44 + n)
  const v = new DataView(b.buffer)
  const str = (o, t) => [...t].forEach((c, i) => (b[o + i] = c.charCodeAt(0)))
  str(0, 'RIFF'), v.setUint32(4, 36 + n, true), str(8, 'WAVEfmt '), v.setUint32(16, 16, true), v.setUint16(20, 1, true)
  v.setUint16(22, 1, true), v.setUint32(24, 8000, true), v.setUint32(28, 8000, true), v.setUint16(32, 1, true), v.setUint16(34, 8, true)
  str(36, 'data'), v.setUint32(40, n, true), b.fill(128, 44)
  let bin = ''
  for (let i = 0; i < b.length; i += 4096) bin += String.fromCharCode(...b.subarray(i, i + 4096))
  return (silent = `data:audio/wav;base64,${btoa(bin)}`)
}
