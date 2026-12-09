import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { randomBytes } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import type { TorrentEngine } from './TorrentEngine'

/**
 * Lokaler HTTP-Server (nur 127.0.0.1) für die Vorschau. Unterstützt Range-Requests,
 * damit Video/Audio schon während des Downloads gestreamt und gespult werden kann.
 * Ein zufälliges Token im Pfad verhindert, dass andere lokale Seiten darauf zugreifen.
 */
export class PreviewServer {
  private server: Server
  readonly token = randomBytes(16).toString('hex')
  port = 0

  constructor(private engine: TorrentEngine) {
    this.server = createServer((req, res) => {
      try {
        this.handle(req, res)
      } catch (err) {
        // z. B. Torrent wurde während der Anfrage gestoppt
        this.onError?.(`Vorschau-Anfrage fehlgeschlagen: ${(err as Error).message}`)
        try {
          if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end('Vorschau vorübergehend nicht verfügbar')
        } catch {
          res.destroy()
        }
      }
    })
    this.server.on('error', (err) => this.onError?.(`Vorschau-Server: ${err.message}`))
    this.server.on('clientError', (_err, socket) => {
      try {
        socket.destroy()
      } catch {
        /* ignorieren */
      }
    })
  }

  /** Meldet Fehler an den Log (wird von der App gesetzt) */
  onError?: (msg: string) => void

  private handle(req: IncomingMessage, res: ServerResponse): void {
    const engine = this.engine
    {
      const m = /^\/([0-9a-f]{32})\/([0-9a-f]{40})\/(\d+)(?:\/[^?]*)?(?:\?.*)?$/.exec(req.url ?? '')
      if (!m || m[1] !== this.token) {
        res.writeHead(404).end()
        return
      }
      const src = engine.previewSource(m[2], Number(m[3]))
      if (!src) {
        res.writeHead(409, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Datei nicht verfügbar (Torrent angehalten und Datei unvollständig)')
        return
      }
      const total = src.length
      const headers: Record<string, string | number> = {
        'Content-Type': src.mime,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Expose-Headers': 'Content-Range, Content-Length'
      }
      if (req.method === 'OPTIONS') {
        res.writeHead(204, { ...headers, 'Access-Control-Allow-Headers': 'Range' }).end()
        return
      }
      let start = 0
      let end = total - 1
      let status = 200
      const range = req.headers.range ? /bytes=(\d*)-(\d*)/.exec(req.headers.range) : null
      if (range) {
        if (range[1] === '' && range[2] !== '') {
          start = Math.max(0, total - Number(range[2]))
        } else {
          start = Number(range[1] || 0)
          if (range[2] !== '') end = Math.min(total - 1, Number(range[2]))
        }
        if (start > end || start >= total) {
          res.writeHead(416, { 'Content-Range': `bytes */${total}` }).end()
          return
        }
        status = 206
        headers['Content-Range'] = `bytes ${start}-${end}/${total}`
      }
      headers['Content-Length'] = total === 0 ? 0 : end - start + 1
      res.writeHead(status, headers)
      if (req.method === 'HEAD' || total === 0) {
        res.end()
        return
      }
      const stream = src.open(start, end)
      stream.on('error', (err) => {
        this.onError?.(`Vorschau-Stream abgebrochen: ${err.message}`)
        res.destroy()
      })
      res.on('close', () => {
        try {
          stream.destroy()
        } catch {
          /* ignorieren */
        }
      })
      stream.pipe(res)
    }
  }

  listen(): Promise<void> {
    return new Promise((res, rej) => {
      this.server.once('error', rej)
      this.server.listen(0, '127.0.0.1', () => {
        this.server.off('error', rej)
        this.port = (this.server.address() as AddressInfo).port
        res()
      })
    })
  }

  get base(): string {
    return `http://127.0.0.1:${this.port}/${this.token}`
  }

  url(ih: string, index: number, name = ''): string {
    return `${this.base}/${ih}/${index}/${encodeURIComponent(name)}`
  }

  close(): void {
    try {
      this.server.close()
    } catch {
      /* schon geschlossen */
    }
  }
}
