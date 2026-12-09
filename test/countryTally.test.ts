import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { CountryTally, sanitizeCountryCounts } from '../src/main/engine/countryTally'
import { Persistence } from '../src/main/persistence'

const geo: Record<string, string> = { '1.1.1.1': 'DE', '2.2.2.2': 'US', '3.3.3.3': 'DE' }
const lookup = (ip: string) => geo[ip]

describe('CountryTally', () => {
  it('zählt jede Verbindung genau einmal je Land', () => {
    const t = new CountryTally()
    t.record('1.1.1.1', lookup)
    t.record('2.2.2.2', lookup)
    t.record('3.3.3.3', lookup)
    // derselbe Peer verbindet sich erneut → weitere Verbindung
    t.record('1.1.1.1', lookup)
    t.record('9.9.9.9', lookup)
    t.record(undefined, lookup)
    expect(t.counts).toEqual({ DE: 3, US: 1, '??': 2 })
  })

  it('merkt Verbindungen vor, bis GeoIP geladen ist', () => {
    const t = new CountryTally()
    t.record('1.1.1.1', null)
    t.record('2.2.2.2', null)
    expect(t.counts).toEqual({})
    expect(t.pendingCount).toBe(2)
    t.flush(lookup)
    expect(t.counts).toEqual({ DE: 1, US: 1 })
    expect(t.pendingCount).toBe(0)
    // nach dem Nachzählen bleibt nichts doppelt
    t.record('3.3.3.3', lookup)
    expect(t.counts).toEqual({ DE: 2, US: 1 })
  })

  it('schreibt in das übergebene Objekt und setzt es beim Zurücksetzen in-place zurück', () => {
    const stored: Record<string, number> = { FR: 4 }
    const t = new CountryTally(stored)
    t.record('2.2.2.2', lookup)
    expect(stored).toEqual({ FR: 4, US: 1 })
    t.record('1.1.1.1', null)
    t.reset()
    expect(stored).toEqual({})
    expect(t.pendingCount).toBe(0)
  })

  it('verwirft ungültige gespeicherte Einträge', () => {
    expect(sanitizeCountryCounts({ DE: 3, US: 2.7, xx: 1, '??': 1, FR: -1, IT: 'a', ES: Infinity })).toEqual({ DE: 3, US: 2, '??': 1 })
    expect(sanitizeCountryCounts(null)).toEqual({})
    expect(sanitizeCountryCounts([1, 2])).toEqual({})
  })
})

describe('Länderzählung in session.json', () => {
  const root = mkdtempSync(join(tmpdir(), 'tscope-countries-'))
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  it('übersteht einen Neustart', () => {
    const p = new Persistence(root)
    const { totals } = p.loadSession()
    expect(totals.countries).toEqual({})
    const since = totals.countriesSince
    expect(since).toBeGreaterThan(0)
    const t = new CountryTally(totals.countries)
    t.record('1.1.1.1', lookup)
    t.record('2.2.2.2', lookup)
    p.saveSession([], totals)

    const reloaded = new Persistence(root).loadSession().totals
    expect(reloaded.countries).toEqual({ DE: 1, US: 1 })
    expect(reloaded.countriesSince).toBe(since)
  })
})
