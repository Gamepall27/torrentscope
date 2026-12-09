import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const shared = { '@shared': resolve('src/shared') }

export default defineConfig({
  main: {
    resolve: { alias: shared }
  },
  preload: {
    // Sandbox-Preloads müssen CommonJS sein
    build: { rolldownOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } } },
    resolve: { alias: shared }
  },
  renderer: {
    plugins: [react(), tailwindcss()],
    resolve: { alias: { ...shared, '@': resolve('src/renderer/src') } }
  }
})
