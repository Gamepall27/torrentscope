import { describe, expect, it } from 'vitest'
import { DiskContext, createInstrumentedStore } from '../src/main/engine/InstrumentedStore'
import { PRESSURE_RATE, WriteBacklog, effectiveDownRate, minFreeMem, underPressure } from '../src/main/engine/memoryGuard'

const GiB = 1024 ** 3

describe('WriteBacklog', () => {
  it('meldet Rückstau über der oberen und Entwarnung unter der unteren Grenze', () => {
    const changes: boolean[] = []
    const b = new WriteBacklog(100, 50)
    b.onChange = (a) => changes.push(a)
    b.add(60)
    b.add(30)
    expect(b.active).toBe(false)
    b.add(20) // 110
    expect(b.active).toBe(true)
    b.done(40) // 70 – noch über der unteren Grenze
    expect(b.active).toBe(true)
    b.done(30) // 40
    expect(b.active).toBe(false)
    expect(changes).toEqual([true, false])
  })

  it('wird nie negativ und übersteht einen werfenden Listener', () => {
    const b = new WriteBacklog(10, 5)
    b.onChange = () => {
      throw new Error('kaputt')
    }
    b.add(20)
    b.done(50)
    expect(b.bytes).toBe(0)
    expect(b.active).toBe(false)
  })

  it('zählt im Store, bis das Schreiben fertig ist', async () => {
    let finish: (() => void) | null = null
    class SlowInner {
      chunkLength: number
      constructor(len: number) {
        this.chunkLength = len
      }
      put(_i: number, _b: Uint8Array, cb: (e: Error | null) => void) {
        finish = () => cb(null)
      }
      get() {}
      close(cb: () => void) {
        cb()
      }
      destroy(cb: () => void) {
        cb()
      }
    }
    const ctx = new DiskContext(() => {})
    ctx.backlog = new WriteBacklog(1000, 500)
    const Store = createInstrumentedStore(ctx, SlowInner)
    const store = new Store(8, { files: [] })
    const done = new Promise<void>((res) => store.put(0, new Uint8Array(8), () => res()))
    expect(ctx.backlog.bytes).toBe(8)
    finish!()
    await done
    expect(ctx.backlog.bytes).toBe(0)
  })
})

describe('underPressure', () => {
  const ok = { heapUsed: 1 * GiB, heapLimit: 4 * GiB, freeMem: 8 * GiB, totalMem: 16 * GiB }

  it('erkennt vollen Heap mit Hysterese', () => {
    expect(underPressure(ok, false)).toBe(false)
    expect(underPressure({ ...ok, heapUsed: 3.3 * GiB }, false)).toBe(true)
    // 75 %: bleibt gebremst, bis unter 70 %
    expect(underPressure({ ...ok, heapUsed: 3 * GiB }, true)).toBe(true)
    expect(underPressure({ ...ok, heapUsed: 3 * GiB }, false)).toBe(false)
    expect(underPressure({ ...ok, heapUsed: 2.5 * GiB }, true)).toBe(false)
  })

  it('erkennt knappen System-RAM', () => {
    const min = minFreeMem(ok.totalMem)
    expect(min).toBe(512 * 1024 * 1024)
    expect(underPressure({ ...ok, freeMem: min - 1 }, false)).toBe(true)
    expect(underPressure({ ...ok, freeMem: min * 1.5 }, true)).toBe(true)
    expect(underPressure({ ...ok, freeMem: min * 3 }, true)).toBe(false)
  })
})

describe('effectiveDownRate', () => {
  it('drosselt nur bei Druck und nie über das eigene Limit', () => {
    expect(effectiveDownRate(-1, false)).toBe(-1)
    expect(effectiveDownRate(-1, true)).toBe(PRESSURE_RATE)
    expect(effectiveDownRate(100 * 1024, true)).toBe(100 * 1024)
    expect(effectiveDownRate(10 * 1024 * 1024, true)).toBe(PRESSURE_RATE)
  })
})
