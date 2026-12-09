/**
 * Ersatz für WebTorrents `RarityMap.getRarestPiece`.
 *
 * WebTorrent ruft getRarestPiece in `trySelectWire` in einer Schleife auf: Lehnt `_request`
 * das gelieferte Piece ab (z. B. weil alle Blöcke schon bei anderen Peers angefragt sind),
 * landet es in `tried`, und die Suche beginnt von vorn – jedes Mal über alle fehlenden Pieces.
 * Das ist O(fehlende Pieces × abgelehnte Pieces) pro empfangenem Block und hat den
 * Main-Prozess bei einem 4-GB-Torrent wiederholt bis zu 1,1 s blockiert.
 *
 * Hier wird beim ersten Aufruf einmal gefiltert. Folgeaufrufe mit derselben Filterfunktion
 * (dieselbe Schleife) bekommen die übrigen Kandidaten der Reihe nach, sortiert nach
 * Verfügbarkeit, bei Gleichstand in zufälliger Reihenfolge. Das ist dieselbe Auswahl wie
 * beim Original (seltenstes Piece, bei Gleichstand zufällig), nur ohne erneutes Durchsuchen.
 */

export interface PickerSource {
  /** Bitfield der vorhandenen Pieces */
  bitfield(): { get(i: number): boolean } | null | undefined
  /** Verfügbarkeit je Piece (Anzahl Peers, die es haben) */
  availability(): number[] | null | undefined
}

export type PieceFilter = (i: number) => boolean

export interface RarestPicker {
  pick(filter?: PieceFilter): number
  /** Nach einem verifizierten Piece aufrufen: Liste der fehlenden Pieces neu aufbauen */
  invalidate(): void
  /** Anzahl kompletter Durchläufe über die fehlenden Pieces (für Tests/Diagnose) */
  scans: number
}

/** Die Liste der fehlenden Pieces wird spätestens nach dieser Zeit neu aufgebaut */
const MISSING_TTL_MS = 2000

export function createRarestPicker(src: PickerSource, random: () => number = Math.random, now: () => number = Date.now): RarestPicker {
  let missing: number[] | null = null
  let builtAt = 0
  // Zustand der laufenden Schleife in trySelectWire
  let loopFilter: PieceFilter | null = null
  let loopCandidates: number[] = []
  let loopFirst = -1
  let loopOrder: number[] | null = null
  let loopPos = 0

  const picker: RarestPicker = {
    scans: 0,
    invalidate() {
      missing = null
      loopFilter = null
      loopOrder = null
    },
    pick(filter) {
      const bf = src.bitfield()
      const avail = src.availability()
      if (!bf || !avail) return -1
      const t = now()
      if (!missing || t - builtAt > MISSING_TTL_MS) {
        const out: number[] = []
        for (let i = 0, n = avail.length; i < n; i++) if (!bf.get(i)) out.push(i)
        missing = out
        builtAt = t
        loopFilter = null
      }

      // Folgeaufruf derselben Schleife: das letzte Piece wurde abgelehnt → nächster Kandidat
      if (filter && filter === loopFilter) {
        if (!loopOrder) loopOrder = orderCandidates(loopCandidates, loopFirst, avail, random)
        while (loopPos < loopOrder.length) {
          const i = loopOrder[loopPos++]
          if (!bf.get(i) && filter(i)) return i
        }
        return -1
      }

      // Erster Aufruf: einmal filtern, seltenstes Piece wählen (bei Gleichstand zufällig)
      picker.scans++
      const candidates: number[] = []
      let min = Infinity
      let minCount = 0
      for (const i of missing) {
        if (bf.get(i)) continue
        if (filter && !filter(i)) continue
        candidates.push(i)
        const a = avail[i]
        if (a < min) {
          min = a
          minCount = 1
        } else if (a === min) minCount++
      }
      let chosen = -1
      if (candidates.length) {
        let k = (random() * minCount) | 0
        for (const i of candidates) {
          if (avail[i] !== min) continue
          if (k-- === 0) {
            chosen = i
            break
          }
        }
      }
      loopFilter = filter ?? null
      loopCandidates = candidates
      loopFirst = chosen
      loopOrder = null
      loopPos = 0
      return chosen
    }
  }
  return picker
}

/** Übrige Kandidaten: nach Verfügbarkeit aufsteigend, innerhalb gleicher Verfügbarkeit gemischt */
function orderCandidates(candidates: number[], exclude: number, avail: number[], random: () => number): number[] {
  const out = candidates.filter((i) => i !== exclude)
  for (let i = out.length - 1; i > 0; i--) {
    const j = (random() * (i + 1)) | 0
    const tmp = out[i]
    out[i] = out[j]
    out[j] = tmp
  }
  // Array.prototype.sort ist stabil → die Mischung bleibt innerhalb gleicher Verfügbarkeit erhalten
  return out.sort((a, b) => avail[a] - avail[b])
}
