import { randomBytes } from 'node:crypto'
import Wire from 'bittorrent-protocol'

/**
 * Schnellerer Diffie-Hellman-Schlüsseltausch für die Protokollverschlüsselung (MSE/PE).
 *
 * bittorrent-protocol erzeugt für jede verschlüsselte Verbindung ein neues
 * `crypto.createDiffieHellman(prime)`. Der Konstruktor prüft dabei jedes Mal die Primzahl,
 * und das kostet in Electron (BoringSSL) gemessen ~45 ms – synchron im Main-Prozess.
 * Bei vielen Verbindungsversuchen pro Sekunde blockiert das den Main-Prozess dauerhaft.
 *
 * Die Primzahl ist fest (BEP 8/MSE), eine Prüfung ist überflüssig. Hier wird dieselbe
 * Rechnung (g^x mod p, 160-Bit-Geheimnis wie in der MSE-Spezifikation) mit BigInt
 * ausgeführt: < 1 ms pro Verbindung, gleiches Ergebnis wie Node.
 */

/** MSE-Primzahl (768 Bit) aus der Spezifikation, identisch mit bittorrent-protocol */
export const MSE_PRIME_HEX =
  'ffffffffffffffffc90fdaa22168c234c4c6628b80dc1cd129024e088a67cc74020bbea63b139b22514a08798e3404ddef9519b3cd3a431b302b0a6df25f14374fe1356d6d51c245e485b576625e7ec6f44c42e9a63a36210000000000090563'
const P = BigInt('0x' + MSE_PRIME_HEX)
const G = 2n
const KEY_BYTES = 96

function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  let result = 1n
  base %= mod
  while (exp > 0n) {
    if (exp & 1n) result = (result * base) % mod
    exp >>= 1n
    base = (base * base) % mod
  }
  return result
}

const toBig = (bytes: Uint8Array): bigint => BigInt('0x' + (Buffer.from(bytes).toString('hex') || '0'))
const toBytes = (n: bigint): Buffer => Buffer.from(n.toString(16).padStart(KEY_BYTES * 2, '0'), 'hex')

/** Teilmenge der Node-DiffieHellman-API, die bittorrent-protocol verwendet */
export class FastMseDh {
  private x: bigint | null = null
  private pub: Buffer | null = null

  generateKeys(): Buffer {
    if (!this.pub) {
      let x = 0n
      while (x === 0n) x = toBig(randomBytes(20))
      this.x = x
      this.pub = toBytes(modPow(G, x, P))
    }
    return this.pub
  }

  getPublicKey(): Buffer {
    return this.generateKeys()
  }

  computeSecret(otherPublicKey: Uint8Array): Buffer {
    if (this.x === null) this.generateKeys()
    const y = toBig(otherPublicKey)
    // wie Node: ungültige öffentliche Schlüssel ablehnen
    if (y <= 1n || y >= P - 1n) throw new Error('Supplied key is too small or too large')
    return toBytes(modPow(y, this.x!, P))
  }
}

let installed = false

/** Ersetzt den `dh`-Getter von bittorrent-protocols MessageStreamEncryptor. Gibt zurück, ob es geklappt hat. */
export function installFastMse(): boolean {
  if (installed) return true
  try {
    const probe: any = new (Wire as any)('tcpOutgoing', 1)
    const proto = probe._encryptor ? Object.getPrototypeOf(probe._encryptor) : null
    probe.destroy?.()
    const desc = proto && Object.getOwnPropertyDescriptor(proto, 'dh')
    if (!desc?.get) return false
    Object.defineProperty(proto, 'dh', {
      configurable: true,
      get(this: { _dh?: unknown }) {
        if (!this._dh) this._dh = new FastMseDh()
        return this._dh
      }
    })
    installed = true
    return true
  } catch {
    return false
  }
}
