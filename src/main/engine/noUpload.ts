/**
 * „Nur herunterladen“: verhindert, dass über eine Peer-Verbindung Nutzdaten (Pieces) hochgeladen werden.
 *
 * WebTorrent entchokt Peers an mehreren Stellen (sofort bei „interested“, im Rechoke-Takt alle 10 s,
 * optimistisches Unchoke). Statt jede Stelle einzeln abzufangen, wird die Verbindung selbst gesperrt:
 *
 * 1. `unchoke()` wird zum No-op, solange der Modus aktiv ist. Der Peer bleibt gechokt, und
 *    bittorrent-protocol beantwortet Anfragen gechokter Peers nicht (bzw. mit „reject“ bei BEP 6).
 * 2. Zur Sicherheit wird auch `piece()` gesperrt, die einzige Stelle, an der Nutzdaten das Programm
 *    verlassen. Selbst wenn ein Peer doch entchokt wäre, geht kein einziger Block raus.
 * 3. Allowed-Fast (BEP 6) wird nicht angeboten.
 *
 * Die Prüfung erfolgt bei jedem Aufruf über `isActive()`, damit der Schalter sofort wirkt, auch für
 * bestehende Verbindungen. Beim Abschalten entchokt WebTorrents eigener Rechoke-Takt die Peers wieder.
 * Protokollnachrichten (Handshake, have/bitfield, Metadaten-Austausch, PEX) laufen weiter.
 */
export interface BlockableWire {
  amChoking: boolean
  hasFast?: boolean
  allowedFastSet?: number[]
  choke(): void
  unchoke(): void
  piece(index: number, offset: number, buffer: Uint8Array): void
  reject?(index: number, offset: number, length: number): void
  allowedFast?(index: number): void
  /** Bereits gepatcht? */
  __noUpload?: true
}

export function blockUpload(wire: BlockableWire, isActive: () => boolean): void {
  if (wire.__noUpload) return
  wire.__noUpload = true

  const unchoke = wire.unchoke.bind(wire)
  wire.unchoke = () => {
    if (isActive()) return
    unchoke()
  }

  const piece = wire.piece.bind(wire)
  wire.piece = (index, offset, buffer) => {
    if (isActive()) {
      if (wire.hasFast && wire.reject) wire.reject(index, offset, buffer.length)
      return
    }
    piece(index, offset, buffer)
  }

  if (wire.allowedFast) {
    const allowedFast = wire.allowedFast.bind(wire)
    wire.allowedFast = (index) => {
      if (isActive()) return
      allowedFast(index)
    }
  }

  if (isActive()) enforce(wire)
}

/** Sperre sofort durchsetzen (z. B. wenn der Schalter bei laufenden Verbindungen eingeschaltet wird) */
export function enforce(wire: BlockableWire): void {
  if (wire.allowedFastSet?.length) wire.allowedFastSet.length = 0
  if (!wire.amChoking) wire.choke()
}
