import { registerHooks } from 'node:module'

// WebTorrent bindet über simple-peer das native WebRTC-Modul `node-datachannel` ein.
// Für einen Desktop-Client wird WebRTC nicht gebraucht (TCP, uTP, DHT und Tracker reichen),
// daher ersetzen wir das Polyfill durch einen leeren Platzhalter. simple-peer meldet dann
// WEBRTC_SUPPORT = false und WebSocket-Tracker (nur für Browser-Peers) werden übersprungen.
const STUB =
  'data:text/javascript,' +
  encodeURIComponent('export const RTCPeerConnection = undefined, RTCSessionDescription = undefined, RTCIceCandidate = undefined; export default {}')

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'webrtc-polyfill') return { url: STUB, shortCircuit: true, format: 'module' }
    return nextResolve(specifier, context)
  }
})

await import('./app')
