export interface PieSlice {
  /** Ländercode, '??' für unbekannt, 'other' für die Sammelgruppe */
  code: string
  n: number
  /** Anteil an allen Verbindungen (0–1) */
  share: number
  /** Nur bei 'other': wie viele Länder zusammengefasst sind */
  countries?: number
}

/**
 * Teilt Zählungen je Land in Kuchenstücke auf: die größten Länder einzeln (höchstens `maxSlices`
 * und nur mit mindestens `minShare` Anteil), alle übrigen zusammen als „Andere“.
 */
export function pieSlices(counts: Record<string, number> | undefined, maxSlices = 9, minShare = 0.02): PieSlice[] {
  const entries = Object.entries(counts ?? {})
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  const total = entries.reduce((a, [, n]) => a + n, 0)
  if (!total) return []
  const slices: PieSlice[] = []
  let restN = 0
  let restCountries = 0
  for (const [code, n] of entries) {
    if (slices.length < maxSlices && n / total >= minShare) slices.push({ code, n, share: n / total })
    else {
      restN += n
      restCountries++
    }
  }
  // Ein einzelnes übriges Land braucht keine Sammelgruppe
  if (restCountries === 1) {
    const [code, n] = entries.find(([c]) => !slices.some((s) => s.code === c))!
    slices.push({ code, n, share: n / total })
  } else if (restCountries > 1) {
    slices.push({ code: 'other', n: restN, share: restN / total, countries: restCountries })
  }
  return slices
}
