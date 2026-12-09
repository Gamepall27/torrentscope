import { describe, expect, it } from 'vitest'
import { blockUpload, enforce } from '../src/main/engine/noUpload'

function fakeWire(hasFast = true) {
  const sent: string[] = []
  const w = {
    amChoking: true,
    hasFast,
    allowedFastSet: [] as number[],
    choke() {
      this.amChoking = true
      sent.push('choke')
    },
    unchoke() {
      this.amChoking = false
      sent.push('unchoke')
    },
    piece(i: number, _o?: number, _b?: Uint8Array) {
      sent.push(`piece ${i}`)
    },
    reject(i: number) {
      sent.push(`reject ${i}`)
    },
    allowedFast(i: number) {
      this.allowedFastSet.push(i)
      sent.push(`allowed-fast ${i}`)
    }
  }
  return { w, sent }
}

describe('Upload-Sperre (Nur herunterladen)', () => {
  it('lässt bei aktivem Modus weder Unchoke noch Pieces durch', () => {
    const { w, sent } = fakeWire()
    blockUpload(w, () => true)
    w.unchoke()
    w.allowedFast(3)
    w.piece(1, 0, new Uint8Array(16384))
    expect(w.amChoking).toBe(true)
    expect(sent).toEqual(['reject 1'])
  })

  it('ohne Fast-Extension wird der Block still verworfen', () => {
    const { w, sent } = fakeWire(false)
    blockUpload(w, () => true)
    w.piece(1, 0, new Uint8Array(4))
    expect(sent).toEqual([])
  })

  it('verhält sich bei ausgeschaltetem Modus wie vorher', () => {
    const { w, sent } = fakeWire()
    blockUpload(w, () => false)
    w.unchoke()
    w.piece(2, 0, new Uint8Array(4))
    expect(sent).toEqual(['unchoke', 'piece 2'])
  })

  it('reagiert sofort auf Umschalten', () => {
    let on = false
    const { w, sent } = fakeWire()
    blockUpload(w, () => on)
    w.unchoke()
    on = true
    enforce(w)
    w.unchoke()
    w.piece(0, 0, new Uint8Array(4))
    expect(w.amChoking).toBe(true)
    expect(sent).toEqual(['unchoke', 'choke', 'reject 0'])
  })

  it('chokt einen bereits entchokten Peer beim Patchen und leert das Allowed-Fast-Set', () => {
    const { w, sent } = fakeWire()
    w.amChoking = false
    w.allowedFastSet.push(5)
    blockUpload(w, () => true)
    expect(w.amChoking).toBe(true)
    expect(w.allowedFastSet).toEqual([])
    expect(sent).toEqual(['choke'])
  })

  it('patcht dieselbe Verbindung nur einmal', () => {
    const { w } = fakeWire()
    blockUpload(w, () => true)
    const first = w.unchoke
    blockUpload(w, () => false)
    expect(w.unchoke).toBe(first)
  })
})
