import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Stable vendor chunks (React/router, TanStack Query) cache across deploys
 * instead of invalidating with every app change. Charts are hand-rolled SVG (no chart dependency).
 */
function manualChunks(id: string): string | undefined {
  if (!id.includes('node_modules')) return undefined;
  if (/[\\/]node_modules[\\/](react|react-dom|react-router|react-router-dom|scheduler|@remix-run)[\\/]/.test(id)) {
    return 'vendor-react';
  }
  if (id.includes('@tanstack')) return 'vendor-query';
  return undefined;
}

export default defineConfig({
  plugins: [react()],
  server: { port: 5173 },
  build: {
    rollupOptions: {
      output: { manualChunks },
    },
  },
});
