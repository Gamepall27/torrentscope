import { describe, expect, it } from 'vitest'
import { fileDownloaded, type PieceLayout } from '../src/main/engine/bits'

function layout(total: number, pieceLength: number, have: (i: number) => boolean, missing: (i: number) => number = () => pieceLength): PieceLayout {
  const numPieces = Math.ceil(total / pieceLength)
  return { pieceLength, lastPieceLength: total - (numPieces - 1) * pieceLength, numPieces, has: have, missing }
}

describe('fileDownloaded', () => {
  it('zählt eine fertige Datei, die genau auf einer Piece-Grenze endet, vollständig (WebTorrent: 99,9 %)', () => {
    const total = 1032 * 131072
    expect(fileDownloaded(layout(total, 131072, () => true), 0, total)).toBe(total)
  })

  it('teilt Pieces an Dateigrenzen korrekt auf', () => {
    // Zwei Dateien 150 + 100 Bytes, Pieces à 64 Bytes, alles vorhanden
    const l = layout(250, 64, () => true)
    expect(fileDownloaded(l, 0, 150)).toBe(150)
    expect(fileDownloaded(l, 150, 100)).toBe(100)
    // Datei auf Piece-Grenze (Padding-Fall): 128 + 122 Bytes
    expect(fileDownloaded(l, 0, 128)).toBe(128)
    expect(fileDownloaded(l, 128, 122)).toBe(122)
  })

  it('zählt nur vorhandene Pieces und anteilig angefangene', () => {
    // 4 Pieces à 100 Bytes, Piece 1 fehlt, Piece 2 halb da
    const l = layout(400, 100, (i) => i === 0 || i === 3, (i) => (i === 2 ? 50 : 100))
    expect(fileDownloaded(l, 0, 400)).toBe(100 + 50 + 100)
    expect(fileDownloaded(l, 0, 100)).toBe(100)
    expect(fileDownloaded(l, 100, 100)).toBe(0)
  })

  it('liefert 0 bei leerer Datei', () => {
    expect(fileDownloaded(layout(100, 64, () => true), 50, 0)).toBe(0)
  })
})
