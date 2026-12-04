import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  // Reads .env, .env.development, .env.local… (real environment variables win).
  const env = loadEnv(mode, process.cwd(), '')

  return {
    plugins: [react(), tailwindcss()],
    server: {
      // Fixed port so it doesn't collide with other projects' Vite servers on 5173.
      port: 5180,
      // The browser calls /api/... on this dev server, which forwards it to the backend
      // (API_PROXY_TARGET in .env.development). Same origin means the httpOnly refresh-token
      // cookie just works, with no CORS setup.
      proxy: {
        '/api': env.API_PROXY_TARGET || 'http://localhost:5050',
      },
    },
  }
})
