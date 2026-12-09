import { describe, expect, it } from 'vitest'
import { pieSlices } from '../src/renderer/src/lib/countryPie'

describe('pieSlices', () => {
  it('liefert nichts ohne Verbindungen', () => {
    expect(pieSlices(undefined)).toEqual([])
    expect(pieSlices({})).toEqual([])
  })

  it('fasst kleine Länder zu „Andere“ zusammen', () => {
    const s = pieSlices({ DE: 50, US: 30, FR: 10, NL: 1, IT: 1, ES: 1 }, 9, 0.05)
    expect(s.map((x) => x.code)).toEqual(['DE', 'US', 'FR', 'other'])
    expect(s.at(-1)).toMatchObject({ n: 3, countries: 3 })
    expect(s.at(-1)?.members?.map((m) => m.code)).toEqual(['ES', 'IT', 'NL'])
    expect(s.reduce((a, x) => a + x.share, 0)).toBeCloseTo(1)
  })

  it('begrenzt die Anzahl der Stücke', () => {
    const counts = Object.fromEntries(['AA', 'BB', 'CC', 'DD', 'EE'].map((c, i) => [c, 10 - i]))
    const s = pieSlices(counts, 3, 0)
    expect(s.map((x) => x.code)).toEqual(['AA', 'BB', 'CC', 'other'])
    expect(s[3]).toMatchObject({ n: 13, countries: 2 })
  })

  it('zeigt ein einzelnes übriges Land direkt statt als „Andere“', () => {
    const s = pieSlices({ DE: 90, US: 10, FR: 1 }, 2, 0)
    expect(s.map((x) => x.code)).toEqual(['DE', 'US', 'FR'])
  })
})
