import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const STUDIO_API_TARGET = 'http://127.0.0.1:8160'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
  server: {
    watch: {
      ignored: ['**/backend/**'],
    },
    proxy: {
      '/studio': { target: STUDIO_API_TARGET, changeOrigin: true },
    },
  },
})
