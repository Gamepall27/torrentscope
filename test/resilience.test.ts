import { describe, expect, it, vi } from 'vitest'
import { RateLimiter, classifyTorrentError, isTransientFsError, retryDelay, safe, withFsRetry } from '../src/main/resilience'

const fsErr = (code: string) => Object.assign(new Error(`${code}: simulated`), { code })

describe('Fehlerklassifikation', () => {
  it('erkennt vorübergehende Dateisystemfehler', () => {
    expect(isTransientFsError(fsErr('EBUSY'))).toBe(true)
    expect(isTransientFsError(fsErr('EPERM'))).toBe(true)
    expect(isTransientFsError(fsErr('ENOSPC'))).toBe(false)
    expect(isTransientFsError(new Error('kaputt'))).toBe(false)
  })
  it('liest den Code auch aus der Nachricht', () => {
    expect(isTransientFsError(new Error('EBUSY: resource busy or locked, open'))).toBe(true)
  })
  it('ordnet Torrent-Fehler richtig zu', () => {
    expect(classifyTorrentError(fsErr('ENOSPC'))).toBe('disk-full')
    expect(classifyTorrentError(fsErr('ENOENT'))).toBe('path-missing')
    expect(classifyTorrentError(fsErr('EBUSY'))).toBe('transient')
    expect(classifyTorrentError(fsErr('EADDRINUSE'))).toBe('transient')
    expect(classifyTorrentError(new Error('Invalid torrent identifier'))).toBe('fatal')
  })
  it('wartet mit wachsendem Abstand, begrenzt auf 15 min', () => {
    expect(retryDelay(1)).toBe(10_000)
    expect(retryDelay(2)).toBe(30_000)
    expect(retryDelay(99)).toBe(900_000)
  })
})

describe('withFsRetry', () => {
  it('ist nach zwei EBUSY erfolgreich und ruft cb genau einmal', async () => {
    let calls = 0
    const retries: number[] = []
    const cb = vi.fn()
    await new Promise<void>((done) =>
      withFsRetry<string>(
        (c) => {
          calls++
          if (calls <= 2) c(fsErr('EBUSY'))
          else c(null, 'ok')
        },
        (err, v) => {
          cb(err, v)
          done()
        },
        (a) => retries.push(a),
        6,
        1
      )
    )
    expect(calls).toBe(3)
    expect(retries).toEqual([1, 2])
    expect(cb).toHaveBeenCalledTimes(1)
    expect(cb).toHaveBeenCalledWith(null, 'ok')
  })
  it('wiederholt bei ENOSPC nicht', async () => {
    let calls = 0
    const err = await new Promise<Error | null>((done) => withFsRetry((c) => (calls++, c(fsErr('ENOSPC'))), (e) => done(e), undefined, 6, 1))
    expect(calls).toBe(1)
    expect((err as NodeJS.ErrnoException).code).toBe('ENOSPC')
  })
  it('gibt nach der Höchstzahl an Versuchen auf', async () => {
    let calls = 0
    const err = await new Promise<Error | null>((done) => withFsRetry((c) => (calls++, c(fsErr('EBUSY'))), (e) => done(e), undefined, 4, 1))
    expect(calls).toBe(4)
    expect(err).toBeTruthy()
  })
  it('fängt synchrone Ausnahmen der Operation ab', async () => {
    const err = await new Promise<Error | null>((done) =>
      withFsRetry(
        () => {
          throw fsErr('EINVAL')
        },
        (e) => done(e),
        undefined,
        3,
        1
      )
    )
    expect((err as NodeJS.ErrnoException).code).toBe('EINVAL')
  })
})

describe('safe / RateLimiter', () => {
  it('safe wirft nie weiter', () => {
    const onError = vi.fn()
    const f = safe(() => {
      throw new Error('x')
    }, onError)
    expect(() => f()).not.toThrow()
    expect(onError).toHaveBeenCalledOnce()
  })
  it('RateLimiter begrenzt pro Zeitfenster', () => {
    const r = new RateLimiter(2, 1000)
    expect(r.allow(0)).toBe(true)
    expect(r.allow(10)).toBe(true)
    expect(r.allow(20)).toBe(false)
    expect(r.allow(1500)).toBe(true)
  })
})

describe('random-access-storage', () => {
  it('wertet "Not opened" nach gescheitertem Öffnen als vorübergehend', () => {
    expect(isTransientFsError(new Error('Not opened'))).toBe(true)
  })
})
