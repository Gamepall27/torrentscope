import { createWriteStream, mkdirSync, readdirSync, statSync, unlinkSync, type WriteStream } from 'node:fs'
import { join } from 'node:path'
import { LOG_BUFFER_MAX, type LogCategory, type LogEntry, type LogLevel, type LogQuery } from '../../shared/types'

const LEVEL_RANK: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 }
const MAX_FILE_BYTES = 100 * 1024 * 1024
/** Höchstens so viele Einträge pro Batch an die UI – mehr hält die Oberfläche ohnehin nicht, der Rest steht in der Datei. */
const MAX_BATCH = LOG_BUFFER_MAX
/** Nach einem Schreibfehler der Logdatei so lange warten, bevor es erneut versucht wird */
const SINK_RETRY_MS = 5 * 60_000
/**
 * Höchstens so viele Bytes dürfen im Schreibpuffer der Logdatei warten. Kommt die Platte nicht
 * hinterher (z. B. Disk-/Wire-Logging bei hoher Geschwindigkeit), wächst der Puffer des
 * WriteStreams sonst unbegrenzt im RAM. Darüber werden Zeilen für die Datei verworfen und gezählt.
 */
export const MAX_FILE_PENDING_BYTES = 16 * 1024 * 1024

export type LogInput = Omit<LogEntry, 'id' | 't'> & { t?: number }

export interface LogBusOptions {
  capacity: number
  flushMs?: number
  onFlush?: (batch: LogEntry[], dropped: number) => void
  fileDir?: string | null
  retainDays?: number
}

/** Puffergröße: höchstens LOG_BUFFER_MAX Einträge (große Puffer kosten RAM und machen Abfragen/IPC teuer) */
function clampCapacity(capacity: number): number {
  return Number.isFinite(capacity) && capacity >= 1 ? Math.min(LOG_BUFFER_MAX, Math.floor(capacity)) : LOG_BUFFER_MAX
}

/** Zeitstempel mit Sub-Millisekunden-Auflösung */
const t0 = Date.now() - performance.now()
export const now = (): number => t0 + performance.now()

/**
 * Zentraler Log-Bus: Ringpuffer + gebündelte Weitergabe an die UI + NDJSON-Datei.
 * Hält auch bei zehntausenden Einträgen pro Sekunde durch, weil die UI nur
 * alle `flushMs` einen Batch bekommt.
 */
export class LogBus {
  private ring: (LogEntry | undefined)[]
  private head = 0
  private count = 0
  private nextId = 1
  private pending: LogEntry[] = []
  private droppedForUi = 0
  private timer: NodeJS.Timeout | null = null
  private file: WriteStream | null = null
  private fileBytes = 0
  private fileDay = ''
  private fileDir: string | null
  private retainDays: number
  private rateWindow: number[] = []
  private rateCount = 0
  private sinkFailedAt = 0
  private failedDir: string | null = null
  /** Gesammelte NDJSON-Zeilen – werden gebündelt in einem write() geschrieben */
  private fileBuf: string[] = []
  private fileTimer: NodeJS.Timeout | null = null
  /** Anzahl write()-Aufrufe auf die Logdatei (für Tests/Diagnose) */
  fileWrites = 0
  /** Für die Datei verworfene Zeilen, weil ihr Schreibpuffer voll war (seit dem letzten Hinweis) */
  fileDropped = 0

  constructor(private opts: LogBusOptions) {
    this.ring = new Array(clampCapacity(opts.capacity))
    this.fileDir = opts.fileDir ?? null
    this.retainDays = opts.retainDays ?? 7
    if (opts.onFlush) {
      this.timer = setInterval(() => this.flush(), opts.flushMs ?? 250)
      this.timer.unref?.()
    }
    if (this.fileDir) this.cleanupOldFiles()
  }

  get capacity(): number {
    return this.ring.length
  }

  /** Anzahl aller jemals erzeugten Einträge */
  get total(): number {
    return this.nextId - 1
  }

  get size(): number {
    return this.count
  }

  /** Einträge pro Sekunde (gleitend über 5 s) */
  get rate(): number {
    const sum = this.rateWindow.reduce((a, b) => a + b, 0)
    return this.rateWindow.length ? sum / this.rateWindow.length : 0
  }

  /** Muss einmal pro Sekunde aufgerufen werden (Sampler). */
  tickRate(): void {
    this.rateWindow.push(this.rateCount)
    if (this.rateWindow.length > 5) this.rateWindow.shift()
    this.rateCount = 0
  }

  setCapacity(capacity: number): void {
    capacity = clampCapacity(capacity)
    if (capacity === this.ring.length) return
    const entries = this.toArray().slice(-capacity)
    this.ring = new Array(capacity)
    this.head = 0
    this.count = 0
    for (const e of entries) this.store(e)
  }

  setFileSink(dir: string | null, retainDays = this.retainDays): void {
    this.retainDays = retainDays
    if (dir === this.fileDir) return
    this.closeFile()
    this.fileDir = dir
    this.sinkFailedAt = 0
    if (dir) this.cleanupOldFiles()
  }

  push(input: LogInput): LogEntry {
    const entry = { ...input, id: this.nextId++, t: input.t ?? now() } as LogEntry
    this.store(entry)
    this.rateCount++
    if (this.opts.onFlush) {
      // Batch voll: neue Einträge nur noch zählen (shift() wäre bei hoher Rate O(n) pro Eintrag)
      if (this.pending.length >= MAX_BATCH) this.droppedForUi++
      else this.pending.push(entry)
    }
    if (this.fileDir) {
      try {
        this.writeFile(entry)
      } catch (err) {
        this.disableSink(err)
      }
    } else if (this.sinkFailedAt && this.failedDir && Date.now() - this.sinkFailedAt > SINK_RETRY_MS) {
      // Nach einer Pause erneut versuchen, in die Logdatei zu schreiben
      this.fileDir = this.failedDir
      this.sinkFailedAt = 0
    }
    return entry
  }

  private store(entry: LogEntry): void {
    const cap = this.ring.length
    this.ring[(this.head + this.count) % cap] = entry
    if (this.count < cap) this.count++
    else this.head = (this.head + 1) % cap
  }

  flush(): void {
    if (!this.pending.length || !this.opts.onFlush) return
    const batch = this.pending
    const dropped = this.droppedForUi
    this.pending = []
    this.droppedForUi = 0
    try {
      this.opts.onFlush(batch, dropped)
    } catch {
      /* UI nicht erreichbar – Einträge bleiben im Ringpuffer und in der Datei */
    }
  }

  /** Logdatei nicht schreibbar: Sink abschalten, im Puffer vermerken, später erneut versuchen */
  private disableSink(err: unknown): void {
    if (!this.fileDir) return
    this.failedDir = this.fileDir
    this.sinkFailedAt = Date.now()
    try {
      this.file?.destroy()
    } catch {
      /* ignorieren */
    }
    this.file = null
    this.fileDir = null
    this.store({
      id: this.nextId++,
      t: now(),
      cat: 'app',
      level: 'warn',
      msg: `Logdatei nicht schreibbar (${(err as Error)?.message ?? err}) – nur Puffer, neuer Versuch in 5 min`
    } as LogEntry)
  }

  toArray(): LogEntry[] {
    const out: LogEntry[] = new Array(this.count)
    const cap = this.ring.length
    for (let i = 0; i < this.count; i++) out[i] = this.ring[(this.head + i) % cap]!
    return out
  }

  query(q: LogQuery): LogEntry[] {
    const cats = q.cats ? new Set<LogCategory>(q.cats) : null
    const minRank = q.minLevel ? LEVEL_RANK[q.minLevel] : 0
    const text = q.text?.toLowerCase()
    const limit = q.limit ?? Infinity
    const out: LogEntry[] = []
    const cap = this.ring.length
    // Von hinten nach vorne, damit `limit` die neuesten Einträge liefert
    for (let i = this.count - 1; i >= 0 && out.length < limit; i--) {
      const e = this.ring[(this.head + i) % cap]!
      if (cats && !cats.has(e.cat)) continue
      if (LEVEL_RANK[e.level] < minRank) continue
      if (q.ih && e.ih !== q.ih) continue
      if (text && !e.msg.toLowerCase().includes(text)) continue
      out.push(e)
    }
    return out.reverse()
  }

  clear(): void {
    this.ring = new Array(this.ring.length)
    this.head = 0
    this.count = 0
    this.pending = []
  }

  dispose(): void {
    this.flush()
    if (this.timer) clearInterval(this.timer)
    this.closeFile()
  }

  // ---------- Datei-Sink ----------

  get currentFileDir(): string | null {
    return this.fileDir
  }

  private writeFile(entry: LogEntry): void {
    const day = new Date(entry.t).toISOString().slice(0, 10)
    if (!this.file || day !== this.fileDay || this.fileBytes > MAX_FILE_BYTES) this.rotate(day)
    const line = JSON.stringify(entry) + '\n'
    this.fileBytes += line.length
    this.fileBuf.push(line)
    if (this.fileBuf.length >= 20_000) this.flushFile()
    else if (!this.fileTimer) {
      this.fileTimer = setTimeout(() => {
        this.fileTimer = null
        this.flushFile()
      }, 250)
      this.fileTimer.unref?.()
    }
  }

  /** Schreibt alle gesammelten Zeilen mit einem einzigen write() */
  flushFile(): void {
    if (!this.fileBuf.length) return
    if (!this.file) {
      this.fileBuf = []
      return
    }
    if (this.file.writableLength > MAX_FILE_PENDING_BYTES) {
      this.fileDropped += this.fileBuf.length
      this.fileBuf = []
      return
    }
    let chunk = this.fileBuf.join('')
    this.fileBuf = []
    if (this.fileDropped) {
      const note: LogEntry = {
        id: -1,
        t: now(),
        cat: 'app',
        level: 'warn',
        msg: `${this.fileDropped} Log-Einträge nicht in die Logdatei geschrieben (Platte kam nicht hinterher)`
      }
      chunk = JSON.stringify(note) + '\n' + chunk
      this.fileDropped = 0
    }
    try {
      this.fileWrites++
      this.file.write(chunk)
    } catch (err) {
      this.disableSink(err)
    }
  }

  private rotate(day: string): void {
    this.closeFile()
    mkdirSync(this.fileDir!, { recursive: true })
    const stamp = new Date().toISOString().slice(11, 19).replace(/:/g, '')
    const name = `torrentscope-${day}-${stamp}.ndjson`
    this.file = createWriteStream(join(this.fileDir!, name), { flags: 'a' })
    this.file.on('error', (err) => this.disableSink(err))
    this.fileDay = day
    this.fileBytes = 0
  }

  private closeFile(): void {
    if (this.fileTimer) clearTimeout(this.fileTimer)
    this.fileTimer = null
    this.flushFile()
    try {
      this.file?.end()
    } catch {
      /* ignorieren */
    }
    this.file = null
  }

  private cleanupOldFiles(): void {
    if (!this.fileDir || this.retainDays <= 0) return
    try {
      const limit = Date.now() - this.retainDays * 86_400_000
      for (const f of readdirSync(this.fileDir)) {
        if (!f.endsWith('.ndjson')) continue
        const p = join(this.fileDir, f)
        if (statSync(p).mtimeMs < limit) unlinkSync(p)
      }
    } catch {
      /* Ordner existiert noch nicht */
    }
  }
}
