// WebTorrent bindet über simple-peer das native WebRTC-Modul `node-datachannel` ein.
// Für einen Desktop-Client wird WebRTC nicht gebraucht (TCP, uTP, DHT und Tracker reichen),
// daher ersetzt electron.vite.config.ts das Polyfill `webrtc-polyfill` beim Bündeln durch
// `webrtc-stub.ts`. simple-peer meldet dann WEBRTC_SUPPORT = false und WebSocket-Tracker
// (nur für Browser-Peers) werden übersprungen.
import './app'
