import type { LogInput } from '../log/LogBus'
import type { DiskContext } from './InstrumentedStore'

export interface WireLogFlags {
  wire: boolean
  blocks: boolean
}

/** Nachrichten, die pro Datenblock auftreten und deshalb sehr häufig sind */
const BLOCK_TYPES = new Set(['request', 'piece', 'cancel', 'have', 'reject', 'allowed-fast', 'suggest'])

export function peerLabel(wire: any): string {
  if (wire.type === 'webSeed') return wire.webPeerId ? `webseed:${wire.url ?? wire.webPeerId}` : 'webseed'
  const addr = String(wire.remoteAddress ?? '?').replace(/^::ffff:/, '')
  return addr.includes(':') ? `[${addr}]:${wire.remotePort}` : `${addr}:${wire.remotePort}`
}

/** Liest den Client-Namen aus der Peer-ID (Azureus- und Shadow-Stil). */
export function clientFromPeerId(peerId: string | undefined): string {
  if (!peerId) return 'unbekannt'
  let text: string
  try {
    text = Buffer.from(peerId, 'hex').toString('latin1')
  } catch {
    return 'unbekannt'
  }
  const az = /^-([A-Za-z~]{2})([0-9A-Za-z]{4})-/.exec(text)
  if (az) {
    const names: Record<string, string> = {
      qB: 'qBittorrent', UT: 'µTorrent', TR: 'Transmission', DE: 'Deluge', LT: 'libtorrent', lt: 'libTorrent (rakshasa)',
      WW: 'WebTorrent', AZ: 'Vuze', BT: 'BitTorrent', BC: 'BitComet', KT: 'KTorrent', TL: 'Tribler', FD: 'Free Download Manager',
      BI: 'BiglyBT', PI: 'PicoTorrent', XL: 'Xunlei', SD: 'Thunder', TIX: 'Tixati', AG: 'Ares', 'A~': 'Ares', FW: 'FrostWire'
    }
    const v = az[2]
    const ver = /^\d+$/.test(v) ? v.split('').join('.').replace(/(\.0)+$/, '') : v
    return `${names[az[1]] ?? az[1]} ${ver}`
  }
  if (/^M\d-\d+-\d+-/.test(text)) return `Mainline ${text.slice(1, text.indexOf('-', 3))}`
  if (text.startsWith('-')) return text.slice(1, 7)
  return /^[\x20-\x7e]{3,}/.test(text) ? text.slice(0, 8).replace(/[^\x20-\x7e]/g, '') : 'unbekannt'
}

/**
 * Hängt sich an eine Wire-Verbindung, protokolliert alle eingehenden
 * Nachrichten (Events) und alle ausgehenden (über umhüllte Methoden).
 */
export function tapWire(
  wire: any,
  ih: string,
  ctx: DiskContext,
  log: (e: LogInput) => void,
  flags: () => WireLogFlags
): void {
  const peer = () => peerLabel(wire)
  // Jeder Handler abgesichert: ein Fehler im Mitschnitt darf die Verbindung/App nie beenden
  const on = (ev: string, fn: (...a: any[]) => void) =>
    wire.on(ev, (...a: any[]) => {
      try {
        fn(...a)
      } catch {
        /* Logging-Fehler ignorieren */
      }
    })

  const emit = (dir: 'in' | 'out', type: string, msg: string, extra?: { piece?: number; offset?: number; length?: number }) => {
    const f = flags()
    if (!f.wire) return
    if (!f.blocks && BLOCK_TYPES.has(type)) return
    log({
      cat: 'wire',
      level: 'debug',
      ih,
      msg: `${dir === 'in' ? '←' : '→'} ${type} ${msg}`.trim(),
      wire: { peer: peer(), dir, type, ...extra }
    })
  }

  // Upload-Zuordnung: muss immer laufen, unabhängig vom Logging
  on('request', (index: number, offset: number, length: number) => {
    ctx.noteUploadRequest(index, offset, length, peer())
    emit('in', 'request', `#${index} +${offset} (${length} B)`, { piece: index, offset, length })
  })

  // ---------- Eingehend ----------
  on('handshake', (_infoHash: string, peerId: string, extensions: Record<string, boolean>) => {
    const ext = Object.entries(extensions ?? {})
      .filter(([, v]) => v)
      .map(([k]) => k)
      .join(', ')
    emit('in', 'handshake', `${clientFromPeerId(peerId)}${ext ? ` [${ext}]` : ''}`)
  })
  on('bitfield', (bf: { buffer: Uint8Array }) => {
    let count = 0
    for (const byte of bf.buffer ?? []) for (let b = byte; b; b &= b - 1) count++
    emit('in', 'bitfield', `${count} Pieces`)
  })
  on('have', (i: number) => emit('in', 'have', `#${i}`, { piece: i }))
  on('have-all', () => emit('in', 'have-all', '(Seeder)'))
  on('have-none', () => emit('in', 'have-none', ''))
  on('choke', () => emit('in', 'choke', ''))
  on('unchoke', () => emit('in', 'unchoke', ''))
  on('interested', () => emit('in', 'interested', ''))
  on('uninterested', () => emit('in', 'uninterested', ''))
  on('piece', (i: number, off: number, buf: Uint8Array) =>
    emit('in', 'piece', `#${i} +${off} (${buf.length} B)`, { piece: i, offset: off, length: buf.length })
  )
  on('cancel', (i: number, off: number, len: number) => emit('in', 'cancel', `#${i} +${off}`, { piece: i, offset: off, length: len }))
  on('reject', (i: number, off: number, len: number) => emit('in', 'reject', `#${i} +${off}`, { piece: i, offset: off, length: len }))
  on('suggest', (i: number) => emit('in', 'suggest', `#${i}`, { piece: i }))
  on('allowed-fast', (i: number) => emit('in', 'allowed-fast', `#${i}`, { piece: i }))
  on('port', (port: number) => emit('in', 'port', `DHT-Port ${port}`))
  on('extended', (ext: string | number, buf: Uint8Array) => emit('in', 'extended', `${ext} (${buf?.length ?? 0} B)`))
  on('keep-alive', () => emit('in', 'keep-alive', ''))
  on('timeout', () => emit('in', 'timeout', 'Zeitüberschreitung'))
  on('unknownmessage', () => emit('in', 'unknown', 'unbekannte Nachricht'))

  // ---------- Ausgehend ----------
  const wrap = (name: string, fmt: (...a: any[]) => [string, { piece?: number; offset?: number; length?: number }?]) => {
    const orig = wire[name]
    if (typeof orig !== 'function') return
    wire[name] = function (this: unknown, ...args: any[]) {
      try {
        const [msg, extra] = fmt(...args)
        emit('out', name === 'haveAll' ? 'have-all' : name === 'haveNone' ? 'have-none' : name, msg, extra)
      } catch {
        /* Logging darf das Protokoll nie stören */
      }
      return orig.apply(this, args)
    }
  }
  wrap('handshake', () => [''])
  wrap('choke', () => [''])
  wrap('unchoke', () => [''])
  wrap('interested', () => [''])
  wrap('uninterested', () => [''])
  wrap('have', (i: number) => [`#${i}`, { piece: i }])
  wrap('haveAll', () => [''])
  wrap('haveNone', () => [''])
  wrap('bitfield', () => [''])
  wrap('request', (i: number, off: number, len: number) => [`#${i} +${off} (${len} B)`, { piece: i, offset: off, length: len }])
  wrap('piece', (i: number, off: number, buf: Uint8Array) => [`#${i} +${off} (${buf?.length ?? 0} B)`, { piece: i, offset: off, length: buf?.length }])
  wrap('cancel', (i: number, off: number, len: number) => [`#${i} +${off}`, { piece: i, offset: off, length: len }])
  wrap('reject', (i: number, off: number, len: number) => [`#${i} +${off}`, { piece: i, offset: off, length: len }])
  wrap('port', (p: number) => [`DHT-Port ${p}`])
  wrap('extended', (ext: string | number) => [`${ext}`])
}
