import { existsSync } from 'node:fs'
import { join } from 'node:path'
import FSChunkStore from 'fs-chunk-store'
import type { DiskFileSpan, DiskOpInfo, DiskReason, DiskTotals } from '../../shared/types'
import { FS_RETRY_ATTEMPTS, errCode, errMessage, isTransientFsError, withFsRetry } from '../resilience'
import type { WriteBacklog } from './memoryGuard'

type Cb<T = void> = (err: Error | null, value?: T) => void

interface StoreFile {
  path: string
  length: number
  offset: number
}

/** Zähler für ein Sampling-Intervall (wird vom Sampler jede Sekunde abgeholt und zurückgesetzt). */
export interface DiskInterval {
  bytesRead: number
  bytesWritten: number
  readOps: number
  writeOps: number
  msSum: number
}

/**
 * Laufzeit-Kontext eines Torrents für den Store. Wird von der Engine erzeugt
 * und vom wireTap befüllt (welche Lesezugriffe Uploads sind usw.).
 */
export class DiskContext {
  totals: DiskTotals = { bytesRead: 0, bytesWritten: 0, readOps: 0, writeOps: 0, errors: 0, retries: 0 }
  interval: DiskInterval = DiskContext.emptyInterval()
  /** Schlüssel "piece:offset:length" → Peers, die genau diesen Block angefordert haben */
  pendingUploads = new Map<string, string[]>()
  /** Pieces, die gerade per Hash geprüft werden */
  verifying = new Set<number>()
  /** Pieces mit fehlgeschlagener Hash-Prüfung (Index → Anzahl) */
  hashFailures = new Map<number, number>()
  /** Grund für Schreibvorgänge (z. B. 'other' beim Import eigener Dateien) */
  writeReason: DiskReason = 'download'
  /** Absolute Pfade der seit dem letzten fsync beschriebenen Dateien */
  dirty = new Set<string>()
  /** Wie oft eine gescheiterte uTP-Verbindung sofort per TCP neu versucht wurde */
  utpFallbacks = 0
  /** Gemeinsamer Zähler aller Torrents für Pieces, die im RAM auf das Schreiben warten */
  backlog?: WriteBacklog

  constructor(
    public onOp: (op: DiskOpInfo) => void,
    /** true, wenn für diesen Torrent noch nie Daten geschrieben wurden */
    public fresh = false
  ) {}

  static emptyInterval(): DiskInterval {
    return { bytesRead: 0, bytesWritten: 0, readOps: 0, writeOps: 0, msSum: 0 }
  }

  takeInterval(): DiskInterval {
    const i = this.interval
    this.interval = DiskContext.emptyInterval()
    return i
  }

  noteUploadRequest(piece: number, offset: number, length: number, peer: string): void {
    const key = `${piece}:${offset}:${length}`
    const list = this.pendingUploads.get(key)
    if (list) list.push(peer)
    else this.pendingUploads.set(key, [peer])
    // Schutz gegen Wachstum, falls ein Request nie gelesen wird (z. B. Peer getrennt)
    if (this.pendingUploads.size > 5000) {
      const first = this.pendingUploads.keys().next().value
      if (first !== undefined) this.pendingUploads.delete(first)
    }
  }

  classifyRead(piece: number, offset: number, length: number): { reason: DiskReason; peer?: string } {
    const key = `${piece}:${offset}:${length}`
    const peers = this.pendingUploads.get(key)
    if (peers?.length) {
      const peer = peers.shift()!
      if (!peers.length) this.pendingUploads.delete(key)
      return { reason: 'upload', peer }
    }
    if (this.verifying.has(piece)) return { reason: 'verify' }
    return { reason: 'stream' }
  }
}

/** Bildet einen Bereich des Torrent-Datenstroms auf die betroffenen Dateien ab. */
export function mapSpans(files: StoreFile[], absOffset: number, length: number): DiskFileSpan[] {
  const spans: DiskFileSpan[] = []
  const end = absOffset + length
  for (const f of files) {
    const fEnd = f.offset + f.length
    if (fEnd <= absOffset || f.offset >= end) continue
    const s = Math.max(absOffset, f.offset)
    const e = Math.min(end, fEnd)
    spans.push({ path: f.path, offset: s - f.offset, length: e - s })
  }
  return spans
}

/**
 * Erzeugt eine Store-Klasse für WebTorrent (`opts.store`), die den normalen
 * Datei-Store umhüllt und jeden put (Schreiben) und get (Lesen) protokolliert.
 *
 * Robustheit: Vorübergehende Fehler (EBUSY/EPERM durch Virenscanner usw.) werden
 * mehrfach wiederholt, bevor sie WebTorrent erreichen (sonst zerstört WebTorrent den
 * Torrent). Der Callback wird immer genau einmal aufgerufen – auch wenn das Logging
 * selbst fehlschlägt, sonst würde das Piece für immer hängen.
 */
export function createInstrumentedStore(ctx: DiskContext, Inner: any = FSChunkStore) {
  const report = (op: DiskOpInfo): void => {
    try {
      ctx.onOp(op)
    } catch {
      /* Logging darf den Datenfluss nie blockieren */
    }
  }
  const retryNote =
    (base: Omit<DiskOpInfo, 'ms' | 'error' | 'retry'>) =>
    (attempt: number, err: Error, delay: number): void => {
      ctx.totals.retries++
      report({ ...base, ms: 0, error: `${errCode(err) ?? err.message} – Wiederholung ${attempt + 1}/${FS_RETRY_ATTEMPTS} in ${delay} ms`, retry: attempt + 1 })
    }

  return class InstrumentedStore {
    chunkLength: number
    private inner: any
    private files: StoreFile[]
    private lastReopen = 0
    private closed = false

    constructor(
      private ctorChunkLength: number,
      private ctorOpts: Record<string, any>
    ) {
      const chunkLength = ctorChunkLength
      const opts = ctorOpts
      this.inner = new Inner(chunkLength, opts)
      this.chunkLength = this.inner.chunkLength
      const files: StoreFile[] = (opts.files ?? []).map((f: StoreFile, i: number, all: StoreFile[]) => ({
        path: f.path,
        length: f.length,
        offset: f.offset ?? all.slice(0, i).reduce((a, b) => a + b.length, 0)
      }))
      this.files = files

      // Neuer Torrent ohne Dateien auf der Platte: leeres Start-Bitfield setzen, damit
      // WebTorrent nicht jedes (nicht existierende) Piece einzeln prüft.
      try {
        const torrent = opts.torrent
        if (ctx.fresh && torrent && !torrent._startupBitfield && !torrent.skipVerify && opts.path) {
          const anyExists = files.some((f) => existsSync(join(opts.path, f.path)))
          if (!anyExists) {
            const total = opts.length ?? files.reduce((a, f) => a + f.length, 0)
            torrent._startupBitfield = new Uint8Array(Math.ceil(Math.ceil(total / chunkLength) / 8))
          }
        }
      } catch {
        /* dann prüft WebTorrent eben normal */
      }
    }

    /** Vorübergehend – inklusive „Closed“ eines alten, von uns ersetzten inneren Stores */
    private transient = (err: unknown): boolean => !this.closed && (isTransientFsError(err) || errMessage(err) === 'Closed')

    /**
     * random-access-storage öffnet eine Datei nach einem gescheiterten Öffnen (z. B. Sperre durch
     * Virenscanner) nie wieder – jeder weitere Zugriff liefert „Not opened“. Dann den inneren Store
     * neu erzeugen, damit die Dateien frisch geöffnet werden.
     */
    private reopenIfBroken(err: Error): void {
      if (this.closed) return
      const code = errCode(err)
      if (errMessage(err) !== 'Not opened' && code !== 'EBUSY' && code !== 'EPERM' && code !== 'EACCES') return
      const now = Date.now()
      if (now - this.lastReopen < 400) return
      this.lastReopen = now
      const old = this.inner
      try {
        this.inner = new Inner(this.ctorChunkLength, this.ctorOpts)
      } catch {
        return
      }
      ctx.totals.reopens = (ctx.totals.reopens ?? 0) + 1
      try {
        old.close(() => {})
      } catch {
        /* ignorieren */
      }
    }

    private onRetry(base: Omit<DiskOpInfo, 'ms' | 'error' | 'retry'>) {
      const note = retryNote(base)
      return (attempt: number, err: Error, delay: number): void => {
        this.reopenIfBroken(err)
        note(attempt, err, delay)
      }
    }

    private spans(absOffset: number, length: number): DiskFileSpan[] {
      try {
        return mapSpans(this.files, absOffset, length)
      } catch {
        return []
      }
    }

    put(index: number, buf: Uint8Array, cb: Cb = () => {}): void {
      const start = performance.now()
      const reason = ctx.writeReason
      const files = this.spans(index * this.chunkLength, buf.length)
      const base = { op: 'write' as const, piece: index, offset: 0, length: buf.length, files, reason }
      const backlog = ctx.backlog
      const len = buf.length
      backlog?.add(len)
      withFsRetry<void>(
        (done) => this.inner.put(index, buf, done),
        (err) => {
          backlog?.done(len)
          try {
            const ms = performance.now() - start
            ctx.totals.writeOps++
            ctx.interval.writeOps++
            ctx.interval.msSum += ms
            if (err) ctx.totals.errors++
            else {
              ctx.totals.bytesWritten += buf.length
              ctx.interval.bytesWritten += buf.length
              const base = this.ctorOpts.path
              if (base) for (const f of files) ctx.dirty.add(join(base, f.path))
            }
            report({ ...base, ms, error: err ? errText(err) : undefined })
          } catch {
            /* Zähler/Logging dürfen nie verhindern, dass cb aufgerufen wird */
          } finally {
            cb(err)
          }
        },
        this.onRetry(base),
        FS_RETRY_ATTEMPTS,
        50,
        this.transient
      )
    }

    get(index: number, opts: { offset?: number; length?: number } | null | Cb<Uint8Array>, cb?: Cb<Uint8Array>): void {
      if (typeof opts === 'function') return this.get(index, null, opts)
      const callback = cb ?? (() => {})
      const offset = opts?.offset ?? 0
      const reqLen = opts?.length ?? this.chunkLength - offset
      const start = performance.now()
      let cls: { reason: DiskReason; peer?: string } = { reason: 'stream' }
      try {
        cls = ctx.classifyRead(index, offset, reqLen)
      } catch {
        /* Standard: stream */
      }
      const files = this.spans(index * this.chunkLength + offset, reqLen)
      const base = { op: 'read' as const, piece: index, offset, length: reqLen, files, reason: cls.reason, peer: cls.peer }
      withFsRetry<Uint8Array>(
        (done) => this.inner.get(index, opts, done),
        (err, buf) => {
          try {
            const ms = performance.now() - start
            ctx.totals.readOps++
            ctx.interval.readOps++
            ctx.interval.msSum += ms
            if (buf) {
              ctx.totals.bytesRead += buf.length
              ctx.interval.bytesRead += buf.length
            }
            if (err) ctx.totals.errors++
            report({ ...base, length: buf?.length ?? reqLen, ms, error: err ? errText(err) : undefined })
          } catch {
            /* siehe put */
          } finally {
            callback(err, buf)
          }
        },
        this.onRetry(base),
        FS_RETRY_ATTEMPTS,
        50,
        this.transient
      )
    }

    close(cb: Cb = () => {}): void {
      this.closed = true
      try {
        this.inner.close(cb)
      } catch (err) {
        cb(err as Error)
      }
    }

    destroy(cb: Cb = () => {}): void {
      this.closed = true
      try {
        this.inner.destroy(cb)
      } catch (err) {
        cb(err as Error)
      }
    }
  }
}

function errText(err: Error): string {
  const c = errCode(err)
  return c && !String(err.message).startsWith(c) ? `${c}: ${err.message}` : String(err.message)
}
