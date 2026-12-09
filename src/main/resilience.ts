// Bausteine für Fehlertoleranz: Fehler klassifizieren, wiederholen, Handler absichern.
// Reine Funktionen ohne Electron-Abhängigkeit, damit sie per vitest testbar sind.

export type ErrorKind = 'disk-full' | 'path-missing' | 'transient' | 'fatal'

/** Fehlercodes, die unter Windows typischerweise nur kurz auftreten (Virenscanner, Explorer-Vorschau, Indexer) */
const TRANSIENT_FS = new Set(['EBUSY', 'EPERM', 'EACCES', 'EAGAIN', 'EMFILE', 'ENFILE', 'UNKNOWN', 'ETIMEDOUT', 'EIO'])
const TRANSIENT_NET = new Set(['ECONNRESET', 'ETIMEDOUT', 'EADDRINUSE', 'ENETUNREACH', 'EHOSTUNREACH', 'EPIPE', 'ECONNREFUSED'])

export function errCode(err: unknown): string | undefined {
  const e = err as { code?: unknown; message?: unknown } | null
  if (e && typeof e.code === 'string') return e.code
  // Manche Bibliotheken verlieren den Code und behalten nur die Nachricht ("EBUSY: resource busy …")
  const m = typeof e?.message === 'string' ? /\b(E[A-Z]{3,})\b/.exec(e.message) : null
  return m?.[1]
}

export function errMessage(err: unknown): string {
  if (err instanceof Error) return err.message
  if (typeof err === 'string') return err
  try {
    return JSON.stringify(err)
  } catch {
    return String(err)
  }
}

export function isTransientFsError(err: unknown): boolean {
  const c = errCode(err)
  if (c && TRANSIENT_FS.has(c)) return true
  // random-access-storage: vorheriges Öffnen ist gescheitert (z. B. Datei gesperrt) – nächster Zugriff öffnet neu
  return errMessage(err) === 'Not opened'
}

export function classifyTorrentError(err: unknown): ErrorKind {
  const c = errCode(err)
  if (c === 'ENOSPC' || c === 'EDQUOT') return 'disk-full'
  if (c === 'ENOENT' || c === 'ENODEV' || c === 'ENOTDIR' || c === 'ENXIO') return 'path-missing'
  if (c && (TRANSIENT_FS.has(c) || TRANSIENT_NET.has(c))) return 'transient'
  const msg = errMessage(err).toLowerCase()
  if (/timed? ?out|socket|network|econn/.test(msg)) return 'transient'
  return 'fatal'
}

const RETRY_STEPS = [10_000, 30_000, 60_000, 300_000, 900_000]

/** Wartezeit vor dem n-ten erneuten Start (attempt ab 1) */
export function retryDelay(attempt: number): number {
  return RETRY_STEPS[Math.min(Math.max(attempt, 1), RETRY_STEPS.length) - 1]
}

export const MAX_TORRENT_RETRIES = 8
export const FS_RETRY_ATTEMPTS = 7

type Cb<T> = (err: Error | null, value?: T) => void

/**
 * Führt eine callback-basierte fs-Operation aus und wiederholt sie bei vorübergehenden
 * Fehlern (bis zu FS_RETRY_ATTEMPTS Versuche, 50 ms → 1,6 s). onRetry meldet jeden Versuch.
 */
export function withFsRetry<T>(
  op: (cb: Cb<T>) => void,
  cb: Cb<T>,
  onRetry?: (attempt: number, err: Error, delayMs: number) => void,
  attempts = FS_RETRY_ATTEMPTS,
  baseDelay = 50,
  isTransient: (err: unknown) => boolean = isTransientFsError
): void {
  let attempt = 0
  const run = (): void => {
    attempt++
    let called = false
    const done: Cb<T> = (err, value) => {
      if (called) return
      called = true
      if (err && attempt < attempts && isTransient(err)) {
        const delay = baseDelay * 2 ** (attempt - 1)
        try {
          onRetry?.(attempt, err, delay)
        } catch {
          /* Logging darf nie stören */
        }
        setTimeout(run, delay)
        return
      }
      cb(err, value)
    }
    try {
      op(done)
    } catch (err) {
      done(err as Error)
    }
  }
  run()
}

/** Ruft fn auf; wirft fn, wird der Fehler an onError gemeldet statt weitergereicht. */
export function safe<A extends unknown[], R>(fn: (...args: A) => R, onError: (err: unknown) => void): (...args: A) => R | undefined {
  return (...args: A) => {
    try {
      const r = fn(...args)
      if (r && typeof (r as { catch?: unknown }).catch === 'function') {
        ;(r as unknown as Promise<unknown>).catch(onError)
      }
      return r
    } catch (err) {
      try {
        onError(err)
      } catch {
        /* ignorieren */
      }
      return undefined
    }
  }
}

/** Begrenzt, wie oft etwas pro Zeitfenster passieren darf (z. B. Toasts, Neustarts) */
export class RateLimiter {
  private hits: number[] = []
  constructor(
    private max: number,
    private windowMs: number
  ) {}

  allow(now = Date.now()): boolean {
    this.hits = this.hits.filter((t) => now - t < this.windowMs)
    if (this.hits.length >= this.max) return false
    this.hits.push(now)
    return true
  }
}
