export interface PieSlice {
  /** Ländercode, '??' für unbekannt, 'other' für die Sammelgruppe */
  code: string
  n: number
  /** Anteil an allen Verbindungen (0–1) */
  share: number
  /** Nur bei 'other': wie viele Länder zusammengefasst sind */
  countries?: number
  /** Nur bei 'other': die zusammengefassten Länder einzeln (absteigend) */
  members?: PieSlice[]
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
  const rest: PieSlice[] = []
  for (const [code, n] of entries) {
    const slice = { code, n, share: n / total }
    if (slices.length < maxSlices && slice.share >= minShare) slices.push(slice)
    else rest.push(slice)
  }
  // Ein einzelnes übriges Land braucht keine Sammelgruppe
  if (rest.length === 1) slices.push(rest[0])
  else if (rest.length > 1) {
    const n = rest.reduce((a, r) => a + r.n, 0)
    slices.push({ code: 'other', n, share: n / total, countries: rest.length, members: rest })
  }
  return slices
}
