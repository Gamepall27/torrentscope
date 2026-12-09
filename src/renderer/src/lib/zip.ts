export interface ZipEntry {
  name: string
  size: number
  compressed: number
  method: number
}

async function range(url: string, start: number, end: number): Promise<DataView> {
  const res = await fetch(url, { headers: { Range: `bytes=${start}-${end}` } })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return new DataView(await res.arrayBuffer())
}

/**
 * Liest nur das Inhaltsverzeichnis eines ZIP-Archivs (Ende der Datei) per Range-Request.
 * Während des Downloads werden dafür gezielt die letzten Pieces geladen.
 */
export async function listZip(url: string, size: number): Promise<ZipEntry[]> {
  const tail = Math.min(size, 65_557 + 22)
  const end = await range(url, size - tail, size - 1)
  let eocd = -1
  for (let i = end.byteLength - 22; i >= 0; i--) {
    if (end.getUint32(i, true) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error('Kein ZIP-Inhaltsverzeichnis gefunden')
  const count = end.getUint16(eocd + 10, true)
  const cdSize = end.getUint32(eocd + 12, true)
  const cdOffset = end.getUint32(eocd + 16, true)
  if (cdOffset === 0xffffffff || count === 0xffff) throw new Error('ZIP64-Archive werden in der Vorschau nicht unterstützt')
  const cd = await range(url, cdOffset, cdOffset + cdSize - 1)
  const dec = new TextDecoder()
  const out: ZipEntry[] = []
  let p = 0
  for (let i = 0; i < count && p + 46 <= cd.byteLength; i++) {
    if (cd.getUint32(p, true) !== 0x02014b50) break
    const method = cd.getUint16(p + 10, true)
    const compressed = cd.getUint32(p + 20, true)
    const sizeU = cd.getUint32(p + 24, true)
    const nameLen = cd.getUint16(p + 28, true)
    const extraLen = cd.getUint16(p + 30, true)
    const commentLen = cd.getUint16(p + 32, true)
    const name = dec.decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nameLen))
    out.push({ name, size: sizeU, compressed, method })
    p += 46 + nameLen + extraLen + commentLen
  }
  return out
}
