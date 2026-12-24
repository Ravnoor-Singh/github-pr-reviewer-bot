import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Stable vendor chunks (React/router, TanStack Query) cache across deploys
 * instead of invalidating with every app change. Recharts and its d3 deps
 * are isolated into a `charts` chunk that is only reachable through the
 * lazy Overview charts component, so it never loads on the landing page.
 */
function manualChunks(id: string): string | undefined {
  if (!id.includes('node_modules')) return undefined;
  if (/[\\/]node_modules[\\/](react|react-dom|react-router|react-router-dom|scheduler|@remix-run)[\\/]/.test(id)) {
    return 'vendor-react';
  }
  if (id.includes('@tanstack')) return 'vendor-query';
  if (/[\\/]node_modules[\\/](recharts|d3-[^\\/]+|victory-vendor|react-smooth|react-is|lodash|tiny-invariant|decimal\.js-light|eventemitter3)[\\/]/.test(id)) {
    return 'charts';
  }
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
