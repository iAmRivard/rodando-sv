import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', '');
  const realtimeTarget = env.REALTIME_PROXY_TARGET || 'http://127.0.0.1:3000';

  return {
    plugins: [react()],
    server: {
      port: 5173,
      proxy: {
        '/socket.io': {
          target: realtimeTarget,
          ws: true,
        },
        '/api': {
          target: realtimeTarget,
        },
      },
    },
    build: {
      target: 'es2022',
      sourcemap: true,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('maplibre-gl') || id.includes('pmtiles')) return 'map-engine';
            return undefined;
          },
        },
      },
    },
  };
});
