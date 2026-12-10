import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { LogBus } from '../src/main/log/LogBus'
import type { LogEntry } from '../src/shared/types'

describe('LogBus', () => {
  it('verwirft bei vollem Ringpuffer die ältesten Einträge', () => {
    const bus = new LogBus({ capacity: 3 })
    for (let i = 0; i < 5; i++) bus.push({ cat: 'app', level: 'info', msg: `m${i}` })
    expect(bus.toArray().map((e) => e.msg)).toEqual(['m2', 'm3', 'm4'])
    expect(bus.size).toBe(3)
  })

  it('bündelt Einträge für die UI', () => {
    vi.useFakeTimers()
    const batches: LogEntry[][] = []
    const bus = new LogBus({ capacity: 100, flushMs: 250, onFlush: (b) => batches.push(b) })
    for (let i = 0; i < 10; i++) bus.push({ cat: 'disk', level: 'debug', msg: `d${i}` })
    expect(batches).toHaveLength(0)
    vi.advanceTimersByTime(260)
    expect(batches).toHaveLength(1)
    expect(batches[0]).toHaveLength(10)
    vi.advanceTimersByTime(1000)
    expect(batches).toHaveLength(1)
    bus.dispose()
    vi.useRealTimers()
  })

  it('filtert nach Kategorie, Stufe, Torrent und Text', () => {
    const bus = new LogBus({ capacity: 100 })
    bus.push({ cat: 'disk', level: 'debug', ih: 'a', msg: 'LESEN Piece #1' })
    bus.push({ cat: 'wire', level: 'debug', ih: 'a', msg: '→ request' })
    bus.push({ cat: 'app', level: 'warn', msg: 'Warnung' })
    bus.push({ cat: 'disk', level: 'debug', ih: 'b', msg: 'SCHREIBEN Piece #2' })
    expect(bus.query({ cats: ['disk'] })).toHaveLength(2)
    expect(bus.query({ ih: 'a' })).toHaveLength(2)
    expect(bus.query({ minLevel: 'warn' })).toHaveLength(1)
    expect(bus.query({ text: 'schreiben' })[0].ih).toBe('b')
    expect(bus.query({ limit: 2 }).map((e) => e.msg)).toEqual(['Warnung', 'SCHREIBEN Piece #2'])
  })

  it('vergibt fortlaufende IDs und kann die Kapazität ändern', () => {
    const bus = new LogBus({ capacity: 5 })
    for (let i = 0; i < 5; i++) bus.push({ cat: 'app', level: 'info', msg: `${i}` })
    bus.setCapacity(2)
    expect(bus.toArray().map((e) => e.id)).toEqual([4, 5])
  })
})

describe('LogBus – Robustheit', () => {
  it('wirft nicht, wenn die Logdatei nicht geschrieben werden kann', () => {
    // Ein Pfad unterhalb einer Datei kann nie ein Ordner werden
    const bus = new LogBus({ capacity: 100, fileDir: join(__filename, 'unmöglich') })
    expect(() => {
      for (let i = 0; i < 10; i++) bus.push({ cat: 'app', level: 'info', msg: `x${i}` })
    }).not.toThrow()
    expect(bus.toArray().some((e) => e.msg.includes('Logdatei nicht schreibbar'))).toBe(true)
    bus.dispose()
  })

  it('übersteht eine werfende UI-Weitergabe', () => {
    const bus = new LogBus({
      capacity: 100,
      onFlush: () => {
        throw new Error('Fenster weg')
      }
    })
    bus.push({ cat: 'app', level: 'info', msg: 'a' })
    expect(() => bus.flush()).not.toThrow()
    bus.dispose()
  })
})

describe('LogBus – Logdatei bei langsamer Platte', () => {
  it('verwirft Zeilen, solange der Schreibpuffer voll ist, und vermerkt die Anzahl', async () => {
    const { mkdtempSync, readdirSync, readFileSync, rmSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { MAX_FILE_PENDING_BYTES } = await import('../src/main/log/LogBus')
    const dir = mkdtempSync(join(tmpdir(), 'tscope-log-'))
    const bus = new LogBus({ capacity: 100, fileDir: dir })
    bus.push({ cat: 'app', level: 'info', msg: 'erste' })
    bus.flushFile()
    const file = (bus as any).file
    Object.defineProperty(file, 'writableLength', { value: MAX_FILE_PENDING_BYTES + 1, configurable: true })
    for (let i = 0; i < 3; i++) bus.push({ cat: 'disk', level: 'debug', msg: `weg${i}` })
    bus.flushFile()
    expect(bus.fileDropped).toBe(3)
    Object.defineProperty(file, 'writableLength', { value: 0, configurable: true })
    bus.push({ cat: 'app', level: 'info', msg: 'danach' })
    bus.dispose()
    await new Promise((r) => file.once('finish', r))
    const text = readFileSync(join(dir, readdirSync(dir)[0]), 'utf8')
    expect(text).toContain('erste')
    expect(text).not.toContain('weg1')
    expect(text).toContain('3 Log-Einträge nicht in die Logdatei geschrieben')
    expect(text).toContain('danach')
    expect(bus.fileDropped).toBe(0)
    rmSync(dir, { recursive: true, force: true })
  })
})
