// Erzeugt build/icon.ico (mehrere Größen als eingebettete PNGs) und build/icon.png
// aus demselben Code, mit dem die App ihr Tray-Icon zeichnet.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeIconPng } from '../src/main/icon.ts'

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'build')
mkdirSync(out, { recursive: true })

const sizes = [16, 24, 32, 48, 64, 128, 256]
const images = sizes.map((s) => makeIconPng(s))
const header = Buffer.alloc(6)
header.writeUInt16LE(0, 0)
header.writeUInt16LE(1, 2)
header.writeUInt16LE(sizes.length, 4)
let offset = 6 + 16 * sizes.length
const dir = sizes.map((s, i) => {
  const e = Buffer.alloc(16)
  e.writeUInt8(s >= 256 ? 0 : s, 0)
  e.writeUInt8(s >= 256 ? 0 : s, 1)
  e.writeUInt16LE(1, 4)
  e.writeUInt16LE(32, 6)
  e.writeUInt32LE(images[i].length, 8)
  e.writeUInt32LE(offset, 12)
  offset += images[i].length
  return e
})
writeFileSync(join(out, 'icon.ico'), Buffer.concat([header, ...dir, ...images]))
writeFileSync(join(out, 'icon.png'), makeIconPng(512))
console.log('build/icon.ico + build/icon.png geschrieben')
