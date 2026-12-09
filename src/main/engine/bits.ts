// Bit-Hilfen für BitTorrent-Bitfields (MSB zuerst)

/** Anzahl gesetzter Bits pro Byte */
const POPCOUNT = new Uint8Array(256).map((_, i) => {
  let c = 0
  for (let x = i; x; x >>= 1) c += x & 1
  return c
})

/** Zählt die gesetzten Bits eines Bitfields (bittorrent-Bitfield: .buffer, MSB zuerst) bis numBits */
export function countBits(bf: { buffer?: Uint8Array; get(i: number): boolean }, numBits: number): number {
  const buf = bf.buffer
  if (!buf) {
    let c = 0
    for (let i = 0; i < numBits; i++) if (bf.get(i)) c++
    return c
  }
  const full = Math.min(buf.length, numBits >> 3)
  let c = 0
  for (let i = 0; i < full; i++) c += POPCOUNT[buf[i]]
  const rest = numBits & 7
  if (rest && full < buf.length) c += POPCOUNT[buf[full] & (0xff << (8 - rest)) & 0xff]
  return c
}

export interface PieceLayout {
  pieceLength: number
  lastPieceLength: number
  numPieces: number
  /** true, wenn das Piece verifiziert vorhanden ist */
  has(index: number): boolean
  /** Noch fehlende Bytes eines nicht verifizierten Pieces */
  missing(index: number): number
}

/**
 * Heruntergeladene Bytes einer Datei (Ersatz für WebTorrents `file.downloaded`).
 * WebTorrent zieht bei einer Datei, die genau auf einer Piece-Grenze endet, das ganze
 * letzte Piece ab: Eine fertige 129-MB-Datei steht dann dauerhaft bei 99,9 %.
 */
export function fileDownloaded(layout: PieceLayout, offset: number, length: number): number {
  if (length <= 0 || layout.numPieces <= 0) return 0
  const { pieceLength } = layout
  const start = Math.floor(offset / pieceLength)
  const end = Math.min(layout.numPieces - 1, Math.floor((offset + length - 1) / pieceLength))
  const fileEnd = offset + length
  let downloaded = 0
  for (let i = start; i <= end; i++) {
    const pieceStart = i * pieceLength
    const len = i === layout.numPieces - 1 ? layout.lastPieceLength : pieceLength
    const got = layout.has(i) ? len : Math.max(0, len - layout.missing(i))
    if (!got) continue
    // Nur den Teil des Pieces zählen, der zu dieser Datei gehört (anteilig bei angefangenen Pieces)
    const from = Math.max(pieceStart, offset)
    const to = Math.min(pieceStart + len, fileEnd)
    const overlap = Math.max(0, to - from)
    downloaded += got === len ? overlap : Math.min(overlap, got)
  }
  return Math.min(downloaded, length)
}
