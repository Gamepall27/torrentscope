// Ersatz für `webrtc-polyfill` (siehe src/main/index.ts): kein WebRTC im Desktop-Client
export const RTCPeerConnection = undefined
export const RTCSessionDescription = undefined
export const RTCIceCandidate = undefined
export default {}
