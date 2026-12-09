import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const shared = { '@shared': resolve('src/shared') }

export default defineConfig({
  main: {
    build: {
      // WebTorrent & Co. werden mitgebündelt (devDependencies): ein Modul statt ~680 einzelner
      // Dateien – das spart beim Start ca. 0,4 s. Extern bleiben nur native Module und
      // geoip-lite (lädt Datendateien relativ zum eigenen Ordner); sie stehen in `dependencies`.
      // bufferutil/utf-8-validate gehören zu ws und sind optional (WebSocket-Tracker sind aus).
      rolldownOptions: {
        external: ['utp-native', 'fs-native-extensions', 'bufferutil', 'utf-8-validate', 'node-datachannel', 'geoip-lite']
      }
    },
    resolve: { alias: { ...shared, 'webrtc-polyfill': resolve('src/main/webrtc-stub.ts') } }
  },
  preload: {
    // Sandbox-Preloads müssen CommonJS sein
    build: { rolldownOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } } },
    resolve: { alias: shared }
  },
  renderer: {
    plugins: [react(), tailwindcss()],
    // electron-vite minifiziert den Renderer standardmäßig nicht (JS 1,99 MB → 0,83 MB)
    build: { minify: true },
    resolve: { alias: { ...shared, '@': resolve('src/renderer/src') } }
  }
})
