import type { TorrentStatus } from '@shared/types'

export function bytes(n: number | undefined, digits?: number): string {
  if (n === undefined || !Number.isFinite(n)) return '–'
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  let i = 0
  let v = n
  while (Math.abs(v) >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  const d = digits ?? (i === 0 ? 0 : v < 10 ? 2 : v < 100 ? 1 : 0)
  return `${v.toLocaleString('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d })} ${units[i]}`
}

export function speed(n: number | undefined, zero = '–'): string {
  if (!n || n < 1) return zero
  return `${bytes(n)}/s`
}

export function pct(p: number, digits = 1): string {
  return `${(p * 100).toLocaleString('de-DE', { minimumFractionDigits: digits, maximumFractionDigits: digits })} %`
}

export function eta(ms: number): string {
  if (ms === 0) return '–'
  if (!Number.isFinite(ms)) return '∞'
  const s = Math.round(ms / 1000)
  if (s < 60) return `${s} s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m} min ${s % 60} s`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h} h ${m % 60} min`
  return `${Math.floor(h / 24)} T ${h % 24} h`
}

export function dateTime(t?: number): string {
  if (!t) return '–'
  return new Date(t).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'medium' })
}

/** Uhrzeit mit Millisekunden, für Logs */
export function clock(t: number): string {
  const d = new Date(t)
  const pad = (n: number, l = 2) => String(n).padStart(l, '0')
  const sub = Math.floor((t % 1) * 1000)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}${sub ? `·${pad(sub, 3)}` : ''}`
}

export function num(n: number, digits = 0): string {
  return n.toLocaleString('de-DE', { minimumFractionDigits: digits, maximumFractionDigits: digits })
}

/** Kompakte Zahl für Achsen: 0 / 1.000 / 10K / 2,5M */
export function compact(n: number): string {
  if (Math.abs(n) < 10_000) return num(n)
  return new Intl.NumberFormat('de-DE', { notation: 'compact', maximumFractionDigits: 1 }).format(n)
}

/** Bytes/s für Achsen */
export function axisSpeed(n: number): string {
  if (n <= 0) return '0'
  return bytes(n, n >= 1024 * 1024 * 10 || (n >= 10 * 1024 && n < 1024 * 1024) ? 0 : 1)
}

export const STATUS_LABEL: Record<TorrentStatus, string> = {
  metadata: 'Metadaten',
  checking: 'Prüfe',
  downloading: 'Lädt',
  stalled: 'Wartet auf Peers',
  seeding: 'Seeding',
  done: 'Fertig',
  paused: 'Pausiert',
  queued: 'Warteschlange',
  retrying: 'Neuer Versuch',
  error: 'Fehler'
}

/** Statusfarben: reserviert, immer mit Text/Icon kombiniert */
export const STATUS_COLOR: Record<TorrentStatus, string> = {
  metadata: '#9c9c9c',
  checking: '#fbb315',
  downloading: '#338ced',
  stalled: '#f18a59',
  seeding: '#0aac23',
  done: '#0aac23',
  paused: '#9c9c9c',
  queued: '#9c9c9c',
  retrying: '#fbb315',
  error: '#dc3c3d'
}

/** Windows zeigt keine Flaggen-Emojis – daher der zweistellige Ländercode */
export function countryFlag(code?: string): string {
  return code && code !== '??' ? code.toUpperCase() : '–'
}

export function countryName(code?: string): string {
  if (!code || code === '??') return 'Unbekannt'
  try {
    return new Intl.DisplayNames(['de'], { type: 'region' }).of(code) ?? code
  } catch {
    return code
  }
}

export function fileKind(mime: string, name: string): 'video' | 'audio' | 'image' | 'text' | 'pdf' | 'zip' | 'other' {
  const n = name.toLowerCase()
  if (mime.startsWith('video/') || /\.(mkv|mp4|webm|m4v|mov|avi)$/.test(n)) return 'video'
  if (mime.startsWith('audio/') || /\.(mp3|flac|ogg|opus|wav|m4a|aac)$/.test(n)) return 'audio'
  if (mime.startsWith('image/')) return 'image'
  if (mime === 'application/pdf') return 'pdf'
  if (/\.zip$/.test(n)) return 'zip'
  if (
    mime.startsWith('text/') ||
    /\.(nfo|txt|md|json|xml|yml|yaml|ini|cfg|log|srt|vtt|ass|sub|cue|m3u|sfv|sha256|md5|js|ts|py|c|cpp|h|rs|go|java|sh|bat|ps1|html|css)$/.test(n)
  )
    return 'text'
  return 'other'
}
