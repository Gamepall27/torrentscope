// Minimale Typdeklarationen für Pakete ohne eigene Typen.
declare module 'webtorrent' {
  const WebTorrent: any
  export default WebTorrent
}
declare module 'fs-chunk-store' {
  export default class FSChunkStore {
    constructor(chunkLength: number, opts?: any)
    chunkLength: number
    put(index: number, buf: Uint8Array, cb?: (err: Error | null) => void): void
    get(index: number, opts: any, cb: (err: Error | null, buf?: Uint8Array) => void): void
    close(cb?: (err: Error | null) => void): void
    destroy(cb?: (err: Error | null) => void): void
  }
}
declare module 'parse-torrent' {
  const parseTorrent: (input: any) => Promise<any>
  export default parseTorrent
  export function toMagnetURI(parsed: any): string
  export function toTorrentFile(parsed: any): Uint8Array
  export function remote(input: any, opts: any, cb: (err: Error | null, parsed?: any) => void): void
}
declare module 'create-torrent' {
  const createTorrent: (input: any, opts: any, cb: (err: Error | null, torrent: Uint8Array) => void) => void
  export default createTorrent
}
declare module 'geoip-lite' {
  export function lookup(ip: string): { country: string; city?: string } | null
}
declare module 'bittorrent-protocol' {
  const Wire: any
  export default Wire
}
