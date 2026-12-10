import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { DEFAULT_CATEGORIES, DEFAULT_EXTRA_TRACKERS, LOG_BUFFER_MAX, clampCacheSlots, clampLogBuffer, type FilePriority, type Settings } from '../shared/types'
import { isTransientFsError, type ErrorKind } from './resilience'
import { sanitizeCountryCounts, type CountryCounts } from './engine/countryTally'

/** Persistenter Zustand eines Torrents (überlebt Neustarts). */
export interface TorrentRecord {
  infoHash: string
  name: string
  magnetURI: string
  /** Pfad zur gespeicherten .torrent-Datei, sobald Metadaten vorliegen */
  torrentFile?: string
  path: string
  addedAt: number
  completedAt?: number
  category: string
  tags: string[]
  sequential: boolean
  priorities?: FilePriority[]
  selectAfterMetadata?: boolean
  userPaused: boolean
  /** Automatisch angehalten (Warteschlange) */
  queued: boolean
  /** Grund, warum angehalten wurde (z. B. Seed-Ziel) */
  pausedReason?: string
  queuePos: number
  /** Base64-Bitfield für schnelles Fortsetzen */
  bitfield?: string
  /** Stand, dessen Daten nachweislich per fsync auf der Platte sind (für Fortsetzen nach Absturz) */
  syncedBitfield?: string
  /** Summen über alle Sitzungen */
  uploadedTotal: number
  downloadedTotal: number
  seedingSince?: number
  length?: number
  /** Zuletzt bekannter Fortschritt (für angehaltene Torrents) */
  progress?: number
  wanted?: number
  downloadedBytes?: number
  numPieces?: number
  pieceLength?: number
  error?: string
  /** Art des letzten Fehlers – entscheidet über automatische Wiederaufnahme */
  errorKind?: ErrorKind
  /** Anzahl automatischer Neustarts seit dem letzten erfolgreichen Lauf */
  retryCount?: number
  /** Zeitpunkt des nächsten automatischen Neustarts */
  retryAt?: number
  /** Automatisch pausiert (z. B. Speicherplatz knapp) – wird automatisch fortgesetzt */
  autoPaused?: 'disk'
}

export interface Totals {
  downloaded: number
  uploaded: number
  day: string
  todayDownloaded: number
  todayUploaded: number
  /** Kumulierte Peer-Verbindungen je Land (seit `countriesSince`) */
  countries?: CountryCounts
  /** Beginn der Länderzählung (erster Start damit oder letztes Zurücksetzen) */
  countriesSince?: number
}

export function defaultSettings(downloadsDir: string): Settings {
  return {
    downloadDir: downloadsDir,
    askSaveLocation: true,
    recentDirs: [],
    completedDir: '',
    moveOnComplete: false,
    downloadLimit: 0,
    uploadLimit: 0,
    schedule: { enabled: false, from: '08:00', to: '18:00', days: [1, 2, 3, 4, 5], downloadLimit: 2048, uploadLimit: 256 },
    maxActiveDownloads: 4,
    torrentPort: 0,
    dht: true,
    lsd: true,
    utp: true,
    natUpnp: true,
    maxConnsPerTorrent: 100,
    extraTrackersEnabled: true,
    extraTrackers: [...DEFAULT_EXTRA_TRACKERS],
    verifyOnComplete: false,
    downloadOnly: false,
    seedRatioLimit: 0,
    seedTimeLimit: 0,
    notifyOnComplete: true,
    openFolderOnComplete: false,
    soundOnComplete: true,
    watchClipboard: true,
    minimizeToTray: true,
    storeCacheSlots: 0,
    minFreeSpaceMB: 500,
    categories: [...DEFAULT_CATEGORIES],
    log: { disk: true, wire: true, wireBlocks: true, dht: false, bufferSize: LOG_BUFFER_MAX, toFile: true, retainDays: 7 }
  }
}

function readJson<T>(file: string): T | null {
  try {
    const text = readFileSync(file, 'utf8')
    if (!text.trim()) return null
    return JSON.parse(text) as T
  } catch {
    return null
  }
}

/** Kurzes synchrones Warten (nur für wenige Millisekunden bei Wiederholungen) */
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/** Führt eine fs-Operation synchron aus und wiederholt sie bei kurzzeitigen Sperren (Virenscanner). */
function fsRetrySync<T>(fn: () => T, attempts = 5): T {
  for (let i = 1; ; i++) {
    try {
      return fn()
    } catch (err) {
      if (i >= attempts || !isTransientFsError(err)) throw err
      sleepSync(20 * 2 ** i)
    }
  }
}

/**
 * Schreibt atomar: erst in eine temporäre Datei, dann wird die bisherige Datei zu .bak
 * und die neue an ihre Stelle verschoben. So gibt es nach einem Absturz immer
 * entweder die neue oder die letzte gute Version.
 */
function writeJson(file: string, data: unknown): void {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  fsRetrySync(() => writeFileSync(tmp, JSON.stringify(data, null, 2)))
  if (existsSync(file)) fsRetrySync(() => renameSync(file, `${file}.bak`))
  fsRetrySync(() => renameSync(tmp, file))
}

/** Liest eine JSON-Datei; ist sie kaputt oder fehlt, wird die Sicherung (.bak) verwendet. */
function readJsonWithBackup<T>(file: string, onNote: (msg: string) => void): T | null {
  const main = readJson<T>(file)
  if (main !== null) return main
  const bak = readJson<T>(`${file}.bak`)
  if (bak !== null) {
    onNote(`${basename(file)} war ${existsSync(file) ? 'beschädigt' : 'nicht vorhanden'} – Sicherung (.bak) geladen`)
    if (existsSync(file)) {
      try {
        copyFileSync(file, `${file}.corrupt-${Date.now()}`)
      } catch {
        /* nur zur Analyse */
      }
    }
  }
  return bak
}

/** Übernimmt nur gespeicherte Werte, deren Typ zum Standardwert passt (schützt vor kaputten Einstellungen). */
function mergeTyped<T extends object>(defaults: T, saved: unknown): T {
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return { ...defaults }
  const out = { ...defaults } as Record<string, unknown>
  for (const [k, v] of Object.entries(saved as Record<string, unknown>)) {
    const d = (defaults as Record<string, unknown>)[k]
    if (d === undefined) continue
    if (Array.isArray(d) ? Array.isArray(v) : typeof v === typeof d && v !== null) {
      if (typeof v === 'number' && !Number.isFinite(v)) continue
      out[k] = v
    }
  }
  return out as T
}

function isValidRecord(r: unknown): r is TorrentRecord {
  const x = r as Partial<TorrentRecord> | null
  return (
    !!x &&
    typeof x === 'object' &&
    typeof x.infoHash === 'string' &&
    /^[0-9a-f]{40}$/i.test(x.infoHash) &&
    typeof x.path === 'string' &&
    x.path.length > 0 &&
    typeof x.magnetURI === 'string'
  )
}

export class Persistence {
  readonly settingsFile: string
  readonly sessionFile: string
  readonly torrentsDir: string
  readonly logsDir: string
  /** Meldungen (z. B. Backup geladen, Schreibfehler) – wird von der App mit dem LogBus verbunden */
  onNote: (level: 'info' | 'warn' | 'error', msg: string) => void = () => {}
  private pendingNotes: { level: 'info' | 'warn' | 'error'; msg: string }[] = []
  private lastWriteError = 0

  constructor(public readonly dir: string) {
    this.settingsFile = join(dir, 'settings.json')
    this.sessionFile = join(dir, 'session.json')
    this.torrentsDir = join(dir, 'torrents')
    this.logsDir = join(dir, 'logs')
    mkdirSync(this.torrentsDir, { recursive: true })
  }

  private note(level: 'info' | 'warn' | 'error', msg: string): void {
    this.pendingNotes.push({ level, msg })
    this.flushNotes()
  }

  /** Meldungen, die vor dem Verbinden mit dem LogBus entstanden sind, nachreichen */
  flushNotes(): void {
    const notes = this.pendingNotes.splice(0)
    for (const n of notes) {
      try {
        this.onNote(n.level, n.msg)
      } catch {
        /* ignorieren */
      }
    }
  }

  /** Schreibt ohne je zu werfen; Fehler werden gemeldet (höchstens alle 30 s). */
  private safeWrite(file: string, data: unknown): boolean {
    try {
      writeJson(file, data)
      return true
    } catch (err) {
      if (Date.now() - this.lastWriteError > 30_000) {
        this.lastWriteError = Date.now()
        this.note('error', `${basename(file)} konnte nicht gespeichert werden: ${(err as Error).message}`)
      }
      return false
    }
  }

  loadSettings(defaults: Settings): Settings {
    const saved = readJsonWithBackup<Partial<Settings>>(this.settingsFile, (m) => this.note('warn', m)) ?? {}
    const merged = mergeTyped(defaults, saved)
    return {
      ...merged,
      // Früher unbegrenzt – ein großer Wert hielt hunderte Pieces im RAM
      storeCacheSlots: clampCacheSlots(merged.storeCacheSlots),
      schedule: mergeTyped(defaults.schedule, saved.schedule),
      log: (() => {
        const log = mergeTyped(defaults.log, saved.log)
        // Ältere Einstellungen hatten bis zu 5 Mio. Einträge – auf das neue Maximum begrenzen
        return { ...log, bufferSize: clampLogBuffer(log.bufferSize) }
      })()
    }
  }

  saveSettings(s: Settings): boolean {
    return this.safeWrite(this.settingsFile, s)
  }

  loadSession(): { torrents: TorrentRecord[]; totals: Totals } {
    const data = readJsonWithBackup<{ torrents: unknown[]; totals: Totals }>(this.sessionFile, (m) => this.note('warn', m))
    const raw = Array.isArray(data?.torrents) ? data.torrents : []
    const torrents: TorrentRecord[] = []
    const seen = new Set<string>()
    for (const r of raw) {
      if (!isValidRecord(r) || seen.has(r.infoHash)) {
        this.note('warn', `Ungültiger Eintrag in session.json verworfen: ${JSON.stringify(r)?.slice(0, 120)}`)
        continue
      }
      seen.add(r.infoHash)
      torrents.push({
        ...r,
        name: typeof r.name === 'string' ? r.name : r.infoHash,
        tags: Array.isArray(r.tags) ? r.tags : [],
        category: typeof r.category === 'string' ? r.category : '',
        uploadedTotal: Number.isFinite(r.uploadedTotal) ? r.uploadedTotal : 0,
        downloadedTotal: Number.isFinite(r.downloadedTotal) ? r.downloadedTotal : 0,
        queuePos: Number.isFinite(r.queuePos) ? r.queuePos : torrents.length + 1,
        addedAt: Number.isFinite(r.addedAt) ? r.addedAt : Date.now()
      })
    }
    const savedTotals = data?.totals as Partial<Totals> | undefined
    const since = savedTotals?.countriesSince
    return {
      torrents,
      totals: {
        ...mergeTyped({ downloaded: 0, uploaded: 0, day: '', todayDownloaded: 0, todayUploaded: 0 }, data?.totals),
        countries: sanitizeCountryCounts(savedTotals?.countries),
        countriesSince: typeof since === 'number' && Number.isFinite(since) && since > 0 ? since : Date.now()
      }
    }
  }

  saveSession(torrents: TorrentRecord[], totals: Totals): boolean {
    return this.safeWrite(this.sessionFile, { torrents, totals })
  }

  /** Markiert den laufenden Betrieb; liegt die Datei beim Start noch da, wurde die App nicht sauber beendet. */
  markRunning(): boolean {
    const flag = join(this.dir, 'running.flag')
    const unclean = existsSync(flag)
    try {
      writeFileSync(flag, String(process.pid))
    } catch {
      /* ignorieren */
    }
    return unclean
  }

  markStopped(): void {
    try {
      unlinkSync(join(this.dir, 'running.flag'))
    } catch {
      /* ignorieren */
    }
  }

  torrentFilePath(infoHash: string): string {
    return join(this.torrentsDir, `${infoHash}.torrent`)
  }
}
