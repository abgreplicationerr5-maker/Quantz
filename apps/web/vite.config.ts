import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Optional loopback bridge for end-to-end tests: exposes a local `quantz-worker serve`
// under the Vite origin so a remote preview browser can reach it. Off by default.
const e2eWorkerProxy = process.env.QUANTZ_E2E_WORKER_PROXY === '1';

export default defineConfig({
  plugins: [react()],
  base: '/',
  resolve: { dedupe: ['react', 'react-dom'] },
  server: {
    port: 5173,
    host: '0.0.0.0',
    proxy: e2eWorkerProxy
      ? {
          '/qz-worker': {
            target: 'ws://127.0.0.1:8790',
            ws: true,
            changeOrigin: true,
            rewrite: (path) => path.replace(/^\/qz-worker/, '/'),
          },
        }
      : undefined,
  },
  preview: { port: 4173, host: '0.0.0.0' },
  build: {
    outDir: 'dist',
    sourcemap: false,
    target: 'es2022',
    chunkSizeWarningLimit: 6000,
  },
});
