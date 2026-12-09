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
