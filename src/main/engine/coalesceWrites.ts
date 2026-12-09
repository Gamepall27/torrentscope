/**
 * Bündelt die Schreibvorgänge einer Peer-Verbindung.
 *
 * WebTorrent schreibt jede Protokollnachricht einzeln in den Socket – bei einem schnellen
 * Download zehntausende 17-Byte-`request`s pro Sekunde, jede ein eigener Systemaufruf
 * (unter Windows gemessen ~35 µs). Das blockierte den Main-Prozess in Schüben von
 * 150–350 ms. Hier wird der Socket beim ersten Schreiben eines Durchlaufs „gekorkt“ und
 * per setImmediate wieder geöffnet: Node schickt dann alles mit einem writev().
 */
export interface CorkableSocket {
  write: (...args: any[]) => boolean
  cork(): void
  uncork(): void
  destroyed?: boolean
  __coalesced?: boolean
}

export function coalesceWrites(conn: unknown): boolean {
  const s = conn as CorkableSocket | null
  if (!s || s.__coalesced || typeof s.write !== 'function' || typeof s.cork !== 'function' || typeof s.uncork !== 'function') return false
  const write = s.write
  let corked = false
  s.write = function (this: CorkableSocket, ...args: any[]) {
    if (!corked && !this.destroyed) {
      corked = true
      this.cork()
      setImmediate(() => {
        corked = false
        if (!this.destroyed) this.uncork()
      })
    }
    return write.apply(this, args)
  }
  s.__coalesced = true
  return true
}
