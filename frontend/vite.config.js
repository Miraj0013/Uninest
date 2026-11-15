import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// The SPA must run on exactly http://localhost:5173: Laravel's CORS (FRONTEND_URL) and
// Sanctum (SANCTUM_STATEFUL_DOMAINS) only trust that origin. strictPort makes Vite fail
// instead of silently moving to 5174 if the port is taken.
export default defineConfig({
  plugins: [react()],
  server: { host: 'localhost', port: 5173, strictPort: true },
  preview: { host: 'localhost', port: 5173, strictPort: true },
  test: {
    environment: 'jsdom',
    globals: true, // lets Testing Library clean up the DOM after each test
    restoreMocks: true,
    setupFiles: ['src/test/setup.js'],
    testTimeout: 10_000, // any test that hangs fails after 10 s (request loops are stopped earlier, see fakeServer.js); whole-app tests need headroom on a busy machine
  },
})
