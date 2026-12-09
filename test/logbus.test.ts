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
