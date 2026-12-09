import type { DiskReason, LogCategory, LogEntry, LogLevel } from '@shared/types'

export const LEVEL_RANK: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 }

export interface LogFilter {
  cats: Set<LogCategory>
  minLevel: LogLevel
  /** infoHash oder leer */
  ih: string
  op: 'all' | 'read' | 'write'
  reasons: Set<DiskReason>
  wireType: string
  /** bereits kleingeschrieben */
  query: string
}

// Kleingeschriebene Nachricht pro Eintrag nur einmal berechnen (Suche läuft bei jedem Tastendruck)
const lowerCache = new WeakMap<LogEntry, string>()
function lower(e: LogEntry): string {
  let s = lowerCache.get(e)
  if (s === undefined) {
    s = e.msg.toLowerCase()
    lowerCache.set(e, s)
  }
  return s
}

export function matchLog(e: LogEntry, f: LogFilter): boolean {
  if (!f.cats.has(e.cat)) return false
  if (LEVEL_RANK[e.level] < LEVEL_RANK[f.minLevel]) return false
  if (f.ih && e.ih !== f.ih) return false
  if (e.disk) {
    if (f.op !== 'all' && e.disk.op !== f.op) return false
    if (!f.reasons.has(e.disk.reason)) return false
  }
  if (f.wireType && e.wire && !e.wire.type.includes(f.wireType)) return false
  if (f.query && !lower(e).includes(f.query) && !(e.wire?.peer ?? '').includes(f.query)) return false
  return true
}

function filterKey(f: LogFilter): string {
  return [[...f.cats].sort().join(','), f.minLevel, f.ih, f.op, [...f.reasons].sort().join(','), f.wireType, f.query].join('|')
}

/** Erster Index mit entries[i].id > id (entries sind nach id aufsteigend sortiert) */
function firstAfter(entries: { id: number }[], id: number): number {
  let lo = 0
  let hi = entries.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (entries[mid].id > id) hi = mid
    else lo = mid + 1
  }
  return lo
}

/**
 * Hält das Filterergebnis über einem wachsenden Ringpuffer aktuell: Bei neuen Einträgen
 * werden nur diese geprüft, gekürzte (älteste) Einträge werden vorne entfernt. Komplett
 * neu gefiltert wird nur, wenn sich der Filter ändert oder der Puffer geleert wurde.
 */
export class IncrementalLogFilter {
  rows: LogEntry[] = []
  /** Anzahl kompletter Neuberechnungen (für Tests/Diagnose) */
  rebuilds = 0
  private key = ''
  private lastId = 0

  update(entries: LogEntry[], f: LogFilter): LogEntry[] {
    const key = filterKey(f)
    const tailId = entries.length ? entries[entries.length - 1].id : 0
    if (key !== this.key || tailId < this.lastId) {
      this.key = key
      this.rebuilds++
      const out: LogEntry[] = []
      for (const e of entries) if (matchLog(e, f)) out.push(e)
      this.rows = out
    } else {
      // Vorne gekürzte Einträge entfernen
      const firstId = entries.length ? entries[0].id : Infinity
      if (this.rows.length && this.rows[0].id < firstId) {
        const cut = firstAfter(this.rows, firstId - 1)
        this.rows = this.rows.slice(cut)
      }
      // Nur neue Einträge prüfen
      const start = firstAfter(entries, this.lastId)
      if (start < entries.length) {
        const added: LogEntry[] = []
        for (let i = start; i < entries.length; i++) if (matchLog(entries[i], f)) added.push(entries[i])
        // Neues Array, damit React/Memos die Änderung sehen
        if (added.length) this.rows = this.rows.concat(added)
      }
    }
    this.lastId = tailId
    return this.rows
  }
}
