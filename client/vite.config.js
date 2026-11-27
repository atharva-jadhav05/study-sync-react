import { fileURLToPath } from 'node:url'
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig(({ mode }) => {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const { PORT = '3000' } = loadEnv(mode, root, 'PORT')
  const target = `http://127.0.0.1:${PORT}`
  return {
    plugins: [react()],
    server: {
      proxy: {
        '/api': target,
        '/socket.io': { target, ws: true },
      },
    },
  }
})
