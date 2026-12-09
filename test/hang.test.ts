import { createDiffieHellman } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, connect, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Wire from 'bittorrent-protocol'
import { afterAll, describe, expect, it } from 'vitest'
import { coalesceWrites } from '../src/main/engine/coalesceWrites'
import { FastMseDh, MSE_PRIME_HEX, installFastMse } from '../src/main/engine/fastMse'
import { createRarestPicker } from '../src/main/engine/pieceSelect'
import { LogBus } from '../src/main/log/LogBus'
import { Persistence, defaultSettings } from '../src/main/persistence'
import { LOG_BUFFER_MAX, clampLogBuffer } from '../src/shared/types'

const root = mkdtempSync(join(tmpdir(), 'tscope-hang-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

// ---------------------------------------------------------------------------
// Piece-Auswahl
// ---------------------------------------------------------------------------

/** Nachbau der Schleife aus WebTorrents trySelectWire: abgelehnte Pieces landen in `tried` */
function selectLoop(pick: (f: (i: number) => boolean) => number, len: number, accept: (i: number) => boolean, base: (i: number) => boolean): number[] {
  const tried: Record<number, true> = {}
  const filter = (i: number) => base(i) && !(i in tried)
  const order: number[] = []
  let tries = 0
  while (tries < len) {
    const piece = pick(filter)
    if (piece < 0) break
    order.push(piece)
    if (accept(piece)) return order
    tried[piece] = true
    tries++
  }
  return order
}

describe('Piece-Auswahl (createRarestPicker)', () => {
  const n = 2000
  const have = new Set([3, 4, 5, 100, 1999])
  const bitfield = { get: (i: number) => have.has(i) }
  const avail = Array.from({ length: n }, (_, i) => 1 + (i % 7))

  it('liefert in einer Schleife jedes Piece höchstens einmal, nach Verfügbarkeit aufsteigend', () => {
    const picker = createRarestPicker({ bitfield: () => bitfield, availability: () => avail })
    const peerHas = (i: number) => i % 3 !== 0
    const order = selectLoop((f) => picker.pick(f), n, () => false, peerHas)
    const expected = avail.map((_, i) => i).filter((i) => !have.has(i) && peerHas(i))
    expect(new Set(order).size).toBe(order.length)
    expect([...order].sort((a, b) => a - b)).toEqual(expected)
    for (let k = 1; k < order.length; k++) expect(avail[order[k]]).toBeGreaterThanOrEqual(avail[order[k - 1]])
    // nur ein Durchlauf über die fehlenden Pieces statt einer pro abgelehntem Piece
    expect(picker.scans).toBe(1)
  })

  it('wählt beim ersten Aufruf zufällig unter den seltensten Pieces', () => {
    const picker = createRarestPicker({ bitfield: () => bitfield, availability: () => avail })
    const seen = new Set<number>()
    for (let k = 0; k < 200; k++) {
      const p = picker.pick((i) => i < 50)
      expect(avail[p]).toBe(1)
      seen.add(p)
    }
    expect(seen.size).toBeGreaterThan(1)
  })

  it('beginnt bei einer neuen Filterfunktion neu und berücksichtigt neu vorhandene Pieces', () => {
    const local = new Set<number>()
    const picker = createRarestPicker({ bitfield: () => ({ get: (i) => local.has(i) }), availability: () => [5, 1, 3] })
    expect(picker.pick(() => true)).toBe(1)
    local.add(1)
    picker.invalidate()
    expect(picker.pick(() => true)).toBe(2)
    expect(picker.pick(() => true)).toBe(2) // neue Funktion → neue Schleife
  })

  it('ist bei vielen abgelehnten Pieces schnell (früher O(n²))', () => {
    const big = 20_000
    const a = Array.from({ length: big }, (_, i) => i % 13)
    const picker = createRarestPicker({ bitfield: () => ({ get: () => false }), availability: () => a })
    const t = performance.now()
    const order = selectLoop((f) => picker.pick(f), big, () => false, () => true)
    expect(order.length).toBe(big)
    expect(performance.now() - t).toBeLessThan(500)
  })
})

// ---------------------------------------------------------------------------
// MSE-Schlüsseltausch
// ---------------------------------------------------------------------------

describe('FastMseDh', () => {
  it('nutzt dieselbe Primzahl wie bittorrent-protocol', () => {
    const probe: any = new (Wire as any)('tcpOutgoing', 1)
    const prime = probe._encryptor.dh.getPrime('hex')
    probe.destroy()
    expect(prime).toBe(MSE_PRIME_HEX)
  })

  it('kommt mit Nodes DiffieHellman auf dasselbe Geheimnis (beide Richtungen)', () => {
    for (let k = 0; k < 5; k++) {
      const node = createDiffieHellman(MSE_PRIME_HEX, 'hex', 2)
      const fast = new FastMseDh()
      const pubNode = node.generateKeys()
      const pubFast = fast.generateKeys()
      expect(pubFast.length).toBe(96)
      const s1 = fast.computeSecret(pubNode)
      const s2 = node.computeSecret(pubFast)
      expect(s1.length).toBe(96)
      expect(Buffer.compare(s1, Buffer.concat([Buffer.alloc(96 - s2.length), s2]))).toBe(0)
    }
  })

  it('lehnt ungültige öffentliche Schlüssel ab und ist schnell', () => {
    const dh = new FastMseDh()
    dh.generateKeys()
    expect(() => dh.computeSecret(new Uint8Array(96))).toThrow()
    const t = performance.now()
    for (let k = 0; k < 50; k++) new FastMseDh().computeSecret(dh.generateKeys())
    expect((performance.now() - t) / 50).toBeLessThan(10)
  })

  it('ersetzt den Schlüsseltausch in bittorrent-protocol', () => {
    expect(installFastMse()).toBe(true)
    const probe: any = new (Wire as any)('tcpOutgoing', 1)
    expect(probe._encryptor.dh).toBeInstanceOf(FastMseDh)
    probe.destroy()
  })
})

// ---------------------------------------------------------------------------
// Gebündeltes Schreiben auf Peer-Sockets
// ---------------------------------------------------------------------------

describe('coalesceWrites', () => {
  it('schreibt viele kleine Nachrichten gebündelt und vollständig', async () => {
    let received = Buffer.alloc(0)
    const server = createServer((s) => s.on('data', (d) => (received = Buffer.concat([received, d]))))
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const port = (server.address() as { port: number }).port
    const sock: Socket = connect(port, '127.0.0.1')
    await new Promise((r) => sock.once('connect', r))
    expect(coalesceWrites(sock)).toBe(true)
    expect(coalesceWrites(sock)).toBe(false)
    let writev = 0
    const orig = (sock as any)._writev.bind(sock)
    ;(sock as any)._writev = (chunks: unknown[], cb: () => void) => {
      writev++
      return orig(chunks, cb)
    }
    const msgs: Buffer[] = []
    for (let i = 0; i < 1000; i++) msgs.push(Buffer.from([0, 0, 0, 13, 6, i >> 8, i & 255, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]))
    for (const m of msgs) sock.write(m)
    await new Promise((r) => setTimeout(r, 200))
    expect(writev).toBeGreaterThanOrEqual(1)
    expect(writev).toBeLessThan(5)
    expect(Buffer.compare(received, Buffer.concat(msgs))).toBe(0)
    sock.destroy()
    await new Promise((r) => server.close(r))
  })
})

// ---------------------------------------------------------------------------
// Log-Puffer höchstens 5.000 Einträge
// ---------------------------------------------------------------------------

describe('Log-Puffer begrenzt', () => {
  it('LogBus hält höchstens LOG_BUFFER_MAX Einträge', () => {
    const bus = new LogBus({ capacity: 200_000 })
    expect(bus.capacity).toBe(LOG_BUFFER_MAX)
    bus.setCapacity(5_000_000)
    expect(bus.capacity).toBe(LOG_BUFFER_MAX)
    for (let i = 0; i < 12_000; i++) bus.push({ cat: 'wire', level: 'debug', msg: `m${i}` })
    expect(bus.size).toBe(LOG_BUFFER_MAX)
    expect(bus.toArray().at(-1)!.msg).toBe('m11999')
  })

  it('alte Einstellungen mit 200.000 Einträgen werden beim Laden begrenzt', () => {
    const dir = join(root, 'settings')
    const p = new Persistence(dir)
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ log: { bufferSize: 200_000 } }))
    expect(p.loadSettings(defaultSettings('C:\\dl')).log.bufferSize).toBe(LOG_BUFFER_MAX)
    expect(defaultSettings('C:\\dl').log.bufferSize).toBe(LOG_BUFFER_MAX)
  })

  it('clampLogBuffer', () => {
    expect(clampLogBuffer(10)).toBe(500)
    expect(clampLogBuffer(2500.7)).toBe(2500)
    expect(clampLogBuffer(NaN)).toBe(LOG_BUFFER_MAX)
    expect(clampLogBuffer('x')).toBe(LOG_BUFFER_MAX)
  })
})

// ---------------------------------------------------------------------------
// Portwahl (TCP + UDP)
// ---------------------------------------------------------------------------

describe('Portwahl', () => {
  it('findet einen Port, der für TCP und UDP frei ist', async () => {
    const { pickPort, canBindBoth } = await import('../src/main/engine/portPicker')
    const port = await pickPort()
    expect(port).toBeGreaterThanOrEqual(49152)
    expect(await canBindBoth(port)).toBe(true)
  })

  it('erkennt einen per UDP belegten Port als unbrauchbar', async () => {
    const { canBindBoth } = await import('../src/main/engine/portPicker')
    const { createSocket } = await import('node:dgram')
    const sock = createSocket('udp4')
    await new Promise<void>((r) => sock.bind(0, () => r()))
    const port = sock.address().port
    expect(await canBindBoth(port)).toBe(false)
    await new Promise<void>((r) => sock.close(() => r()))
  })

  it('erkennt Portfehler auch ohne Fehlercode (uTP meldet nur „permission denied“)', async () => {
    const { isPortError } = await import('../src/main/engine/portPicker')
    expect(isPortError(new Error('permission denied'))).toBe(true)
    expect(isPortError(Object.assign(new Error('x'), { code: 'EADDRINUSE' }))).toBe(true)
    expect(isPortError(new Error('Tracker antwortet nicht'))).toBe(false)
  })
})
