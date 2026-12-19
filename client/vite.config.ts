import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const BACKEND_PORT = process.env.PORT || '8000';
const BACKEND_HTTP = `http://localhost:${BACKEND_PORT}`;
const BACKEND_WS = `ws://localhost:${BACKEND_PORT}`;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: BACKEND_HTTP,
        changeOrigin: true
      },
      '/health': {
        target: BACKEND_HTTP,
        changeOrigin: true
      },
      '/audio': {
        target: BACKEND_HTTP,
        changeOrigin: true
      },
      '/ws': {
        target: BACKEND_WS,
        ws: true,
        changeOrigin: true
      }
    }
  },
  build: {
    outDir: '../dist/public',
    emptyOutDir: true
  }
});
