import { copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, rmdirSync, statSync, statfsSync, unlinkSync, writeFileSync } from 'node:fs'
import { copyFile, mkdir, open, rename, stat, unlink } from 'node:fs/promises'
import { freemem, totalmem } from 'node:os'
import { getHeapStatistics } from 'node:v8'
import { basename, dirname, join, parse as parsePath, resolve } from 'node:path'
import type { Readable } from 'node:stream'
import WebTorrent from 'webtorrent'
import parseTorrent, { toMagnetURI } from 'parse-torrent'
import createTorrent from 'create-torrent'
import mime from 'mime'
import { clampCacheSlots } from '../../shared/types'
import type {
  AddRequest,
  CreateTorrentRequest,
  DiskOpInfo,
  FileInfo,
  FilePriority,
  GlobalInfo,
  InspectedTorrent,
  MainEventName,
  MainEvents,
  PeerInfo,
  ProcessStats,
  Settings,
  StatSample,
  DetailPart,
  TorrentDetail,
  TorrentSnapshot,
  TorrentSource,
  TorrentStatus,
  TrackerInfo
} from '../../shared/types'
import type { LogBus, LogInput } from '../log/LogBus'
import type { Persistence, TorrentRecord, Totals } from '../persistence'
import { DiskContext, createInstrumentedStore } from './InstrumentedStore'
import { countBits, fileDownloaded, receivedInRange, type PieceLayout } from './bits'
import { fmtBytes, inTimeWindow } from './format'
import { clientFromPeerId, peerLabel, tapWire } from './wireTap'
import { blockUpload, enforce as enforceNoUpload } from './noUpload'
import { CountryTally } from './countryTally'
import { createRarestPicker } from './pieceSelect'
import { installFastMse } from './fastMse'
import { coalesceWrites } from './coalesceWrites'
import { isPortError, pickPort } from './portPicker'
import { WriteBacklog, effectiveDownRate, underPressure } from './memoryGuard'
import { MAX_TORRENT_RETRIES, RateLimiter, classifyTorrentError, errCode, errMessage, retryDelay } from '../resilience'

const MiB = 1024 * 1024

/** Piece-Aufteilung eines WebTorrent-Torrents für `fileDownloaded` (null ohne Bitfield) */
function pieceLayout(t: any): PieceLayout | null {
  const bf = t.bitfield
  if (!bf || !t.pieces) return null
  return {
    pieceLength: t.pieceLength,
    lastPieceLength: t.lastPieceLength,
    numPieces: t.pieces.length,
    has: (i) => bf.get(i),
    received: (i, from, to) => {
      const piece = t.pieces[i]
      const buf: unknown[] | null | undefined = piece?._buffer
      if (!piece || !buf) return 0
      return receivedInRange(piece.length, (blk) => !!buf[blk], from, to)
    }
  }
}
/** Ohne empfangene Daten so lange warten, bevor ein Torrent weich neu gestartet wird */
const STALL_MS = 10 * 60_000
const STALL_RESTART_GAP_MS = 15 * 60_000
/** So lange muss ein Torrent fehlerfrei laufen, bis der Fehlerzähler zurückgesetzt wird */
const HEALTHY_MS = 2 * 60_000

const HISTORY_LEN = 3600
/** Sekunden, über die die Upload-Geschwindigkeit gemittelt wird (wie WebTorrents eigene Messung) */
const UP_WINDOW = 5
const REASON_LABEL: Record<DiskOpInfo['reason'], string> = {
  download: 'Download',
  upload: 'Upload',
  verify: 'Hash-Prüfung',
  stream: 'Stream/Vorschau',
  other: 'Import'
}

interface Meta {
  name: string
  length: number
  files: { path: string; length: number; offset: number }[]
  comment?: string
  createdBy?: string
  created?: number
  private: boolean
  announce: string[]
  pieceLength: number
  numPieces: number
}

interface Live {
  rec: TorrentRecord
  torrent: any | null
  ctx: DiskContext
  meta?: Meta
  trackers: Map<string, TrackerInfo>
  trackerHooked: boolean
  history: StatSample[]
  checking: boolean
  awaitingSelection: boolean
  lastRecv: number
  lastSent: number
  /**
   * Hochgeladene Dateidaten (Pieces) seit dem Start. WebTorrents `torrent.uploaded` zählt dagegen jedes
   * ausgehende Byte inklusive Protokoll (Anfragen, have, PEX, Metadaten) und ist deshalb auch dann
   * nicht 0, wenn keinerlei Daten weitergegeben werden.
   */
  dataSent: number
  /** Hochgeladene Dateidaten der letzten Sekunden, für die Upload-Geschwindigkeit */
  upWindow: number[]
  stopping: Promise<void> | null
  /** Abschluss nach Neuprüfung: keine erneute Fertig-Meldung */
  silentDone?: number
  /** Manuell hinzugefügte Peers – werden nach jedem Neustart des Torrents wieder verbunden */
  manualPeers?: Set<string>
  /** Anzahl geprüfter Pieces seit dem Start (Fortschritt der Prüfung) */
  verifiedCount?: number
  /** Läuft gerade die Prüfung nach Abschluss (Einstellung verifyOnComplete)? */
  verifyAfterDone?: boolean
  /** Zeitpunkt des letzten Starts (für Fehlerzähler-Reset) */
  startedAt?: number
  /** Zuletzt Daten empfangen (Stillstands-Watchdog) */
  lastProgressAt?: number
  lastSoftRestart?: number
  lastIntervalMs?: number
}

export interface EngineOptions {
  /** Letzte Sitzung endete nicht sauber (Absturz, Stromausfall) */
  uncleanExit?: boolean
}

export interface EngineHost {
  send<K extends MainEventName>(event: K, payload: MainEvents[K]): void
  trash(path: string): Promise<void>
}

function metaFromParsed(p: any): Meta {
  let offset = 0
  const files = (p.files ?? []).map((f: any) => {
    const out = { path: f.path, length: f.length, offset: f.offset ?? offset }
    offset += f.length
    return out
  })
  return {
    name: p.name ?? p.infoHash,
    length: p.length ?? 0,
    files,
    comment: p.comment,
    createdBy: p.createdBy,
    created: p.created ? new Date(p.created).getTime() : undefined,
    private: !!p.private,
    announce: p.announce ?? [],
    pieceLength: p.pieceLength ?? 0,
    numPieces: p.pieces?.length ?? 0
  }
}

const PRIO_TO_WT: Record<FilePriority, number> = { 0: -1, 1: 0, 2: 1, 3: 2 }

/** Erzwingt das Schreiben einer Datei auf die Platte (Windows: FlushFileBuffers) */
async function fsyncFile(p: string): Promise<void> {
  const fh = await open(p, 'r+')
  try {
    await fh.sync()
  } finally {
    await fh.close()
  }
}

const clampConns = (n: number): number => (Number.isFinite(n) ? Math.min(500, Math.max(10, Math.round(n))) : 100)

/** Nur gültige Tracker-URLs (http/https/udp/ws/wss), ohne Duplikate */
export function cleanTrackers(list: string[]): string[] {
  const out = new Set<string>()
  for (const raw of list ?? []) {
    const u = String(raw).trim()
    if (/^(udp|https?|wss?):\/\/[^\s/]+/i.test(u)) out.add(u)
  }
  return [...out]
}


export class TorrentEngine {
  client: any
  private live = new Map<string, Live>()
  private globalHistory: StatSample[] = []
  private timer: NodeJS.Timeout | null = null
  private saveTimer: NodeJS.Timeout | null = null
  private totals: Totals
  private altLimits = false
  private appliedLimits = { down: -2, up: -2 }
  private freeSpace?: number
  private tickCount = 0
  private geo: ((ip: string) => { country: string } | null) | null = null
  private geoCache = new Map<string, string | undefined>()
  /** Kumulierte Verbindungen je Land (persistiert in session.json) */
  private countryTally: CountryTally
  private restarting = false
  private syncing: Promise<void> | null = null
  /** Wird von der App alle 5 s gesetzt (app.getAppMetrics) */
  processStats?: ProcessStats
  /** Port-Override nach EADDRINUSE (0 = zufällig) */
  private portOverride: number | null = null
  private clientRestarts = new RateLimiter(3, 60_000)
  private diskToasts = new Map<string, number>()
  /** Fertige Pieces, die noch auf das Schreiben warten (über alle Torrents) */
  private backlog = new WriteBacklog()
  /** Speicher des Prozesses oder Systems wird knapp */
  private memPressure = false
  private appliedUserDown = -2

  constructor(
    private settings: Settings,
    private persist: Persistence,
    private bus: LogBus,
    private host: EngineHost,
    private opts: EngineOptions = {}
  ) {
    const session = persist.loadSession()
    this.totals = session.totals
    this.totals.countries ??= {}
    this.totals.countriesSince ??= Date.now()
    this.countryTally = new CountryTally(this.totals.countries)
    for (const rec of session.torrents) this.live.set(rec.infoHash, this.newLive(rec))
    this.backlog.onChange = (active, bytes) => this.onBacklogChange(active, bytes)
  }

  // ======================================================================
  // Fehlerschutz
  // ======================================================================

  /** Meldet einen abgefangenen internen Fehler (wirft nie). */
  private internalError(label: string, err: unknown): void {
    try {
      this.log({
        cat: 'app',
        level: 'error',
        msg: `Interner Fehler abgefangen (${label}): ${errMessage(err)}`,
        data: { stack: (err as Error)?.stack }
      })
    } catch {
      /* Logging kaputt – nichts mehr zu tun */
    }
  }

  /** Umhüllt einen Callback/Event-Handler: Fehler werden geloggt, nie weitergeworfen. */
  private guard<A extends unknown[]>(label: string, fn: (...a: A) => void): (...a: A) => void {
    return (...a: A) => {
      try {
        fn(...a)
      } catch (err) {
        this.internalError(label, err)
      }
    }
  }

  // ======================================================================
  // Lebenszyklus
  // ======================================================================

  async init(): Promise<void> {
    await this.choosePort()
    this.createClient()
    // Metadaten gespeicherter Torrents laden (für Dateiliste im pausierten Zustand)
    for (const lt of this.live.values()) {
      if (lt.rec.torrentFile && existsSync(lt.rec.torrentFile)) {
        try {
          lt.meta = metaFromParsed(await parseTorrent(readFileSync(lt.rec.torrentFile)))
        } catch {
          /* defekte Datei: Magnet wird verwendet */
        }
      }
    }
    this.log({ cat: 'app', level: 'info', msg: `Engine gestartet, ${this.live.size} Torrent(s) aus der letzten Sitzung` })
    if (this.opts.uncleanExit) {
      // Nach Absturz/Stromausfall können Pieces im Bitfield stehen, deren Daten nie auf der Platte ankamen.
      let n = 0
      let restored = 0
      for (const lt of this.live.values()) {
        const rec = lt.rec
        if (!rec.bitfield || rec.completedAt) continue
        if (rec.syncedBitfield) {
          // Nur Pieces übernehmen, deren Daten nachweislich per fsync auf der Platte sind
          if (rec.syncedBitfield !== rec.bitfield) {
            rec.bitfield = rec.syncedBitfield
            restored++
          }
        } else if (!rec.userPaused) {
          rec.bitfield = undefined
          lt.ctx = this.newContext(lt)
          n++
        }
      }
      const parts = [
        restored ? `${restored} Torrent(s) setzen beim zuletzt gesicherten Stand fort` : '',
        n ? `${n} Torrent(s) ohne gesicherten Stand werden vollständig neu geprüft` : ''
      ].filter(Boolean)
      this.log({
        cat: 'app',
        level: 'warn',
        msg: `Die letzte Sitzung wurde nicht sauber beendet${parts.length ? ` – ${parts.join(', ')}` : ''}`
      })
    }
    this.reconcile()
    this.timer = setInterval(this.guard('Sekundentakt', () => this.tick()), 1000)
    // Erst Daten per fsync sichern, dann den gesicherten Stand speichern
    this.saveTimer = setInterval(
      this.guard('Sitzung speichern', () => {
        void this.syncProgress()
          .catch((err) => this.internalError('Fortschritt sichern', err))
          .finally(() => this.saveSession())
      }),
      15_000
    )
    // GeoIP-Datenbank (~100 MB) verzögert laden, damit der Start schnell bleibt
    setTimeout(async () => {
      try {
        const mod: any = await import('geoip-lite')
        const lookup = mod.lookup ?? mod.default?.lookup
        this.geo = (ip: string) => lookup(ip)
        this.countryTally.flush((ip) => this.country(ip))
        this.log({ cat: 'app', level: 'info', msg: 'GeoIP-Datenbank geladen' })
      } catch (err) {
        this.log({ cat: 'app', level: 'warn', msg: `GeoIP nicht verfügbar: ${(err as Error).message}` })
      }
    }, 2500)
  }

  /**
   * Ohne fest eingestellten Port einen wählen, der für TCP und UDP frei ist (siehe portPicker.ts).
   * Ein einmal gewählter Port bleibt bis zum nächsten Portfehler oder einer Einstellungsänderung.
   */
  private async choosePort(): Promise<void> {
    if ((this.portOverride ?? (this.settings.torrentPort || 0)) !== 0) return
    try {
      const port = await pickPort()
      if (port) this.portOverride = port
    } catch {
      /* dann wählt das Betriebssystem */
    }
  }

  private createClient(): void {
    installFastMse()
    const s = this.settings
    const port = this.portOverride ?? (s.torrentPort || 0)
    this.client = new WebTorrent({
      torrentPort: port,
      dht: s.dht,
      lsd: s.lsd,
      utp: s.utp,
      natUpnp: s.natUpnp,
      natPmp: s.natUpnp,
      webSeeds: true,
      maxConns: clampConns(s.maxConnsPerTorrent),
      // WebTorrent ergänzt diese Tracker nur bei nicht-privaten Torrents
      tracker: { announce: s.extraTrackersEnabled ? cleanTrackers(s.extraTrackers) : [] }
    })
    this.appliedLimits = { down: -2, up: -2 }
    this.applyLimits()
    const client = this.client
    // WebTorrent zerstört den Client bei jedem 'error' – der Watchdog in tick() startet ihn neu
    client.on('error', this.guard('Client-Fehler', (err: Error) => {
      this.log({ cat: 'app', level: 'error', msg: `Client-Fehler: ${err.message} – Client wird neu gestartet` })
      if (isPortError(err)) {
        this.portOverride = 0
        this.log({ cat: 'net', level: 'warn', msg: `Port ${port} ist belegt oder gesperrt – weiche auf einen freien Port aus` })
        this.host.send('toast', { kind: 'warn', text: `Port ${port} ist belegt – Torrentscope nutzt vorübergehend einen freien Port` })
      }
      // Nur neu starten, wenn nicht schon der Watchdog einen neuen Client erzeugt hat
      setTimeout(() => {
        if (this.client === client && !this.restarting) void this.restartClient('Client-Fehler')
      }, 1000)
    }))
    client.on('listening', () => {
      this.log({ cat: 'net', level: 'info', msg: `Lausche auf Port ${this.client.torrentPort} (TCP${this.client.utp ? ' + uTP' : ''})` })
    })
    const dht = this.client.dht
    if (dht) {
      dht.on('ready', this.guard('DHT', () => this.log({ cat: 'net', level: 'info', msg: 'DHT bereit' })))
      dht.on('error', this.guard('DHT', (err: Error) => this.log({ cat: 'net', level: 'warn', msg: `DHT-Fehler: ${err.message}` })))
      dht.on('peer', (peer: { host: string; port: number }, infoHash: string, from: { address: string }) => {
        if (!this.settings.log.dht) return
        this.log({ cat: 'net', level: 'debug', ih: infoHash, msg: `DHT: Peer ${peer.host}:${peer.port} (von ${from?.address ?? '?'})` })
      })
      dht.on('announce', (peer: { host: string; port: number }, infoHash: Uint8Array | string) => {
        if (!this.settings.log.dht) return
        const ih = typeof infoHash === 'string' ? infoHash : Buffer.from(infoHash).toString('hex')
        this.log({ cat: 'net', level: 'debug', ih, msg: `DHT: Announce von ${peer.host}:${peer.port}` })
      })
      dht.on('warning', (err: Error) => this.log({ cat: 'net', level: 'debug', msg: `DHT-Warnung: ${err.message}` }))
    }
  }

  async shutdown(): Promise<void> {
    if (this.timer) clearInterval(this.timer)
    if (this.saveTimer) clearInterval(this.saveTimer)
    // Geschriebene Daten noch auf die Platte bringen (höchstens 3 s)
    await Promise.race([this.syncProgress().catch(() => undefined), new Promise((r) => setTimeout(r, 3000))])
    this.saveSession()
    await new Promise<void>((res) => {
      const t = setTimeout(res, 3000)
      try {
        this.client.destroy(() => {
          clearTimeout(t)
          res()
        })
      } catch {
        clearTimeout(t)
        res()
      }
    })
  }

  private newLive(rec: TorrentRecord): Live {
    const lt: Live = {
      rec,
      torrent: null,
      ctx: null as unknown as DiskContext,
      trackers: new Map(),
      trackerHooked: false,
      history: [],
      checking: false,
      awaitingSelection: !!rec.selectAfterMetadata,
      lastRecv: 0,
      lastSent: 0,
      dataSent: 0,
      upWindow: [],
      stopping: null
    }
    lt.ctx = this.newContext(lt)
    return lt
  }

  private newContext(lt: Live): DiskContext {
    const ctx = new DiskContext((op) => this.onDiskOp(lt, op), !lt.rec.bitfield)
    ctx.backlog = this.backlog
    return ctx
  }

  // ======================================================================
  // Logging
  // ======================================================================

  log(e: LogInput): void {
    this.bus.push(e)
  }

  private onDiskOp(lt: Live, op: DiskOpInfo): void {
    if (!this.settings.log.disk && !op.error) return
    const file = op.files.length === 1 ? op.files[0].path : `${op.files.length} Dateien`
    const fileOff = op.files.length === 1 ? ` @${op.files[0].offset}` : ''
    const verb = op.op === 'write' ? 'SCHREIBEN' : 'LESEN'
    const peer = op.peer ? ` → ${op.peer}` : ''
    if (op.retry) {
      this.bus.push({
        cat: 'disk',
        level: 'warn',
        ih: lt.rec.infoHash,
        msg: `${verb} Piece #${op.piece} ${fmtBytes(op.length)} · ${file} · vorübergehender Fehler ${op.error}`,
        disk: op
      })
      return
    }
    // Fehlende Dateien bei der Hash-Prüfung sind normal (noch nicht heruntergeladen)
    const expected = op.op === 'read' && op.reason === 'verify' && /ENOENT/.test(op.error ?? '')
    this.bus.push({
      cat: 'disk',
      level: op.error && !expected ? 'warn' : 'debug',
      ih: lt.rec.infoHash,
      msg: `${verb} Piece #${op.piece} +${op.offset} ${fmtBytes(op.length)} · ${file}${fileOff} · ${op.ms.toFixed(2)} ms · ${REASON_LABEL[op.reason]}${peer}${op.error ? ` · FEHLER: ${op.error}` : ''}`,
      disk: op
    })
  }

  // ======================================================================
  // Hinzufügen
  // ======================================================================

  async inspect(source: TorrentSource): Promise<InspectedTorrent> {
    let parsed: any
    let torrentFile: string | undefined
    if (source.type === 'magnet') {
      parsed = await parseTorrent(source.value.trim())
    } else if (source.type === 'file') {
      parsed = await parseTorrent(readFileSync(source.value))
      torrentFile = source.value
    } else {
      this.log({ cat: 'net', level: 'info', msg: `Lade .torrent von ${source.value}` })
      const res = await fetch(source.value, { redirect: 'follow', signal: AbortSignal.timeout(30_000) })
      if (!res.ok) throw new Error(`HTTP ${res.status} beim Laden von ${source.value}`)
      const buf = Buffer.from(await res.arrayBuffer())
      if (buf.length > 20 * 1024 * 1024) throw new Error('Datei zu groß für eine .torrent-Datei')
      parsed = await parseTorrent(buf)
      torrentFile = join(this.persist.torrentsDir, `incoming-${parsed.infoHash}.torrent`)
      writeFileSync(torrentFile, buf)
    }
    if (!parsed?.infoHash) throw new Error('Ungültiger Torrent')
    const meta = metaFromParsed(parsed)
    return {
      infoHash: parsed.infoHash,
      name: meta.name,
      length: meta.length,
      files: meta.files.map((f) => ({ path: f.path, length: f.length })),
      comment: meta.comment,
      createdBy: meta.createdBy,
      private: meta.private,
      announce: meta.announce,
      pieceLength: meta.pieceLength,
      numPieces: meta.numPieces,
      torrentFile,
      alreadyAdded: this.live.has(parsed.infoHash)
    }
  }

  async add(req: AddRequest, extra?: Partial<TorrentRecord>): Promise<{ infoHash: string }> {
    let parsed: any
    let torrentFile: string | undefined
    if (req.source.type === 'magnet') {
      parsed = await parseTorrent(req.source.value.trim())
    } else {
      let file = req.source.value
      if (req.source.type === 'url') file = (await this.inspect(req.source)).torrentFile!
      parsed = await parseTorrent(readFileSync(file))
      torrentFile = this.persist.torrentFilePath(parsed.infoHash)
      if (resolve(file) !== resolve(torrentFile)) copyFileSync(file, torrentFile)
    }
    const ih: string = parsed.infoHash
    if (this.live.has(ih)) throw new Error('Dieser Torrent ist bereits in der Liste.')

    if (!this.pathAvailable(req.savePath)) {
      throw new Error(`Speicherort nicht verfügbar: Laufwerk ${parsePath(resolve(req.savePath)).root || req.savePath} wurde nicht gefunden`)
    }
    try {
      mkdirSync(req.savePath, { recursive: true })
    } catch (err) {
      const code = errCode(err)
      const why = code === 'EACCES' || code === 'EPERM' ? 'keine Schreibrechte' : code === 'ENOSPC' ? 'Datenträger voll' : errMessage(err)
      throw new Error(`Ordner ${req.savePath} kann nicht angelegt werden (${why})`)
    }
    const meta = parsed.files ? metaFromParsed(parsed) : undefined
    const maxPos = Math.max(0, ...[...this.live.values()].map((l) => l.rec.queuePos))
    const rec: TorrentRecord = {
      infoHash: ih,
      name: parsed.name ?? meta?.name ?? ih,
      magnetURI: toMagnetURI(parsed),
      torrentFile,
      path: req.savePath,
      addedAt: Date.now(),
      category: req.category ?? '',
      tags: req.tags ?? [],
      sequential: !!req.sequential,
      priorities: req.priorities,
      selectAfterMetadata: req.source.type === 'magnet' && !!req.selectAfterMetadata,
      userPaused: !!req.paused,
      queued: false,
      queuePos: maxPos + 1,
      uploadedTotal: 0,
      downloadedTotal: 0,
      length: meta?.length,
      numPieces: meta?.numPieces,
      pieceLength: meta?.pieceLength,
      progress: 0,
      ...extra
    }
    const lt = this.newLive(rec)
    lt.meta = meta
    this.live.set(ih, lt)

    // Zuletzt genutzte Ordner merken
    const recent = [req.savePath, ...this.settings.recentDirs.filter((d) => d !== req.savePath)].slice(0, 8)
    this.settings.recentDirs = recent
    this.persist.saveSettings(this.settings)
    this.host.send('settings-changed', this.settings)

    this.log({ cat: 'torrent', level: 'info', ih, msg: `Hinzugefügt: ${rec.name} → ${req.savePath}` })
    this.reconcile()
    this.saveSession()
    this.pushSnapshots()
    return { infoHash: ih }
  }

  // ======================================================================
  // Starten / Stoppen
  // ======================================================================

  /** Ist das Laufwerk bzw. die Freigabe des Speicherorts erreichbar? */
  private pathAvailable(p: string): boolean {
    try {
      const root = parsePath(resolve(p)).root
      return !root || existsSync(root)
    } catch {
      return false
    }
  }

  private start(lt: Live): void {
    if (lt.torrent || lt.stopping || !this.client || this.client.destroyed) return
    const rec = lt.rec
    if (!this.pathAvailable(rec.path)) {
      if (rec.errorKind !== 'path-missing') {
        this.log({ cat: 'torrent', level: 'warn', ih: rec.infoHash, msg: `Speicherort nicht verfügbar (${rec.path}) – Download startet automatisch, sobald das Laufwerk wieder da ist` })
      }
      rec.error = `Speicherort nicht verfügbar: ${rec.path}`
      rec.errorKind = 'path-missing'
      rec.retryAt = Date.now() + 10_000
      return
    }
    // Ein Rest des Torrents im Client (z. B. nach einem Fehler) würde "duplicate torrent" auslösen
    const stale = (this.client.torrents ?? []).find((x: any) => x.infoHash === rec.infoHash)
    if (stale) {
      try {
        this.client._remove(stale, { destroyStore: false }, () => {})
      } catch {
        /* schon weg */
      }
      rec.retryAt = Date.now() + 2000
      return
    }
    try {
      mkdirSync(rec.path, { recursive: true })
      const torrentId = rec.torrentFile && existsSync(rec.torrentFile) ? readFileSync(rec.torrentFile) : rec.magnetURI
      let bitfield: Uint8Array | undefined
      if (rec.bitfield) {
        bitfield = new Uint8Array(Buffer.from(rec.bitfield, 'base64'))
        if (rec.numPieces && bitfield.length !== Math.ceil(rec.numPieces / 8)) {
          this.log({ cat: 'torrent', level: 'warn', ih: rec.infoHash, msg: 'Gespeichertes Bitfield passt nicht zum Torrent – vorhandene Daten werden neu geprüft' })
          bitfield = undefined
          rec.bitfield = undefined
          rec.syncedBitfield = undefined
        }
      }
      lt.ctx = this.newContext(lt)
      lt.trackers.clear()
      lt.trackerHooked = false
      const t = this.client.add(torrentId, {
        path: rec.path,
        store: createInstrumentedStore(lt.ctx),
        storeCacheSlots: clampCacheSlots(this.settings.storeCacheSlots),
        deselect: true,
        bitfield,
        strategy: rec.sequential ? 'sequential' : 'rarest'
      })
      rec.error = undefined
      rec.retryAt = undefined
      lt.torrent = t
      lt.lastRecv = 0
      lt.lastSent = 0
      lt.dataSent = 0
      lt.upWindow = []
      lt.startedAt = Date.now()
      lt.lastProgressAt = Date.now()
      lt.verifiedCount = 0
      this.hookTorrent(lt, t)
      const attempt = rec.retryCount ? ` · automatischer Neustart ${rec.retryCount}/${MAX_TORRENT_RETRIES}` : ''
      this.log({ cat: 'torrent', level: 'info', ih: rec.infoHash, msg: `Gestartet${bitfield ? ' (Fast-Resume mit gespeichertem Bitfield)' : ''}${attempt}` })
    } catch (err) {
      lt.torrent = null
      this.handleTorrentError(lt, err, 'Start')
    }
  }

  /**
   * Zentrale Fehlerbehandlung eines Torrents: Je nach Ursache automatisch neu starten,
   * auf Speicherplatz warten oder (bei dauerhaften Fehlern) im Fehlerzustand bleiben.
   */
  private handleTorrentError(lt: Live, err: unknown, where: string): void {
    const rec = lt.rec
    const kind = classifyTorrentError(err)
    const msg = errMessage(err)
    lt.torrent = null
    lt.checking = false
    rec.errorKind = kind

    if (kind === 'disk-full') {
      rec.error = undefined
      rec.autoPaused = 'disk'
      rec.pausedReason = 'Speicherplatz voll – wird automatisch fortgesetzt, sobald wieder Platz frei ist'
      this.log({ cat: 'torrent', level: 'error', ih: rec.infoHash, msg: `Speicherplatz voll (${where}): ${msg} – Download pausiert` })
      this.host.send('toast', { kind: 'error', text: `Speicherplatz voll: „${rec.name}“ wurde pausiert` })
    } else if (kind === 'fatal' || (rec.retryCount ?? 0) >= MAX_TORRENT_RETRIES) {
      rec.error = msg
      rec.retryAt = undefined
      const why = kind === 'fatal' ? 'dauerhafter Fehler' : `${MAX_TORRENT_RETRIES} automatische Neustarts erfolglos`
      this.log({ cat: 'torrent', level: 'error', ih: rec.infoHash, msg: `Fehler (${where}): ${msg} – ${why}, bitte prüfen und manuell fortsetzen` })
      this.host.send('toast', { kind: 'error', text: `„${rec.name}“: ${msg}` })
    } else {
      rec.error = msg
      rec.retryCount = (rec.retryCount ?? 0) + 1
      const delay = kind === 'path-missing' ? 10_000 : retryDelay(rec.retryCount)
      rec.retryAt = Date.now() + delay
      this.log({
        cat: 'torrent',
        level: 'warn',
        ih: rec.infoHash,
        msg: `Fehler (${where}): ${msg} – automatischer Neustart in ${Math.round(delay / 1000)} s (Versuch ${rec.retryCount}/${MAX_TORRENT_RETRIES})`
      })
    }
    this.saveSession()
    this.pushSnapshots()
  }

  /** Speichert Bitfield + Fortschritt in den Record. */
  private captureState(lt: Live): void {
    const t = lt.torrent
    // Beim Stoppen wurde der Zustand bereits gesichert
    if (!t || lt.stopping) return
    if (t.destroyed) {
      // Zerstörte Instanz (z. B. nach Fehler): Dateiliste ist leer, aber das Bitfield enthält
      // weiterhin nur verifizierte Pieces – nur das übernehmen
      try {
        if (t.bitfield && t.pieces?.length && lt.rec.numPieces === t.pieces.length) {
          lt.rec.bitfield = Buffer.from(t.bitfield.buffer).toString('base64')
        }
      } catch {
        /* ignorieren */
      }
      return
    }
    try {
      this.accountTransfer(lt)
      if (t.bitfield && t.ready) lt.rec.bitfield = Buffer.from(t.bitfield.buffer).toString('base64')
      const snap = this.snapshot(lt)
      lt.rec.progress = snap.progress
      lt.rec.wanted = snap.wanted
      lt.rec.downloadedBytes = snap.downloaded
    } catch (err) {
      this.internalError('Zustand sichern', err)
    }
  }

  private stop(lt: Live, reason: string): Promise<void> {
    if (lt.stopping) return lt.stopping
    const t = lt.torrent
    if (!t) return Promise.resolve()
    this.captureState(lt)
    lt.stopping = new Promise<void>((res) => {
      if (!this.client || this.client.destroyed || t.destroyed) return res()
      try {
        this.client._remove(t, { destroyStore: false }, () => res())
      } catch {
        res()
      }
      setTimeout(res, 5000)
    }).then(() => {
      lt.torrent = null
      lt.stopping = null
      lt.checking = false
    })
    this.log({ cat: 'torrent', level: 'info', ih: lt.rec.infoHash, msg: `Angehalten: ${reason}` })
    return lt.stopping
  }

  private hookTorrent(lt: Live, t: any): void {
    const ih = lt.rec.infoHash
    const L = (level: LogInput['level'], msg: string, cat: LogInput['cat'] = 'torrent', data?: Record<string, unknown>) =>
      this.log({ cat, level, ih, msg, data })
    // Alle Event-Handler abgesichert: ein Fehler darin darf weder App noch Torrent beenden
    const on = (ev: string, fn: (...a: any[]) => void) => t.on(ev, this.guard(`Torrent-Event „${ev}“`, fn))

    // Lesezugriffe der Hash-Prüfung erkennen
    const origVerify = t._verifyPiece?.bind(t)
    if (origVerify) {
      t._verifyPiece = (index: number, cb: (err: Error | null, ok?: boolean) => void) => {
        lt.ctx.verifying.add(index)
        origVerify(index, (err: Error | null, ok?: boolean) => {
          try {
            lt.ctx.verifying.delete(index)
            lt.verifiedCount = (lt.verifiedCount ?? 0) + 1
            if (!err) L(ok ? 'debug' : 'info', `Hash-Prüfung Piece #${index}: ${ok ? 'vorhanden ✓' : 'fehlt/ungültig'}`)
          } catch {
            /* Logging darf die Prüfung nie blockieren */
          } finally {
            cb(err, ok)
          }
        })
      }
    }

    this.fastUtpFallback(lt, t)

    on('infoHash', () => {
      L('debug', `InfoHash ${t.infoHash}`)
      this.reconnectManualPeers(lt, t)
    })
    on('metadata', () => this.fastPieceSelection(t))
    on('ready', () => this.fastPieceSelection(t))
    on('metadata', () => {
      lt.checking = true
      lt.meta = metaFromParsed(t)
      lt.rec.name = t.name
      lt.rec.length = t.length
      lt.rec.numPieces = t.pieces.length
      lt.rec.pieceLength = t.pieceLength
      if (!lt.rec.torrentFile && t.torrentFile) {
        try {
          const file = this.persist.torrentFilePath(ih)
          writeFileSync(file, t.torrentFile)
          lt.rec.torrentFile = file
        } catch (err) {
          L('warn', `.torrent-Datei konnte nicht gespeichert werden: ${(err as Error).message} (Magnet-Link bleibt gültig)`)
        }
      }
      L('info', `Metadaten erhalten: ${t.name} · ${t.files.length} Datei(en) · ${fmtBytes(t.length)} · ${t.pieces.length} Pieces à ${fmtBytes(t.pieceLength)}`)
      if (lt.awaitingSelection) {
        this.host.send('needs-file-selection', {
          infoHash: ih,
          name: t.name,
          length: t.length,
          files: t.files.map((f: any) => ({ path: f.path, length: f.length })),
          comment: t.comment,
          createdBy: t.createdBy,
          private: !!t.private,
          announce: t.announce ?? [],
          pieceLength: t.pieceLength,
          numPieces: t.pieces.length,
          alreadyAdded: true
        })
      }
      this.saveSession()
    })
    on('ready', () => {
      lt.checking = false
      // Vorhandene Dateien beim ersten Sichern einmal per fsync bestätigen
      try {
        for (const f of t.files ?? []) lt.ctx.dirty.add(join(lt.rec.path, f.path))
      } catch {
        /* ignorieren */
      }
      L('info', `Bereit · ${t.numPeers} Peers · ${Math.round(t.progress * 1000) / 10}% vorhanden`)
      if (!lt.awaitingSelection) this.applyPriorities(lt)
    })
    on('verified', (i: number) => L('debug', `Piece #${i} heruntergeladen und verifiziert`))
    on('warning', (err: Error) => {
      const m = /Piece (\d+) failed verification/.exec(err.message)
      if (m) {
        const idx = Number(m[1])
        lt.ctx.hashFailures.set(idx, (lt.ctx.hashFailures.get(idx) ?? 0) + 1)
        L('warn', `Hash-Fehler: Piece #${idx} ist ungültig und wird neu geladen`)
      } else {
        L('debug', `Warnung: ${err.message}`, 'net')
        this.noteTrackerWarning(lt, err.message)
      }
    })
    on('error', (err: Error) => {
      if (lt.torrent !== t) {
        L('debug', `Fehler einer bereits beendeten Torrent-Instanz ignoriert: ${err.message}`)
        return
      }
      // Fortschritt sichern, solange die Instanz noch lesbar ist – Neustart dann per Fast-Resume
      this.captureState(lt)
      this.handleTorrentError(lt, err, 'Download')
    })
    on('done', () => this.onDone(lt))
    on('noPeers', (type: string) => L('debug', `Keine Peers über ${type === 'tracker' ? 'Tracker' : type === 'dht' ? 'DHT' : type}`, 'net'))
    on('trackerAnnounce', () => L('debug', 'Tracker-Announce gesendet', 'net'))
    on('dhtAnnounce', () => L('debug', 'DHT-Announce gesendet', 'net'))
    on('peer', (addr: unknown) => {
      if (typeof addr === 'string') L('debug', `Peer gefunden: ${addr}`, 'net')
    })
    on('invalidPeer', (addr: string) => L('debug', `Ungültiger Peer: ${addr}`, 'net'))
    on('blockedPeer', (addr: string) => L('info', `Blockierter Peer: ${addr}`, 'net'))
    on('hotswap', (_old: any, _new: any, index: number) => L('debug', `Hotswap für Piece #${index} (schnellerer Peer)`, 'net'))
    on('wire', (wire: any) => {
      const peer = peerLabel(wire)
      const kind = wire.type ?? 'tcp'
      L('info', `Peer verbunden: ${peer} (${kind})`, 'net')
      // Kumulierte Länderzählung: jede neue Verbindung genau einmal (Web-Seeds sind keine Peers)
      if (kind !== 'webSeed') this.countryTally.record(wire.remoteAddress, this.geo ? (ip) => this.country(ip) : null)
      // Protokollnachrichten pro Durchlauf gebündelt in den Socket schreiben (siehe coalesceWrites.ts)
      try {
        for (const p of t._peers?.values?.() ?? []) if (p.wire === wire) coalesceWrites(p.conn)
      } catch {
        /* optional */
      }
      try {
        tapWire(wire, ih, lt.ctx, (e) => this.log(e), () => ({ wire: this.settings.log.wire, blocks: this.settings.log.wireBlocks }))
      } catch (err) {
        this.internalError('Protokoll-Mitschnitt', err)
      }
      // „Nur herunterladen“: Peer bleibt gechokt, es werden keine Pieces ausgeliefert.
      // Erst nach tapWire anwenden, damit die Sperre außen liegt: unterdrückte unchoke/piece-Aufrufe
      // erreichen den Mitschnitt nicht, echte choke/reject-Nachrichten werden weiter geloggt.
      if (kind !== 'webSeed') {
        try {
          blockUpload(wire, () => this.settings.downloadOnly)
        } catch (err) {
          this.internalError('Upload-Sperre', err)
        }
      }
      // Nur Dateidaten als Upload zählen (bittorrent-protocol meldet 'upload' ausschließlich für gesendete Pieces)
      wire.on('upload', (n: number) => {
        if (lt.torrent === t) lt.dataSent += n
      })
      wire.once('close', () => L('info', `Peer getrennt: ${peer} · ↓ ${fmtBytes(wire.downloaded)} ↑ ${fmtBytes(wire.uploaded)}`, 'net'))
    })
  }

  /**
   * WebTorrent versucht IPv4-Peers zuerst per uTP und weicht erst nach drei Wiederholungen
   * (1 s + 5 s + 15 s plus je 5 s Verbindungs-Timeout ≈ 40 s) auf TCP aus. Peers ohne uTP
   * (häufig hinter NAT/Firewall) sind so fast eine Minute verloren. Kommt eine uTP-Verbindung
   * gar nicht erst zustande, wird hier sofort auf TCP umgeschaltet.
   */
  /**
   * WebTorrents „Rarest First“ durchsucht für jeden empfangenen Block alle Pieces und wiederholt
   * das für jedes abgelehnte Piece (O(n²)). Ersatz siehe `pieceSelect.ts`: gleiche Auswahl,
   * aber nur ein Durchlauf über die fehlenden Pieces pro Auswahlschleife.
   */
  private fastPieceSelection(t: any): void {
    const rm = t?._rarityMap
    if (!rm || rm.__fast || typeof rm.getRarestPiece !== 'function' || !Array.isArray(rm._pieces)) return
    const picker = createRarestPicker({ bitfield: () => t.bitfield, availability: () => rm._pieces })
    t.on('verified', () => picker.invalidate())
    rm.getRarestPiece = (filter?: (i: number) => boolean): number => picker.pick(filter)
    rm.__fast = true
  }

  private reconnectManualPeers(lt: Live, t: any): void {
    if (!lt.manualPeers?.size) return
    for (const a of lt.manualPeers) {
      try {
        if (typeof t._addPeer === 'function') t._addPeer(a, 'tcp', 'manual')
        else t.addPeer(a)
      } catch {
        /* ungültig oder doppelt */
      }
    }
    this.log({ cat: 'net', level: 'debug', ih: lt.rec.infoHash, msg: `${lt.manualPeers.size} manuell hinzugefügte(r) Peer(s) erneut verbunden` })
  }

  private fastUtpFallback(lt: Live, t: any): void {
    const origDrain = typeof t._drain === 'function' ? t._drain.bind(t) : null
    if (!origDrain) return
    t._drain = () => {
      const next = t._queue?.[0]
      origDrain()
      try {
        // Wurde genau dieser Peer gerade per uTP verbunden?
        if (!next || next.type !== 'utpOutgoing' || !next.conn || t._queue?.[0] === next) return
        const conn = next.conn
        const prepend = conn.prependOnceListener?.bind(conn) ?? conn.once?.bind(conn)
        prepend?.('close', () => {
          // Nie verbunden → Wiederholungen überspringen; WebTorrents eigener Handler fügt den Peer dann per TCP neu hinzu
          if (!next.connected) {
            next.retries = 99
            lt.ctx.utpFallbacks = (lt.ctx.utpFallbacks ?? 0) + 1
          }
        })
      } catch {
        /* Optimierung – darf nie stören */
      }
    }
  }

  private hookTrackers(lt: Live): void {
    const tracker = lt.torrent?.discovery?.tracker
    if (!tracker || lt.trackerHooked) return
    lt.trackerHooked = true
    for (const tr of tracker._trackers ?? []) {
      if (tr.announceUrl && !lt.trackers.has(tr.announceUrl)) lt.trackers.set(tr.announceUrl, { url: tr.announceUrl, status: 'pending' })
    }
    tracker.on('update', this.guard('Tracker-Update', (data: { announce: string; complete: number; incomplete: number }) => {
      lt.trackers.set(data.announce, {
        url: data.announce,
        status: 'ok',
        seeders: data.complete,
        leechers: data.incomplete,
        lastAnnounce: Date.now()
      })
      this.log({ cat: 'net', level: 'info', ih: lt.rec.infoHash, msg: `Tracker ${data.announce}: ${data.complete} Seeder, ${data.incomplete} Leecher` })
    }))
    tracker.on('peer', this.guard('Tracker-Peer', (addr: string) => {
      if (typeof addr === 'string') this.log({ cat: 'net', level: 'debug', ih: lt.rec.infoHash, msg: `Tracker lieferte Peer ${addr}` })
    }))
  }

  private noteTrackerWarning(lt: Live, message: string): void {
    for (const [url, info] of lt.trackers) {
      try {
        const host = new URL(url).host
        if (message.includes(url) || message.includes(host)) lt.trackers.set(url, { ...info, status: 'error', message })
      } catch {
        /* ungültige URL */
      }
    }
  }

  private applyPriorities(lt: Live): void {
    const t = lt.torrent
    if (!t?.ready) return
    const prios = lt.rec.priorities
    const n = t.pieces.length
    if (n > 0) t.deselect(0, n - 1)
    t.files.forEach((f: any, i: number) => {
      const p = (prios?.[i] ?? 2) as FilePriority
      if (p > 0) f.select(PRIO_TO_WT[p])
    })
    t.strategy = lt.rec.sequential ? 'sequential' : 'rarest'
    t._updateInterest?.()
    t._update?.()
    // Ist durch die neue Auswahl wieder etwas offen?
    const snap = this.snapshot(lt)
    if (snap.progress < 1 && lt.rec.completedAt) {
      lt.rec.completedAt = undefined
      lt.rec.seedingSince = undefined
    }
    t._checkDone?.()
  }

  private onDone(lt: Live): void {
    const rec = lt.rec
    if (rec.completedAt) return
    void this.syncProgress().catch((err) => this.internalError('Fortschritt sichern', err))
    if (lt.silentDone) {
      rec.completedAt = lt.silentDone
      rec.seedingSince = Date.now()
      lt.silentDone = undefined
      if (lt.verifyAfterDone) {
        lt.verifyAfterDone = false
        this.log({ cat: 'torrent', level: 'info', ih: rec.infoHash, msg: 'Prüfung nach Abschluss bestanden: alle Daten auf der Platte sind korrekt' })
        this.moveAfterDone(lt)
      } else this.log({ cat: 'torrent', level: 'info', ih: rec.infoHash, msg: 'Neuprüfung abgeschlossen: alle Pieces vorhanden' })
      this.saveSession()
      return
    }
    rec.completedAt = Date.now()
    rec.seedingSince = Date.now()
    this.log({ cat: 'torrent', level: 'info', ih: rec.infoHash, msg: `Download abgeschlossen: ${rec.name}` })
    this.host.send('torrent-done', { infoHash: rec.infoHash, name: rec.name })
    if (this.settings.verifyOnComplete) {
      // Alles noch einmal von der Platte lesen und prüfen; Verschieben erst danach
      lt.verifyAfterDone = true
      this.log({ cat: 'torrent', level: 'info', ih: rec.infoHash, msg: 'Prüfung nach Abschluss: alle Pieces werden von der Platte gelesen und geprüft' })
      setTimeout(() => void this.recheck([rec.infoHash]).catch((err) => this.internalError('Prüfung nach Abschluss', err)), 500)
    } else this.moveAfterDone(lt)
    this.saveSession()
  }

  private moveAfterDone(lt: Live): void {
    const rec = lt.rec
    if (this.settings.moveOnComplete && this.settings.completedDir && resolve(this.settings.completedDir) !== resolve(rec.path)) {
      this.move([rec.infoHash], this.settings.completedDir).catch((err) => this.internalError('Verschieben nach Abschluss', err))
    }
  }

  /**
   * Sichert den Fortschritt: Bitfield kopieren, danach alle seither beschriebenen Dateien per
   * fsync auf die Platte zwingen. Erst dann gilt die Kopie als gesichert (rec.syncedBitfield).
   * Nach einem Absturz/Stromausfall wird damit fortgesetzt statt alles neu zu prüfen.
   */
  syncProgress(): Promise<void> {
    // Läuft bereits eine Sicherung, auf genau diese warten (wichtig beim Beenden)
    this.syncing ??= this.syncProgressInner().finally(() => (this.syncing = null))
    return this.syncing
  }

  private async syncProgressInner(): Promise<void> {
    for (const lt of [...this.live.values()]) {
      const t = lt.torrent
      if (!t?.ready || t.destroyed || !t.bitfield || !t.pieces?.length) continue
      if (lt.rec.numPieces && t.pieces.length !== lt.rec.numPieces) continue
      const bf = Buffer.from(t.bitfield.buffer).toString('base64')
      if (bf === lt.rec.syncedBitfield && !lt.ctx.dirty.size) continue
      const files = [...lt.ctx.dirty]
      lt.ctx.dirty.clear()
      let ok = true
      for (const f of files) {
        try {
          await fsyncFile(f)
        } catch (err) {
          if (errCode(err) === 'ENOENT') continue
          ok = false
          lt.ctx.dirty.add(f)
        }
      }
      // Torrent inzwischen neu gestartet/entfernt? Dann nicht übernehmen
      if (ok && lt.torrent === t && this.live.get(lt.rec.infoHash) === lt) lt.rec.syncedBitfield = bf
    }
  }

  // ======================================================================
  // Warteschlange, Seed-Ziele, Zeitplan
  // ======================================================================

  private isComplete(lt: Live): boolean {
    return !!lt.rec.completedAt
  }

  /** Entscheidet, welche Torrents laufen sollen, und startet/stoppt sie. */
  /** Darf der Torrent (wieder) gestartet werden? Fehler nur, wenn ein automatischer Neustart fällig ist. */
  private mayStart(lt: Live): boolean {
    const rec = lt.rec
    if (rec.retryAt) return Date.now() >= rec.retryAt
    return !rec.error
  }

  reconcile(): void {
    if (this.restarting) return
    try {
      this.reconcileInner()
    } catch (err) {
      this.internalError('Warteschlange', err)
    }
  }

  private reconcileInner(): void {
    const all = [...this.live.values()].sort((a, b) => a.rec.queuePos - b.rec.queuePos)
    const max = this.settings.maxActiveDownloads
    let activeDownloads = 0
    for (const lt of all) {
      const rec = lt.rec
      if (rec.userPaused || rec.autoPaused) {
        if (lt.torrent) void this.stop(lt, rec.pausedReason ?? 'vom Benutzer')
        rec.queued = false
        continue
      }
      // Dauerhafter Fehler: belegt keinen Platz in der Warteschlange
      if (rec.error && !rec.retryAt && !lt.torrent) {
        rec.queued = false
        continue
      }
      if (this.isComplete(lt)) {
        rec.queued = false
        if (!lt.torrent && this.mayStart(lt)) this.start(lt)
        continue
      }
      if (max > 0 && activeDownloads >= max) {
        if (!rec.queued) this.log({ cat: 'app', level: 'info', ih: rec.infoHash, msg: `In Warteschlange (max. ${max} aktive Downloads)` })
        rec.queued = true
        if (lt.torrent) void this.stop(lt, 'Warteschlange')
        continue
      }
      activeDownloads++
      rec.queued = false
      if (!lt.torrent && this.mayStart(lt)) this.start(lt)
    }
  }

  private checkSeedGoals(lt: Live): void {
    const { seedRatioLimit, seedTimeLimit, downloadOnly } = this.settings
    const rec = lt.rec
    if (!lt.torrent || !this.isComplete(lt) || rec.userPaused) return
    // Prüfung nach Abschluss erst abwarten, sonst würde sie durch die Pause abgebrochen
    if (lt.checking || lt.verifyAfterDone) return
    const size = rec.wanted || rec.length || 1
    const ratio = rec.uploadedTotal / size
    const seedMin = rec.seedingSince ? (Date.now() - rec.seedingSince) / 60_000 : 0
    let reason: string | null = null
    if (downloadOnly) reason = 'Fertig – nicht geseedet (Nur herunterladen)'
    else if (seedRatioLimit > 0 && ratio >= seedRatioLimit) reason = `Seed-Ziel erreicht (Ratio ${ratio.toFixed(2)})`
    else if (seedTimeLimit > 0 && seedMin >= seedTimeLimit) reason = `Seed-Ziel erreicht (${Math.round(seedMin)} min)`
    if (reason) {
      rec.userPaused = true
      rec.pausedReason = reason
      this.log({ cat: 'app', level: 'info', ih: rec.infoHash, msg: reason })
      this.reconcile()
    }
  }

  private onBacklogChange(active: boolean, bytes: number): void {
    this.log({
      cat: 'disk',
      level: active ? 'warn' : 'info',
      msg: active
        ? `Platte kommt nicht hinterher: ${fmtBytes(bytes)} warten im RAM aufs Schreiben – Download wird gebremst`
        : 'Schreibrückstau abgebaut – Download läuft wieder normal'
    })
    try {
      this.applyLimits()
    } catch (err) {
      this.internalError('Bandbreitenlimits', err)
    }
  }

  /** Sicherheitsnetz: Bei knappem Speicher den Download bremsen, bevor der Prozess abstürzt */
  private checkMemory(): void {
    const h = getHeapStatistics()
    const sample = { heapUsed: h.used_heap_size, heapLimit: h.heap_size_limit, freeMem: freemem(), totalMem: totalmem() }
    const next = underPressure(sample, this.memPressure)
    if (next === this.memPressure) return
    this.memPressure = next
    const detail = `Heap ${fmtBytes(sample.heapUsed)} von ${fmtBytes(sample.heapLimit)}, frei im System ${fmtBytes(sample.freeMem)}`
    if (next) {
      this.log({ cat: 'app', level: 'warn', msg: `Arbeitsspeicher knapp (${detail}) – Download wird gebremst` })
      this.host.send('toast', { kind: 'warn', text: 'Arbeitsspeicher knapp – Downloads werden vorübergehend gebremst' })
    } else {
      this.log({ cat: 'app', level: 'info', msg: `Arbeitsspeicher wieder ausreichend (${detail}) – Download läuft wieder normal` })
    }
  }

  private applyLimits(): void {
    const s = this.settings
    this.altLimits = s.schedule.enabled && inTimeWindow(new Date(), s.schedule.from, s.schedule.to, s.schedule.days)
    const downK = this.altLimits ? s.schedule.downloadLimit : s.downloadLimit
    const upK = this.altLimits ? s.schedule.uploadLimit : s.uploadLimit
    const userDown = downK > 0 ? downK * 1024 : -1
    const up = upK > 0 ? upK * 1024 : -1
    // Platte kommt nicht hinterher oder RAM knapp: Download bremsen, damit keine Pieces im RAM auflaufen
    const down = effectiveDownRate(userDown, this.backlog.active || this.memPressure)
    if (down !== this.appliedLimits.down || up !== this.appliedLimits.up) {
      if (!this.client || this.client.destroyed) return
      this.client.throttleDownload(down)
      this.client.throttleUpload(up)
      const userChanged = userDown !== this.appliedUserDown || up !== this.appliedLimits.up
      this.appliedUserDown = userDown
      if (this.appliedLimits.down !== -2 && userChanged) {
        this.log({
          cat: 'app',
          level: 'info',
          msg: `Bandbreite: ↓ ${userDown < 0 ? 'unbegrenzt' : `${downK} KiB/s`} · ↑ ${up < 0 ? 'unbegrenzt' : `${upK} KiB/s`}${this.altLimits ? ' (Zeitplan aktiv)' : ''}`
        })
      }
      this.appliedLimits = { down, up }
    }
  }

  // ======================================================================
  // Sekündlicher Takt: Statistik, Verlauf, Regeln
  // ======================================================================

  /** Upload-Geschwindigkeit der Dateidaten (gleitend über die letzten Sekunden) */
  private dataUpSpeed(lt: Live): number {
    const w = lt.upWindow
    return w.length ? w.reduce((a, b) => a + b, 0) / w.length : 0
  }

  private accountTransfer(lt: Live): { dRecv: number; dSent: number } {
    const t = lt.torrent
    if (!t) return { dRecv: 0, dSent: 0 }
    const dRecv = Math.max(0, t.received - lt.lastRecv)
    const dSent = Math.max(0, lt.dataSent - lt.lastSent)
    lt.lastRecv = t.received
    lt.lastSent = lt.dataSent
    lt.upWindow.push(dSent)
    if (lt.upWindow.length > UP_WINDOW) lt.upWindow.shift()
    lt.rec.downloadedTotal += dRecv
    lt.rec.uploadedTotal += dSent
    const day = new Date().toISOString().slice(0, 10)
    if (this.totals.day !== day) {
      this.totals.day = day
      this.totals.todayDownloaded = 0
      this.totals.todayUploaded = 0
    }
    this.totals.downloaded += dRecv
    this.totals.uploaded += dSent
    this.totals.todayDownloaded += dRecv
    this.totals.todayUploaded += dSent
    return { dRecv, dSent }
  }

  private tick(): void {
    this.tickCount++
    this.bus.tickRate()
    // Client-Watchdog: WebTorrent zerstört den Client bei schweren Fehlern
    if (!this.restarting && (!this.client || this.client.destroyed)) {
      if (this.clientRestarts.allow()) void this.restartClient('Client wurde unerwartet beendet')
    }
    try {
      this.checkMemory()
    } catch (err) {
      this.internalError('Speicherprüfung', err)
    }
    try {
      this.applyLimits()
    } catch (err) {
      this.internalError('Bandbreitenlimits', err)
    }
    const now = Date.now()
    const perTorrent: Record<string, StatSample> = {}
    const g: StatSample = { t: now, down: 0, up: 0, peers: 0, diskRead: 0, diskWrite: 0, readOps: 0, writeOps: 0, diskMs: 0 }
    let msSum = 0
    for (const lt of this.live.values()) {
      try {
        this.tickTorrent(lt, now, perTorrent, g)
        msSum += lt.lastIntervalMs ?? 0
      } catch (err) {
        this.internalError(`Takt für ${lt.rec.name}`, err)
      }
    }
    g.diskMs = g.readOps + g.writeOps ? msSum / (g.readOps + g.writeOps) : 0
    this.globalHistory.push(g)
    if (this.globalHistory.length > HISTORY_LEN) this.globalHistory.shift()

    if (this.tickCount % 5 === 0) this.reconcile()
    if (this.tickCount % 10 === 1) {
      this.updateFreeSpace()
      this.checkDiskSpace()
    }

    this.host.send('stats', { global: g, perTorrent })
    this.pushSnapshots()
    this.host.send('global', this.globalInfo())
  }

  private tickTorrent(lt: Live, now: number, perTorrent: Record<string, StatSample>, g: StatSample): void {
    {
      const t = lt.torrent
      const { dRecv } = this.accountTransfer(lt)
      if (t) this.hookTrackers(lt)
      const di = lt.ctx.takeInterval()
      lt.lastIntervalMs = di.msSum
      const ops = di.readOps + di.writeOps
      const s: StatSample = {
        t: now,
        down: t ? t.downloadSpeed : 0,
        up: t ? this.dataUpSpeed(lt) : 0,
        peers: t ? t.numPeers : 0,
        diskRead: di.bytesRead,
        diskWrite: di.bytesWritten,
        readOps: di.readOps,
        writeOps: di.writeOps,
        diskMs: ops ? di.msSum / ops : 0
      }
      // Pausierte/wartende Torrents brauchen keinen Verlauf – bei vielen Torrents kostet er sonst viel RAM
      if (t) {
        lt.history.push(s)
        if (lt.history.length > HISTORY_LEN) lt.history.shift()
      } else if (lt.history.length) lt.history = []
      perTorrent[lt.rec.infoHash] = s
      g.down += s.down
      g.up += s.up
      g.peers += s.peers
      g.diskRead += s.diskRead
      g.diskWrite += s.diskWrite
      g.readOps += s.readOps
      g.writeOps += s.writeOps
      this.checkSeedGoals(lt)
      this.watchdog(lt, t, dRecv, now)
    }
  }

  /** Fehlerzähler zurücksetzen und hängende Downloads weich neu starten */
  private watchdog(lt: Live, t: any, dRecv: number, now: number): void {
    const rec = lt.rec
    if (!t || lt.stopping) return
    if (dRecv > 0 || this.isComplete(lt)) lt.lastProgressAt = now
    // Läuft seit 2 min ohne Fehler → Fehlerzähler zurücksetzen
    if (rec.retryCount && lt.startedAt && now - lt.startedAt > HEALTHY_MS) {
      this.log({ cat: 'torrent', level: 'info', ih: rec.infoHash, msg: 'Läuft wieder stabil – Fehlerzähler zurückgesetzt' })
      rec.retryCount = 0
      rec.errorKind = undefined
    }
    // Stillstand: Metadaten da, unvollständig, aber seit 10 min keine Daten → Neustart per Fast-Resume
    if (
      t.ready &&
      !this.isComplete(lt) &&
      !lt.awaitingSelection &&
      now - (lt.lastProgressAt ?? now) > STALL_MS &&
      now - (lt.lastSoftRestart ?? 0) > STALL_RESTART_GAP_MS
    ) {
      lt.lastSoftRestart = now
      this.log({ cat: 'torrent', level: 'warn', ih: rec.infoHash, msg: 'Seit 10 Minuten keine Daten empfangen – Torrent wird neu gestartet (Peers/Tracker neu suchen)' })
      void this.stop(lt, 'Stillstand').then(() => {
        if (!rec.userPaused && !rec.autoPaused && this.live.get(rec.infoHash) === lt) this.start(lt)
      })
    }
  }

  /** Pausiert Downloads, wenn das Ziellaufwerk fast voll ist, und setzt sie fort, sobald wieder Platz ist. */
  private checkDiskSpace(): void {
    const minMB = this.settings.minFreeSpaceMB ?? 0
    const resumeBytes = Math.max(minMB, 100) * 2 * MiB
    const cache = new Map<string, number | null>()
    const free = (p: string): number | null => {
      let root = ''
      try {
        root = parsePath(resolve(p)).root
      } catch {
        return null
      }
      if (!cache.has(root)) {
        try {
          const st = statfsSync(existsSync(p) ? p : root)
          cache.set(root, st.bavail * st.bsize)
        } catch {
          cache.set(root, null)
        }
      }
      return cache.get(root) ?? null
    }
    let changed = false
    for (const lt of this.live.values()) {
      const rec = lt.rec
      if (rec.autoPaused === 'disk') {
        const f = free(rec.path)
        if (f !== null && f >= resumeBytes) {
          rec.autoPaused = undefined
          rec.pausedReason = undefined
          rec.error = undefined
          rec.errorKind = undefined
          this.log({ cat: 'torrent', level: 'info', ih: rec.infoHash, msg: `Wieder genug Speicherplatz (${fmtBytes(f)} frei) – Download wird fortgesetzt` })
          changed = true
        }
        continue
      }
      if (minMB <= 0 || rec.userPaused || this.isComplete(lt) || !lt.torrent) continue
      const f = free(rec.path)
      if (f !== null && f < minMB * MiB) {
        rec.autoPaused = 'disk'
        rec.pausedReason = `Speicherplatz knapp (${fmtBytes(f)} frei, Minimum ${minMB} MB) – wird automatisch fortgesetzt`
        this.log({ cat: 'torrent', level: 'warn', ih: rec.infoHash, msg: `Nur noch ${fmtBytes(f)} frei auf ${parsePath(resolve(rec.path)).root} – Download pausiert, bevor die Platte vollläuft` })
        const root = parsePath(resolve(rec.path)).root
        if (Date.now() - (this.diskToasts.get(root) ?? 0) > 10 * 60_000) {
          this.diskToasts.set(root, Date.now())
          this.host.send('toast', { kind: 'warn', text: `Speicherplatz auf ${root} knapp (${fmtBytes(f)} frei) – Downloads pausiert` })
        }
        changed = true
      }
    }
    if (changed) {
      this.reconcile()
      this.saveSession()
      this.pushSnapshots()
    }
  }

  private updateFreeSpace(): void {
    try {
      const st = statfsSync(this.settings.downloadDir)
      this.freeSpace = st.bavail * st.bsize
    } catch {
      this.freeSpace = undefined
    }
  }

  pushSnapshots(): void {
    this.host.send('torrents', this.snapshots())
  }

  globalInfo(): GlobalInfo {
    const countries: Record<string, number> = {}
    for (const lt of this.live.values()) {
      for (const w of lt.torrent?.wires ?? []) {
        const c = this.country(w.remoteAddress) ?? '??'
        countries[c] = (countries[c] ?? 0) + 1
      }
    }
    let dhtNodes = 0
    try {
      dhtNodes = this.client?.dht?.nodes?.count?.() ?? 0
    } catch {
      /* DHT nicht bereit */
    }
    const s = this.settings
    return {
      port: this.client?.torrentPort ?? 0,
      dhtNodes,
      totalDownloaded: this.totals.downloaded,
      totalUploaded: this.totals.uploaded,
      todayDownloaded: this.totals.todayDownloaded,
      todayUploaded: this.totals.todayUploaded,
      freeSpace: this.freeSpace,
      logRate: this.bus.rate,
      utpAvailable: !!WebTorrent.UTP_SUPPORT,
      countries,
      countryConnections: { ...this.countryTally.counts },
      countryConnectionsSince: this.totals.countriesSince ?? Date.now(),
      proc: this.processStats,
      limits: {
        down: this.altLimits ? s.schedule.downloadLimit : s.downloadLimit,
        up: this.altLimits ? s.schedule.uploadLimit : s.uploadLimit,
        alt: this.altLimits,
        noUpload: s.downloadOnly
      }
    }
  }

  resetCountryStats(): void {
    this.countryTally.reset()
    this.totals.countriesSince = Date.now()
    this.log({ cat: 'app', level: 'info', msg: 'Länderstatistik (Verbindungen nach Land) zurückgesetzt' })
    this.saveSession()
    this.host.send('global', this.globalInfo())
  }

  private country(ip?: string): string | undefined {
    if (!ip || !this.geo) return undefined
    if (this.geoCache.has(ip)) return this.geoCache.get(ip)
    const c = this.geo(ip.replace(/^::ffff:/, ''))?.country
    if (this.geoCache.size > 20_000) this.geoCache.clear()
    this.geoCache.set(ip, c)
    return c
  }

  // ======================================================================
  // Snapshots & Details
  // ======================================================================

  private status(lt: Live, progress: number): { status: TorrentStatus; text?: string } {
    const rec = lt.rec
    const t = lt.torrent
    if (rec.userPaused) return rec.completedAt ? { status: 'done', text: rec.pausedReason } : { status: 'paused', text: rec.pausedReason }
    if (rec.autoPaused) return { status: 'paused', text: rec.pausedReason }
    if (rec.error && !t) {
      if (rec.retryAt) {
        const sec = Math.max(0, Math.ceil((rec.retryAt - Date.now()) / 1000))
        const text =
          rec.errorKind === 'path-missing'
            ? `Speicherort nicht verfügbar – wartet auf Laufwerk (${rec.path})`
            : `${rec.error} · neuer Versuch in ${sec} s (${rec.retryCount ?? 0}/${MAX_TORRENT_RETRIES})`
        return { status: 'retrying', text }
      }
      return { status: 'error', text: rec.error }
    }
    if (rec.queued) return { status: 'queued' }
    if (!t) return rec.completedAt ? { status: 'done' } : { status: 'queued' }
    if (!t.metadata) return { status: 'metadata', text: `Metadaten werden geladen · ${t.numPeers} Peers` }
    if (lt.checking || !t.ready) {
      const n = t.pieces?.length ?? 0
      const done = lt.verifiedCount ?? 0
      return { status: 'checking', text: n && done ? `Prüfe vorhandene Daten (${Math.min(100, Math.floor((done / n) * 100))} %)` : 'Prüfe vorhandene Daten' }
    }
    if (lt.awaitingSelection) return { status: 'paused', text: 'Wartet auf Dateiauswahl' }
    if (progress >= 1 || rec.completedAt) return { status: 'seeding' }
    if (t.numPeers === 0 && t.downloadSpeed < 1) return { status: 'stalled', text: 'Keine Peers' }
    return { status: 'downloading' }
  }

  snapshot(lt: Live): TorrentSnapshot {
    const rec = lt.rec
    const t = lt.torrent
    let wanted = rec.wanted ?? rec.length ?? 0
    let downloaded = rec.downloadedBytes ?? 0
    let progress = rec.progress ?? 0
    if (t?.ready) {
      wanted = 0
      downloaded = 0
      const layout = pieceLayout(t)
      t.files.forEach((f: any, i: number) => {
        if ((rec.priorities?.[i] ?? 2) === 0) return
        wanted += f.length
        downloaded += layout ? fileDownloaded(layout, f.offset, f.length) : 0
      })
      progress = wanted ? downloaded / wanted : 1
    }
    const st = this.status(lt, progress)
    const down = t ? t.downloadSpeed : 0
    const remaining = wanted - downloaded
    return {
      infoHash: rec.infoHash,
      name: rec.name,
      magnetURI: rec.magnetURI,
      path: rec.path,
      status: st.status,
      statusText: st.text,
      progress,
      downloaded,
      uploaded: rec.uploadedTotal,
      wanted,
      length: rec.length ?? t?.length ?? 0,
      downloadSpeed: down,
      uploadSpeed: t ? this.dataUpSpeed(lt) : 0,
      ratio: rec.uploadedTotal / (rec.downloadedTotal || wanted || 1),
      eta: remaining <= 0 ? 0 : down > 0 ? (remaining / down) * 1000 : Infinity,
      numPeers: t ? t.numPeers : 0,
      numSeeds: t ? t.wires.filter((w: any) => w.isSeeder).length : 0,
      addedAt: rec.addedAt,
      completedAt: rec.completedAt,
      category: rec.category,
      tags: rec.tags,
      sequential: rec.sequential,
      queuePos: rec.queuePos,
      error: rec.error,
      autoPaused: !!rec.autoPaused,
      hasMetadata: !!(lt.meta || t?.metadata),
      numPieces: rec.numPieces ?? 0,
      pieceLength: rec.pieceLength ?? 0
    }
  }

  snapshots(): TorrentSnapshot[] {
    return [...this.live.values()].map((lt) => this.snapshot(lt))
  }

  detail(ih: string, parts: DetailPart[] = ['files', 'peers', 'pieces', 'trackers']): TorrentDetail | null {
    const lt = this.live.get(ih)
    if (!lt) return null
    const want = new Set(parts)
    const t = lt.torrent
    const rec = lt.rec
    const meta = lt.meta
    const files: FileInfo[] = []
    const srcFiles: any[] = t?.ready ? t.files : (meta?.files ?? [])
    const layout = t?.ready ? pieceLayout(t) : null
    if (want.has('files')) srcFiles.forEach((f: any, i: number) => {
      const downloaded = t?.ready ? (layout ? fileDownloaded(layout, f.offset, f.length) : 0) : (rec.completedAt && (rec.priorities?.[i] ?? 2) > 0 ? f.length : 0)
      files.push({
        index: i,
        path: f.path,
        name: basename(f.path),
        length: f.length,
        downloaded,
        progress: f.length ? downloaded / f.length : 1,
        priority: (rec.priorities?.[i] ?? 2) as FilePriority,
        absPath: join(rec.path, f.path),
        mime: mime.getType(f.path) ?? 'application/octet-stream'
      })
    })

    const peers: PeerInfo[] = []
    const numPieces = t?.pieces?.length ?? rec.numPieces ?? 0
    for (const w of want.has('peers') ? (t?.wires ?? []) : []) {
      let have = 0
      if (numPieces && w.peerPieces) {
        if (w.isSeeder) have = numPieces
        else have = countBits(w.peerPieces, numPieces)
      }
      const flags = [
        w.downloadSpeed() > 0 ? 'D' : !w.peerChoking && w.amInterested ? 'd' : '',
        w.uploadSpeed() > 0 ? 'U' : !w.amChoking && w.peerInterested ? 'u' : '',
        w.amInterested && w.peerChoking ? 'i' : '',
        w.peerInterested && w.amChoking ? 'c' : '',
        String(w.type ?? '').startsWith('utp') ? 'P' : '',
        w.type === 'webSeed' ? 'W' : '',
        String(w.type ?? '').includes('Incoming') ? 'I' : ''
      ]
        .filter(Boolean)
        .join(' ')
      peers.push({
        id: peerLabel(w),
        address: String(w.remoteAddress ?? (w.type === 'webSeed' ? 'WebSeed' : '?')).replace(/^::ffff:/, ''),
        port: w.remotePort ?? 0,
        country: this.country(w.remoteAddress),
        client: w.type === 'webSeed' ? 'HTTP-WebSeed' : clientFromPeerId(w.peerId),
        type: w.type ?? 'tcp',
        progress: numPieces ? have / numPieces : 0,
        downloadSpeed: w.downloadSpeed(),
        uploadSpeed: w.uploadSpeed(),
        downloaded: w.downloaded,
        uploaded: w.uploaded,
        flags,
        amChoking: w.amChoking,
        amInterested: w.amInterested,
        peerChoking: w.peerChoking,
        peerInterested: w.peerInterested,
        requests: w.requests?.length ?? 0
      })
    }

    // Piece-Karte
    const withPieces = want.has('pieces')
    const pieces = new Uint8Array(withPieces ? numPieces : 0)
    const availability = new Uint16Array(withPieces ? numPieces : 0)
    let distributed = 0
    const rarityAll: number[] | undefined = t?._rarityMap?._pieces
    if (!withPieces && rarityAll && numPieces) {
      // Nur „Verteilte Kopien“ für die Übersicht
      let minA = Infinity
      for (let i = 0; i < numPieces; i++) if (rarityAll[i] < minA) minA = rarityAll[i]
      let above = 0
      for (let i = 0; i < numPieces; i++) if (rarityAll[i] > minA) above++
      distributed = minA + above / numPieces
    }
    if (withPieces && numPieces) {
      const selected = new Uint8Array(numPieces)
      const pl = t?.pieceLength ?? rec.pieceLength ?? 1
      srcFiles.forEach((f: any, i: number) => {
        if ((rec.priorities?.[i] ?? 2) === 0 || !f.length) return
        const off = f.offset ?? 0
        const s = Math.floor(off / pl)
        const e = Math.floor((off + f.length - 1) / pl)
        for (let p = s; p <= e && p < numPieces; p++) selected[p] = 1
      })
      const stored = !t && rec.bitfield ? Buffer.from(rec.bitfield, 'base64') : null
      const rarity: number[] | undefined = t?._rarityMap?._pieces
      let minAvail = Infinity
      for (let i = 0; i < numPieces; i++) {
        const has = t?.bitfield ? t.bitfield.get(i) : stored ? !!(stored[i >> 3] & (128 >> (i & 7))) : !!rec.completedAt
        if (has) pieces[i] = 1
        else if (t?.pieces?.[i] && (t.pieces[i]._reservations > 0 || t.pieces[i].missing < t.pieces[i].length)) pieces[i] = 2
        else if (lt.ctx.hashFailures.has(i)) pieces[i] = 3
        else if (!selected[i]) pieces[i] = 4
        availability[i] = Math.min(65535, Math.max(0, rarity?.[i] ?? 0))
        if (availability[i] < minAvail) minAvail = availability[i]
      }
      if (rarity && numPieces) {
        // „Verteilte Kopien“ wie bei qBittorrent: min + Anteil der Pieces über dem Minimum
        let above = 0
        for (let i = 0; i < numPieces; i++) if (availability[i] > minAvail) above++
        distributed = minAvail + above / numPieces
      }
    }

    const trackers: TrackerInfo[] = want.has('trackers') ? [...lt.trackers.values()] : []
    if (want.has('trackers')) for (const url of meta?.announce ?? []) if (!lt.trackers.has(url)) trackers.push({ url, status: 'pending' })

    let dhtNodes = 0
    try {
      dhtNodes = this.client?.dht?.nodes?.count?.() ?? 0
    } catch {
      /* ignorieren */
    }

    return {
      infoHash: ih,
      name: rec.name,
      comment: meta?.comment,
      createdBy: meta?.createdBy,
      created: meta?.created,
      private: !!meta?.private,
      announce: meta?.announce ?? [],
      files,
      peers,
      trackers,
      pieces,
      availability,
      distributedCopies: distributed,
      dht: { enabled: this.settings.dht, nodes: dhtNodes },
      diskTotals: { ...lt.ctx.totals },
      hashFailures: [...lt.ctx.hashFailures.values()].reduce((a, b) => a + b, 0)
    }
  }

  history(ih: string | null): StatSample[] {
    if (!ih) return this.globalHistory
    return this.live.get(ih)?.history ?? []
  }

  // ======================================================================
  // Aktionen
  // ======================================================================

  private each(ids: string[], fn: (lt: Live) => void): void {
    for (const id of ids) {
      const lt = this.live.get(id)
      if (lt) fn(lt)
    }
  }

  pause(ids: string[]): void {
    this.each(ids, (lt) => {
      lt.rec.userPaused = true
      lt.rec.pausedReason = undefined
    })
    this.reconcile()
    this.saveSession()
    this.pushSnapshots()
  }

  resume(ids: string[]): void {
    this.each(ids, (lt) => {
      lt.rec.userPaused = false
      lt.rec.pausedReason = undefined
      lt.rec.autoPaused = undefined
      lt.rec.error = undefined
      lt.rec.errorKind = undefined
      lt.rec.retryAt = undefined
      lt.rec.retryCount = 0
      if (lt.rec.completedAt && lt.rec.seedingSince) lt.rec.seedingSince = Date.now()
    })
    this.reconcile()
    this.saveSession()
    this.pushSnapshots()
  }

  /** Fehlerzustand/Wartezeit überspringen und sofort neu versuchen */
  retryNow(ids: string[]): void {
    this.each(ids, (lt) => {
      if (lt.rec.userPaused) return
      lt.rec.error = undefined
      lt.rec.errorKind = undefined
      lt.rec.retryAt = undefined
      lt.rec.autoPaused = undefined
      lt.rec.pausedReason = undefined
      this.log({ cat: 'torrent', level: 'info', ih: lt.rec.infoHash, msg: 'Neuer Versuch auf Wunsch' })
    })
    this.reconcile()
    this.pushSnapshots()
  }

  /** Verbindet einen Torrent direkt mit einem Peer (IP:Port, IPv6 als [addr]:port) */
  addPeer(ih: string, addr: string): boolean {
    const lt = this.live.get(ih)
    const a = addr.trim()
    if (!lt?.torrent || lt.torrent.destroyed) throw new Error('Torrent läuft nicht – bitte zuerst fortsetzen')
    if (!/^(\[[0-9a-f:.]+\]|[0-9a-z.-]+):\d{1,5}$/i.test(a)) throw new Error('Ungültige Adresse – Format IP:Port, z. B. 192.168.1.5:51413')
    const port = Number(a.slice(a.lastIndexOf(':') + 1))
    if (port < 1 || port > 65535) throw new Error('Port muss zwischen 1 und 65535 liegen')
    // Manuell angegebene Peers direkt per TCP verbinden (zuverlässiger als uTP-Versuch zuerst)
    const t = lt.torrent
    ;(lt.manualPeers ??= new Set()).add(a)
    if (lt.manualPeers.size > 50) lt.manualPeers.delete(lt.manualPeers.values().next().value!)
    const ok = typeof t._addPeer === 'function' ? !!t._addPeer(a, 'tcp', 'manual') : t.addPeer(a)
    this.log({ cat: 'net', level: 'info', ih, msg: ok ? `Peer manuell hinzugefügt: ${a}` : `Peer ${a} nicht hinzugefügt (gesperrt oder doppelt)` })
    return !!ok
  }

  pauseAll(): void {
    this.pause([...this.live.keys()])
  }

  resumeAll(): void {
    this.resume([...this.live.keys()])
  }

  async remove(ids: string[], deleteFiles: boolean): Promise<void> {
    for (const id of ids) {
      const lt = this.live.get(id)
      if (!lt) continue
      try {
        await this.stop(lt, 'wird entfernt')
      } catch (err) {
        this.internalError('Entfernen', err)
      }
      this.live.delete(id)
      if (lt.rec.torrentFile?.startsWith(this.persist.torrentsDir)) {
        try {
          unlinkSync(lt.rec.torrentFile)
        } catch {
          /* schon weg */
        }
      }
      if (deleteFiles) {
        const tops = new Set((lt.meta?.files ?? []).map((f) => f.path.split(/[\\/]/)[0]))
        for (const top of tops) {
          const p = join(lt.rec.path, top)
          try {
            if (existsSync(p)) {
              await this.host.trash(p)
              this.log({ cat: 'app', level: 'info', ih: id, msg: `In den Papierkorb verschoben: ${p}` })
            }
          } catch (err) {
            this.log({ cat: 'app', level: 'error', ih: id, msg: `Papierkorb fehlgeschlagen für ${p}: ${errMessage(err)}` })
            this.host.send('toast', { kind: 'error', text: `Konnte nicht in den Papierkorb verschieben: ${p}` })
          }
        }
      }
      this.log({ cat: 'torrent', level: 'info', ih: id, msg: `Entfernt: ${lt.rec.name}${deleteFiles ? ' (Dateien im Papierkorb)' : ''}` })
    }
    this.saveSession()
    this.pushSnapshots()
  }

  async recheck(ids: string[]): Promise<void> {
    for (const id of ids) {
      const lt = this.live.get(id)
      if (!lt) continue
      await this.stop(lt, 'Neuprüfung')
      lt.rec.bitfield = undefined
      lt.rec.syncedBitfield = undefined
      lt.ctx.hashFailures.clear()
      lt.silentDone = lt.rec.completedAt
      lt.rec.completedAt = undefined
      this.log({ cat: 'torrent', level: 'info', ih: id, msg: 'Vollständige Neuprüfung aller Pieces gestartet' })
      if (lt.rec.userPaused) lt.rec.userPaused = false
      // fresh=false erzwingen, damit wirklich jedes Piece gelesen und geprüft wird
      this.start(lt)
      lt.ctx.fresh = false
    }
    this.saveSession()
  }

  async move(ids: string[], dir: string): Promise<void> {
    for (const id of ids) {
      const lt = this.live.get(id)
      if (!lt || resolve(lt.rec.path) === resolve(dir)) continue
      const wasRunning = !!lt.torrent
      await this.stop(lt, 'Speicherort wird verschoben')
      const from = lt.rec.path
      const done: { src: string; dst: string }[] = []
      try {
        await mkdir(dir, { recursive: true })
        for (const f of lt.meta?.files ?? []) {
          const src = join(from, f.path)
          if (!existsSync(src)) continue
          const dst = join(dir, f.path)
          await moveFile(src, dst)
          done.push({ src, dst })
          this.log({ cat: 'disk', level: 'info', ih: id, msg: `VERSCHOBEN ${src} → ${dst}` })
        }
        // leere Ordner im alten Pfad entfernen
        const tops = new Set((lt.meta?.files ?? []).map((f) => f.path.split(/[\/]/)[0]))
        for (const top of tops) removeEmptyDirs(join(from, top))
        lt.rec.path = dir
        this.log({ cat: 'app', level: 'info', ih: id, msg: `Speicherort geändert: ${from} → ${dir} (${done.length} Dateien)` })
      } catch (err) {
        this.log({ cat: 'app', level: 'error', ih: id, msg: `Verschieben fehlgeschlagen: ${errMessage(err)} – ${done.length} bereits verschobene Datei(en) werden zurückgelegt` })
        // Rollback: alles wieder an den alten Ort, damit der Torrent konsistent bleibt
        for (const { src, dst } of done.reverse()) {
          try {
            await moveFile(dst, src)
          } catch (e2) {
            this.log({ cat: 'app', level: 'error', ih: id, msg: `Zurücklegen fehlgeschlagen: ${dst} → ${src}: ${errMessage(e2)}` })
          }
        }
        this.host.send('toast', { kind: 'error', text: `Verschieben fehlgeschlagen: ${errMessage(err)} – Dateien bleiben am alten Ort` })
      }
      if (wasRunning) this.start(lt)
    }
    this.saveSession()
    this.pushSnapshots()
  }

  setFilePriorities(id: string, prios: Record<number, FilePriority>): void {
    const lt = this.live.get(id)
    if (!lt) return
    const n = lt.torrent?.files?.length ?? lt.meta?.files.length ?? 0
    const arr: FilePriority[] = Array.from({ length: n }, (_, i) => (lt.rec.priorities?.[i] ?? 2) as FilePriority)
    for (const [k, v] of Object.entries(prios)) arr[Number(k)] = v
    lt.rec.priorities = arr
    if (lt.awaitingSelection) {
      lt.awaitingSelection = false
      lt.rec.selectAfterMetadata = false
      this.log({ cat: 'torrent', level: 'info', ih: id, msg: 'Dateiauswahl übernommen, Download startet' })
    }
    this.applyPriorities(lt)
    this.log({ cat: 'torrent', level: 'info', ih: id, msg: `Dateiprioritäten geändert (${Object.keys(prios).length} Datei(en))` })
    this.saveSession()
  }

  setSequential(id: string, on: boolean): void {
    const lt = this.live.get(id)
    if (!lt) return
    lt.rec.sequential = on
    if (lt.torrent) lt.torrent.strategy = on ? 'sequential' : 'rarest'
    this.log({ cat: 'torrent', level: 'info', ih: id, msg: `Strategie: ${on ? 'sequenziell' : 'seltenste zuerst'}` })
    this.saveSession()
  }

  setCategory(ids: string[], category: string): void {
    this.each(ids, (lt) => (lt.rec.category = category))
    if (category && !this.settings.categories.includes(category)) {
      this.settings.categories.push(category)
      this.persist.saveSettings(this.settings)
      this.host.send('settings-changed', this.settings)
    }
    this.saveSession()
    this.pushSnapshots()
  }

  setTags(id: string, tags: string[]): void {
    const lt = this.live.get(id)
    if (lt) lt.rec.tags = tags
    this.saveSession()
    this.pushSnapshots()
  }

  queueMove(id: string, dir: 'up' | 'down' | 'top' | 'bottom'): void {
    const list = [...this.live.values()].sort((a, b) => a.rec.queuePos - b.rec.queuePos)
    const idx = list.findIndex((l) => l.rec.infoHash === id)
    if (idx < 0) return
    const [item] = list.splice(idx, 1)
    const target = dir === 'top' ? 0 : dir === 'bottom' ? list.length : dir === 'up' ? Math.max(0, idx - 1) : Math.min(list.length, idx + 1)
    list.splice(target, 0, item)
    list.forEach((l, i) => (l.rec.queuePos = i + 1))
    this.reconcile()
    this.saveSession()
    this.pushSnapshots()
  }

  // ======================================================================
  // Vorschau
  // ======================================================================

  /** Liefert eine Quelle zum Streamen einer Datei – während des Downloads über WebTorrent. */
  previewSource(ih: string, index: number): { name: string; length: number; mime: string; open(start: number, end: number): Readable } | null {
    const lt = this.live.get(ih)
    if (!lt) return null
    const t = lt.torrent
    if (t?.ready) {
      const f = t.files[index]
      if (!f) return null
      return {
        name: f.name,
        length: f.length,
        mime: mime.getType(f.path) ?? 'application/octet-stream',
        open: (start, end) => {
          this.log({ cat: 'app', level: 'info', ih, msg: `Vorschau-Stream: ${f.path} Bytes ${start}–${end}` })
          return f.createReadStream({ start, end })
        }
      }
    }
    // Angehalten, aber Datei liegt vollständig auf der Platte
    const mf = lt.meta?.files[index]
    if (!mf) return null
    const abs = join(lt.rec.path, mf.path)
    try {
      if (!existsSync(abs) || statSync(abs).size < mf.length) return null
    } catch {
      return null
    }
    return {
      name: basename(mf.path),
      length: mf.length,
      mime: mime.getType(mf.path) ?? 'application/octet-stream',
      open: (start, end) => createReadStream(abs, { start, end })
    }
  }

  // ======================================================================
  // Torrent erstellen
  // ======================================================================

  async createTorrent(req: CreateTorrentRequest): Promise<{ magnetURI: string; infoHash: string; torrentFile: string }> {
    this.log({ cat: 'app', level: 'info', msg: `Erstelle Torrent aus ${req.input} (Hashing läuft …)` })
    const started = Date.now()
    const buf: Uint8Array = await new Promise((res, rej) =>
      createTorrent(
        req.input,
        {
          name: req.name || undefined,
          comment: req.comment || undefined,
          createdBy: 'Torrentscope 0.1',
          private: req.private,
          pieceLength: req.pieceLength || undefined,
          announceList: req.announce.filter(Boolean).map((u) => [u])
        },
        (err, torrent) => (err ? rej(err) : res(torrent))
      )
    )
    writeFileSync(req.outFile, buf)
    const parsed = await parseTorrent(buf)
    this.log({
      cat: 'app',
      level: 'info',
      ih: parsed.infoHash,
      msg: `Torrent erstellt in ${((Date.now() - started) / 1000).toFixed(1)} s: ${req.outFile} · ${parsed.pieces.length} Pieces`
    })
    if (req.seed && !this.live.has(parsed.infoHash)) {
      // Daten wurden gerade gehasht → komplettes Bitfield, kein erneutes Schreiben nötig
      const full = new Uint8Array(Math.ceil(parsed.pieces.length / 8)).fill(255)
      const rest = parsed.pieces.length % 8
      if (rest) full[full.length - 1] = (0xff << (8 - rest)) & 0xff
      await this.add(
        { source: { type: 'file', value: req.outFile }, savePath: dirname(req.input), category: '' },
        { bitfield: Buffer.from(full).toString('base64'), completedAt: Date.now(), seedingSince: Date.now(), progress: 1 }
      )
    }
    return { magnetURI: toMagnetURI(parsed), infoHash: parsed.infoHash, torrentFile: req.outFile }
  }

  // ======================================================================
  // Einstellungen
  // ======================================================================

  async updateSettings(next: Settings): Promise<void> {
    const prev = this.settings
    this.settings = next
    this.bus.setCapacity(next.log.bufferSize)
    const netChanged =
      prev.torrentPort !== next.torrentPort ||
      prev.dht !== next.dht ||
      prev.lsd !== next.lsd ||
      prev.utp !== next.utp ||
      prev.natUpnp !== next.natUpnp ||
      prev.extraTrackersEnabled !== next.extraTrackersEnabled ||
      (next.extraTrackersEnabled && prev.extraTrackers.join('\n') !== next.extraTrackers.join('\n'))
    // Verbindungslimit wirkt sofort (WebTorrent liest client.maxConns bei jedem Verbindungsaufbau)
    if (this.client && !this.client.destroyed) this.client.maxConns = clampConns(next.maxConnsPerTorrent)
    if (prev.torrentPort !== next.torrentPort) this.portOverride = null
    if (netChanged) await this.restartClient()
    else this.applyLimits()
    if (prev.downloadOnly !== next.downloadOnly) this.onDownloadOnlyChanged(next.downloadOnly)
    if (prev.storeCacheSlots !== next.storeCacheSlots) {
      this.log({ cat: 'app', level: 'info', msg: 'RAM-Cache geändert, gilt für neu gestartete Torrents' })
    }
    this.reconcile()
  }

  /** Schalter „Nur herunterladen“ wirkt sofort auf alle bestehenden Verbindungen */
  private onDownloadOnlyChanged(on: boolean): void {
    this.log({
      cat: 'app',
      level: 'info',
      msg: on
        ? 'Nur herunterladen: Upload an andere Peers gesperrt, fertige Torrents werden nicht geseedet'
        : 'Nur herunterladen aus: Upload an andere Peers wieder erlaubt'
    })
    if (!on) return
    for (const lt of this.live.values()) {
      for (const wire of lt.torrent?.wires ?? []) {
        if (wire.type === 'webSeed') continue
        try {
          enforceNoUpload(wire)
        } catch (err) {
          this.internalError('Upload-Sperre', err)
        }
      }
    }
  }

  private async restartClient(reason = 'Netzwerkeinstellungen geändert'): Promise<void> {
    if (this.restarting) return
    this.restarting = true
    try {
      this.log({ cat: 'app', level: 'info', msg: `${reason} – Client wird neu gestartet` })
      const running = [...this.live.values()].filter((l) => l.torrent)
      await Promise.all(running.map((l) => this.stop(l, 'Client-Neustart').catch(() => {})))
      await new Promise<void>((res) => {
        const timer = setTimeout(res, 5000)
        try {
          if (this.client && !this.client.destroyed) {
            this.client.destroy(() => {
              clearTimeout(timer)
              res()
            })
          } else {
            clearTimeout(timer)
            res()
          }
        } catch {
          clearTimeout(timer)
          res()
        }
      })
      await this.choosePort()
      try {
        this.createClient()
      } catch (err) {
        // z. B. ungültiger Port: auf zufälligen Port ausweichen
        this.log({ cat: 'app', level: 'error', msg: `Client-Start fehlgeschlagen: ${errMessage(err)} – versuche zufälligen Port` })
        this.portOverride = 0
        await this.choosePort()
        this.createClient()
      }
    } catch (err) {
      this.internalError('Client-Neustart', err)
    } finally {
      this.restarting = false
    }
    this.reconcile()
  }

  saveSession(): void {
    try {
      for (const lt of this.live.values()) this.captureState(lt)
      this.persist.saveSession(
        [...this.live.values()].map((l) => l.rec),
        this.totals
      )
    } catch (err) {
      this.internalError('Sitzung speichern', err)
    }
  }
}

/** Verschiebt eine Datei asynchron; über Laufwerksgrenzen per Kopieren + Löschen (blockiert nie den Main-Thread). */
async function moveFile(src: string, dst: string): Promise<void> {
  await mkdir(dirname(dst), { recursive: true })
  try {
    await rename(src, dst)
    return
  } catch (err) {
    const code = errCode(err)
    if (code !== 'EXDEV' && code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') throw err
  }
  try {
    await copyFile(src, dst)
    const [a, b] = await Promise.all([stat(src), stat(dst)])
    if (a.size !== b.size) throw new Error(`Kopie unvollständig: ${dst}`)
  } catch (err) {
    await unlink(dst).catch(() => {})
    throw err
  }
  await unlink(src)
}

function removeEmptyDirs(dir: string): void {
  try {
    if (!statSync(dir).isDirectory()) return
    for (const e of readdirSync(dir)) removeEmptyDirs(join(dir, e))
    if (readdirSync(dir).length === 0) rmdirSync(dir)
  } catch {
    /* nicht vorhanden oder nicht leer */
  }
}
