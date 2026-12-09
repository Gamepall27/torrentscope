import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { DiskContext, createInstrumentedStore, mapSpans } from '../src/main/engine/InstrumentedStore'
import type { DiskOpInfo } from '../src/shared/types'

const dir = mkdtempSync(join(tmpdir(), 'tscope-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('mapSpans', () => {
  const files = [
    { path: 'a.bin', length: 10, offset: 0 },
    { path: 'b.bin', length: 5, offset: 10 },
    { path: 'c.bin', length: 20, offset: 15 }
  ]
  it('findet die Datei eines Bereichs', () => {
    expect(mapSpans(files, 2, 4)).toEqual([{ path: 'a.bin', offset: 2, length: 4 }])
  })
  it('teilt Bereiche über Dateigrenzen auf', () => {
    expect(mapSpans(files, 8, 10)).toEqual([
      { path: 'a.bin', offset: 8, length: 2 },
      { path: 'b.bin', offset: 0, length: 5 },
      { path: 'c.bin', offset: 0, length: 3 }
    ])
  })
})

describe('InstrumentedStore', () => {
  const ops: DiskOpInfo[] = []
  const ctx = new DiskContext((op) => ops.push(op))
  const Store = createInstrumentedStore(ctx)
  const files = [
    { path: 'eins.txt', length: 6, offset: 0 },
    { path: 'zwei.txt', length: 10, offset: 6 }
  ]
  const store = new Store(4, { path: dir, files, length: 16 })
  const put = (i: number, s: string) => new Promise<void>((res, rej) => store.put(i, new TextEncoder().encode(s), (e) => (e ? rej(e) : res())))
  const get = (i: number, o?: { offset: number; length: number }) =>
    new Promise<Uint8Array>((res, rej) => store.get(i, o ?? null, (e, b) => (e ? rej(e) : res(b!))))

  it('loggt jeden Schreibvorgang genau einmal mit Datei-Offsets', async () => {
    await put(0, 'ABCD')
    await put(1, 'EFGH')
    await put(2, 'IJKL')
    await put(3, 'MNOP')
    const writes = ops.filter((o) => o.op === 'write')
    expect(writes).toHaveLength(4)
    // Piece 1 (Bytes 4–7) überspannt eins.txt (4–5) und zwei.txt (0–1)
    expect(writes[1].files).toEqual([
      { path: 'eins.txt', offset: 4, length: 2 },
      { path: 'zwei.txt', offset: 0, length: 2 }
    ])
    expect(writes.every((w) => w.reason === 'download' && w.ms >= 0)).toBe(true)
    expect(readFileSync(join(dir, 'eins.txt'), 'utf8')).toBe('ABCDEF')
    expect(readFileSync(join(dir, 'zwei.txt'), 'utf8')).toBe('GHIJKLMNOP')
    expect(ctx.totals.writeOps).toBe(4)
    expect(ctx.totals.bytesWritten).toBe(16)
  })

  it('loggt Lesevorgänge und ordnet Uploads, Hash-Prüfung und Streams zu', async () => {
    ops.length = 0
    ctx.noteUploadRequest(2, 1, 2, '1.2.3.4:6881')
    expect(new TextDecoder().decode(await get(2, { offset: 1, length: 2 }))).toBe('JK')
    ctx.verifying.add(3)
    await get(3)
    ctx.verifying.delete(3)
    await get(0)
    expect(ops.map((o) => [o.op, o.piece, o.reason, o.peer])).toEqual([
      ['read', 2, 'upload', '1.2.3.4:6881'],
      ['read', 3, 'verify', undefined],
      ['read', 0, 'stream', undefined]
    ])
    expect(ops[0].files).toEqual([{ path: 'zwei.txt', offset: 3, length: 2 }])
    const iv = ctx.takeInterval()
    expect(iv.readOps).toBe(3)
    expect(iv.bytesRead).toBe(2 + 4 + 4)
    expect(ctx.takeInterval().readOps).toBe(0)
  })
})

describe('InstrumentedStore – Robustheit', () => {
  /** Simulierter innerer Store: die ersten n Zugriffe schlagen mit dem angegebenen Code fehl */
  function flakyStore(failures: number, code = 'EBUSY') {
    let left = failures
    return class {
      chunkLength: number
      calls = 0
      constructor(chunkLength: number) {
        this.chunkLength = chunkLength
      }
      put(_i: number, _buf: Uint8Array, cb: (err: Error | null) => void) {
        if (left-- > 0) return setTimeout(() => cb(Object.assign(new Error(`${code}: simuliert`), { code })), 0)
        setTimeout(() => cb(null), 0)
      }
      get(_i: number, _o: unknown, cb: (err: Error | null, buf?: Uint8Array) => void) {
        if (left-- > 0) return setTimeout(() => cb(Object.assign(new Error(`${code}: simuliert`), { code })), 0)
        setTimeout(() => cb(null, new Uint8Array(4)), 0)
      }
      close(cb: () => void) {
        cb()
      }
      destroy(cb: () => void) {
        cb()
      }
    }
  }

  it('wiederholt einen gesperrten Schreibzugriff und meldet Erfolg genau einmal', async () => {
    const ops: DiskOpInfo[] = []
    const ctx = new DiskContext((op) => ops.push(op))
    const Store = createInstrumentedStore(ctx, flakyStore(2))
    const store = new Store(4, { files: [{ path: 'x.bin', length: 8, offset: 0 }] })
    const cb = vi.fn()
    await new Promise<void>((done) =>
      store.put(0, new Uint8Array(4), (err) => {
        cb(err)
        done()
      })
    )
    expect(cb).toHaveBeenCalledTimes(1)
    expect(cb).toHaveBeenCalledWith(null)
    expect(ops.filter((o) => o.retry).length).toBe(2)
    expect(ops.at(-1)).toMatchObject({ op: 'write', error: undefined })
    expect(ctx.totals.retries).toBe(2)
    expect(ctx.totals.errors).toBe(0)
  })

  it('reicht ENOSPC sofort weiter (keine Wiederholung)', async () => {
    const ctx = new DiskContext(() => {})
    const Store = createInstrumentedStore(ctx, flakyStore(1, 'ENOSPC'))
    const store = new Store(4, { files: [] })
    const err = await new Promise<Error | null>((done) => store.put(0, new Uint8Array(4), (e) => done(e)))
    expect((err as NodeJS.ErrnoException).code).toBe('ENOSPC')
    expect(ctx.totals.retries).toBe(0)
  })

  it('ruft den Callback auch auf, wenn das Logging wirft', async () => {
    const ctx = new DiskContext(() => {
      throw new Error('Logging kaputt')
    })
    const Store = createInstrumentedStore(ctx, flakyStore(0))
    const store = new Store(4, { files: [] })
    const buf = await new Promise<Uint8Array | undefined>((done) => store.get(0, null, (_e, b) => done(b)))
    expect(buf?.length).toBe(4)
  })
})

describe('InstrumentedStore – dauerhaft kaputter innerer Store', () => {
  it('erzeugt den inneren Store nach „Not opened“ neu und liest danach erfolgreich', async () => {
    let instances = 0
    // Wie random-access-storage: Die erste Instanz öffnet nie wieder, jede neue funktioniert
    class BrokenOnce {
      chunkLength: number
      broken: boolean
      constructor(chunkLength: number) {
        this.chunkLength = chunkLength
        this.broken = instances++ === 0
      }
      put(_i: number, _b: Uint8Array, cb: (e: Error | null) => void) {
        setTimeout(() => cb(this.broken ? new Error('Not opened') : null), 0)
      }
      get(_i: number, _o: unknown, cb: (e: Error | null, b?: Uint8Array) => void) {
        setTimeout(() => (this.broken ? cb(new Error('Not opened')) : cb(null, new Uint8Array(4))), 0)
      }
      close(cb: () => void) {
        cb()
      }
      destroy(cb: () => void) {
        cb()
      }
    }
    const ctx = new DiskContext(() => {})
    const Store = createInstrumentedStore(ctx, BrokenOnce)
    const store = new Store(4, { files: [] })
    const res = await new Promise<{ err: Error | null; buf?: Uint8Array }>((done) => store.get(0, null, (err, buf) => done({ err, buf })))
    expect(res.err).toBeNull()
    expect(res.buf?.length).toBe(4)
    expect(instances).toBe(2)
    expect(ctx.totals.reopens).toBe(1)
  })
})
