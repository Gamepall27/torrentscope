import { describe, expect, it } from 'vitest'
import { BLOCK_LENGTH, fileDownloaded, receivedInRange, type PieceLayout } from '../src/main/engine/bits'

/** Layout mit blockgenauem Empfang: `blocks(i)` liefert die empfangenen Blöcke des Pieces i */
function layout(total: number, pieceLength: number, have: (i: number) => boolean, blocks: (i: number) => number[] = () => []): PieceLayout {
  const numPieces = Math.ceil(total / pieceLength)
  const lastPieceLength = total - (numPieces - 1) * pieceLength
  return {
    pieceLength,
    lastPieceLength,
    numPieces,
    has: have,
    received: (i, from, to) => {
      const len = i === numPieces - 1 ? lastPieceLength : pieceLength
      const got = new Set(blocks(i))
      return receivedInRange(len, (b) => got.has(b), from, to)
    }
  }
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

  it('zählt nur vorhandene Pieces und empfangene Blöcke', () => {
    // 4 Pieces à 4 Blöcken; Piece 0 und 3 fertig, Piece 1 leer, Piece 2 mit Blöcken 0 und 1
    const P = 4 * BLOCK_LENGTH
    const l = layout(4 * P, P, (i) => i === 0 || i === 3, (i) => (i === 2 ? [0, 1] : []))
    expect(fileDownloaded(l, 0, 4 * P)).toBe(P + 2 * BLOCK_LENGTH + P)
    expect(fileDownloaded(l, P, P)).toBe(0)
  })

  it('schreibt Bytes eines geteilten, unfertigen Pieces nicht mehreren Dateien gut', () => {
    // Ein 64-KiB-Piece mit vier 16-KiB-Dateien, nur die ersten 32 KiB sind da
    const P = 4 * BLOCK_LENGTH
    const l = layout(P, P, () => false, () => [0, 1])
    const files = [0, 1, 2, 3].map((k) => fileDownloaded(l, k * BLOCK_LENGTH, BLOCK_LENGTH))
    expect(files).toEqual([BLOCK_LENGTH, BLOCK_LENGTH, 0, 0])
    expect(files.reduce((a, b) => a + b, 0)).toBe(2 * BLOCK_LENGTH)
  })

  it('liefert 0 bei leerer Datei', () => {
    expect(fileDownloaded(layout(100, 64, () => true), 50, 0)).toBe(0)
  })
})

describe('receivedInRange', () => {
  it('zählt Teilüberlappungen und einen kürzeren letzten Block', () => {
    const len = 2 * BLOCK_LENGTH + 100
    const all = () => true
    expect(receivedInRange(len, all, 0, len)).toBe(len)
    expect(receivedInRange(len, (b) => b === 1, 100, BLOCK_LENGTH + 50)).toBe(50)
    expect(receivedInRange(len, (b) => b === 2, 0, len)).toBe(100)
  })
})
