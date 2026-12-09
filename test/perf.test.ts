import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { countBits } from '../src/main/engine/bits'
import { LogBus } from '../src/main/log/LogBus'
import { downsample } from '../src/renderer/src/lib/downsample'
import { IncrementalLogFilter, matchLog, type LogFilter } from '../src/renderer/src/lib/logFilter'
import type { LogEntry } from '../src/shared/types'

const root = mkdtempSync(join(tmpdir(), 'tscope-perf-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

describe('countBits', () => {
  it('zählt wie eine Schleife über get(), inklusive angebrochenem letzten Byte', () => {
    const buffer = new Uint8Array([0b10110000, 0xff, 0b11100000])
    const get = (i: number) => !!(buffer[i >> 3] & (128 >> (i & 7)))
    for (const n of [0, 1, 4, 8, 13, 16, 19, 20, 24]) {
      let expected = 0
      for (let i = 0; i < n; i++) if (get(i)) expected++
      expect(countBits({ buffer, get }, n)).toBe(expected)
    }
  })
})

describe('downsample', () => {
  it('begrenzt die Punktzahl und erhält Spitzen', () => {
    const data = Array.from({ length: 3600 }, (_, i) => ({ t: i, down: i === 1234 ? 999 : 1, up: 0 }))
    const out = downsample(data, ['down', 'up'], 400)
    expect(out.length).toBeLessThanOrEqual(400)
    expect(Math.max(...out.map((p) => p.down))).toBe(999)
    expect(out.at(-1)!.t).toBe(3599)
  })
  it('lässt kurze Reihen unverändert', () => {
    const data = [{ t: 1, v: 2 }]
    expect(downsample(data, ['v'], 400)).toBe(data)
  })
})

const entry = (id: number, cat: LogEntry['cat'], msg: string, level: LogEntry['level'] = 'info'): LogEntry => ({ id, t: id, cat, level, msg })
const filter = (p: Partial<LogFilter> = {}): LogFilter => ({
  cats: new Set(['disk', 'wire', 'net', 'torrent', 'app']),
  minLevel: 'debug',
  ih: '',
  op: 'all',
  reasons: new Set(['download', 'upload', 'verify', 'stream', 'other']),
  wireType: '',
  query: '',
  ...p
})

describe('IncrementalLogFilter', () => {
  it('liefert dasselbe wie komplettes Filtern – auch nach Kürzen und neuen Einträgen', () => {
    const inc = new IncrementalLogFilter()
    let buf = Array.from({ length: 1000 }, (_, i) => entry(i + 1, i % 3 ? 'wire' : 'disk', `Nachricht ${i}`))
    const f = filter({ cats: new Set(['disk']) })
    expect(inc.update(buf, f)).toEqual(buf.filter((e) => matchLog(e, f)))
    // neue Einträge + vorne gekürzt (wie der Ringpuffer im Renderer)
    buf = buf.concat(Array.from({ length: 500 }, (_, i) => entry(1001 + i, 'disk', `neu ${i}`))).slice(300)
    expect(inc.update(buf, f)).toEqual(buf.filter((e) => matchLog(e, f)))
    expect(inc.rebuilds).toBe(1)
    // Filter geändert → einmal komplett neu
    const g = filter({ query: 'neu 4' })
    expect(inc.update(buf, g)).toEqual(buf.filter((e) => matchLog(e, g)))
    expect(inc.rebuilds).toBe(2)
    // Puffer geleert → neu aufbauen
    expect(inc.update([entry(5, 'app', 'x')], g)).toEqual([])
    expect(inc.rebuilds).toBe(3)
  })
})

describe('LogBus – gebündeltes Schreiben', () => {
  it('schreibt viele Einträge mit wenigen write()-Aufrufen und verliert keine Zeile', async () => {
    const dir = join(root, 'logs')
    const bus = new LogBus({ capacity: 100, fileDir: dir })
    for (let i = 0; i < 5000; i++) bus.push({ cat: 'wire', level: 'debug', msg: `m${i}` })
    expect(bus.fileWrites).toBe(0)
    await new Promise((r) => setTimeout(r, 400))
    expect(bus.fileWrites).toBe(1)
    bus.dispose()
    await new Promise((r) => setTimeout(r, 200))
    const file = readdirSync(dir).find((f) => f.endsWith('.ndjson'))!
    const lines = readFileSync(join(dir, file), 'utf8').trim().split('\n')
    expect(lines.length).toBe(5000)
    expect(JSON.parse(lines[4999]).msg).toBe('m4999')
  })
})
