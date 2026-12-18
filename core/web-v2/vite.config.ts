import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import fs from 'node:fs';

function spaRouteHtmlPlugin() {
  return {
    name: 'spa-route-html',
    closeBundle() {
      const distDir = path.resolve(__dirname, 'dist');
      const indexFile = path.join(distDir, 'index.html');
      if (!fs.existsSync(indexFile)) return;
      const html = fs.readFileSync(indexFile, 'utf8');
      for (const route of ['overview', 'cameras', 'capabilities', 'review']) {
        const dir = path.join(distDir, route);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'index.html'), html);
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), spaRouteHtmlPlugin()],
  resolve: {
    alias: {
      '@kubai': '/Users/cc/.kubai-icons',
    },
  },
  server: {
    port: 5175,
    fs: {
      allow: [
        path.resolve(__dirname),
        '/Users/cc/.kubai-icons',
      ],
    },
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3000',
        changeOrigin: true,
      },
      '/m': {
        target: 'http://127.0.0.1:3000',
        changeOrigin: true,
      },
      '/_AMapService': {
        target: 'http://127.0.0.1:3000',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
  },
});
