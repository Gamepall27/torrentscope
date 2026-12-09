/** Anzahl Peer-Verbindungen je Ländercode ('??' = unbekannt). */
export type CountryCounts = Record<string, number>

/** Ländercode einer IP; undefined, wenn die GeoIP-Datenbank keinen Treffer hat. */
export type CountryLookup = (ip: string) => string | undefined

/** Höchstens so viele Verbindungen merken, solange die GeoIP-Datenbank noch lädt. */
const MAX_PENDING = 10_000

/** Übernimmt aus gespeicherten Daten nur gültige Einträge (Ländercode → nicht-negative Ganzzahl). */
export function sanitizeCountryCounts(v: unknown): CountryCounts {
  const out: CountryCounts = {}
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out
  for (const [k, n] of Object.entries(v as Record<string, unknown>)) {
    if (!/^([A-Z]{2}|\?\?)$/.test(k)) continue
    if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) continue
    out[k] = Math.floor(n)
  }
  return out
}

/**
 * Zählt über die gesamte Laufzeit (und über Neustarts hinweg), mit welchen Ländern
 * Verbindungen bestanden. Jede neue Peer-Verbindung zählt genau einmal – egal wie
 * lange sie besteht. Baut derselbe Peer später erneut eine Verbindung auf, zählt das
 * als weitere Verbindung.
 *
 * Verbindungen, die entstehen, bevor die GeoIP-Datenbank geladen ist, werden vorgemerkt
 * und beim ersten Aufruf mit verfügbarer Datenbank nachgezählt.
 */
export class CountryTally {
  private pending: string[] = []

  /** `counts` wird direkt fortgeschrieben (es ist das persistierte Objekt). */
  constructor(public counts: CountryCounts = {}) {}

  /** Eine neue Verbindung zählen. `lookup` ist null, solange GeoIP noch nicht bereit ist. */
  record(ip: string | undefined, lookup: CountryLookup | null): void {
    if (!ip) return this.bump('??')
    if (!lookup) {
      if (this.pending.length < MAX_PENDING) this.pending.push(ip)
      else this.bump('??')
      return
    }
    this.flush(lookup)
    this.bump(lookup(ip) ?? '??')
  }

  /** Vorgemerkte Verbindungen zählen, sobald GeoIP bereit ist. */
  flush(lookup: CountryLookup): void {
    if (!this.pending.length) return
    for (const ip of this.pending.splice(0)) this.bump(lookup(ip) ?? '??')
  }

  /** Noch nicht zugeordnete Verbindungen (GeoIP lädt noch) */
  get pendingCount(): number {
    return this.pending.length
  }

  reset(): void {
    for (const k of Object.keys(this.counts)) delete this.counts[k]
    this.pending = []
  }

  private bump(code: string): void {
    this.counts[code] = (this.counts[code] ?? 0) + 1
  }
}
