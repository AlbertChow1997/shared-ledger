import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// In development, Vite proxies /api to the Fastify app. In production, Fastify
// serves the built assets itself, so the browser always uses same-origin /api/v1.
export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: { '/api': { target: 'http://127.0.0.1:8080', changeOrigin: false } },
  },
});
