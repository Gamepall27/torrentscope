import { createSocket } from 'node:dgram'
import { createServer } from 'node:net'

/**
 * Sucht einen Port, der für TCP *und* UDP frei ist.
 *
 * Mit Port 0 lässt WebTorrent das Betriebssystem einen TCP-Port wählen und bindet uTP (UDP)
 * anschließend auf denselben Port. Unter Windows sind aber oft ganze UDP-Portbereiche
 * reserviert (Hyper-V/WSL/Docker, `netsh int ipv4 show excludedportrange protocol=udp`).
 * Dann schlägt der UDP-Bind mit „permission denied“ fehl, der Client wird neu gestartet, das
 * Betriebssystem vergibt den nächsten TCP-Port aus demselben gesperrten Block – und die
 * Downloads stehen bei jedem Neustart minutenlang still. Deshalb wird vorab geprüft.
 */

const DYNAMIC_MIN = 49152
const DYNAMIC_MAX = 65535

function tryTcp(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = createServer()
    srv.once('error', () => resolve(false))
    srv.listen(port, () => srv.close(() => resolve(true)))
  })
}

function tryUdp(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = createSocket('udp4')
    sock.once('error', () => {
      try {
        sock.close()
      } catch {
        /* schon zu */
      }
      resolve(false)
    })
    sock.bind(port, () => sock.close(() => resolve(true)))
  })
}

/** Lässt sich der Port gleichzeitig für TCP und UDP öffnen? */
export async function canBindBoth(port: number): Promise<boolean> {
  return (await tryTcp(port)) && (await tryUdp(port))
}

/** Zufälliger Port aus dem dynamischen Bereich, der für TCP und UDP frei ist; 0, wenn keiner gefunden wird */
export async function pickPort(attempts = 30, random: () => number = Math.random): Promise<number> {
  for (let i = 0; i < attempts; i++) {
    const port = DYNAMIC_MIN + Math.floor(random() * (DYNAMIC_MAX - DYNAMIC_MIN + 1))
    if (await canBindBoth(port)) return port
  }
  return 0
}

/** Erkennt Fehler, bei denen ein anderer Port hilft (belegt oder vom System gesperrt) */
export function isPortError(err: unknown): boolean {
  const e = err as { code?: unknown; message?: unknown } | null
  const code = typeof e?.code === 'string' ? e.code : ''
  if (code === 'EADDRINUSE' || code === 'EACCES' || code === 'EADDRNOTAVAIL') return true
  const msg = typeof e?.message === 'string' ? e.message : String(err ?? '')
  return /permission denied|address already in use|EACCES|EADDRINUSE/i.test(msg)
}
