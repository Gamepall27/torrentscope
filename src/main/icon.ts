import { deflateSync } from 'node:zlib'

// Erzeugt das App-/Tray-Icon zur Laufzeit als PNG (blauer Kreis mit Download-Pfeil),
// damit keine Binärdateien im Repository nötig sind.

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(td))
  return Buffer.concat([len, td, crc])
}

export function makeIconPng(size: number, active = false): Buffer {
  const raw = Buffer.alloc((size * 4 + 1) * size)
  const c = size / 2
  const r = size / 2 - 0.5
  const [br, bg, bb] = active ? [0x0a, 0xac, 0x23] : [0x33, 0x8c, 0xed]
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0
    for (let x = 0; x < size; x++) {
      const px = x + 0.5
      const py = y + 0.5
      const d = Math.hypot(px - c, py - c)
      const circleA = Math.max(0, Math.min(1, r - d + 0.5))
      // Pfeil: Schaft + Spitze + Ablage
      const nx = px / size
      const ny = py / size
      const shaft = Math.abs(nx - 0.5) < 0.075 && ny > 0.2 && ny < 0.58
      const head = ny >= 0.45 && ny < 0.72 && Math.abs(nx - 0.5) < (0.72 - ny) * 0.95
      const tray = ny > 0.76 && ny < 0.84 && nx > 0.26 && nx < 0.74
      const white = shaft || head || tray
      const o = y * (size * 4 + 1) + 1 + x * 4
      if (white && circleA > 0) {
        raw[o] = 255
        raw[o + 1] = 255
        raw[o + 2] = 255
      } else {
        raw[o] = br
        raw[o + 1] = bg
        raw[o + 2] = bb
      }
      raw[o + 3] = Math.round(circleA * 255)
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8 // Bittiefe
  ihdr[9] = 6 // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ])
}
