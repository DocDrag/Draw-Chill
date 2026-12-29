import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const staticDir = path.resolve(__dirname, '../server/static');

function preserveKeepPlugin() {
  return {
    name: 'preserve-server-static-keep',
    closeBundle() {
      fs.mkdirSync(staticDir, { recursive: true });
      fs.writeFileSync(path.join(staticDir, '.keep'), 'keep\n', 'utf8');
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), preserveKeepPlugin()],
  build: {
    outDir: staticDir,
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    proxy: {
      '/ws': {
        target: 'http://localhost:8080',
        ws: true,
      },
      '/api': {
        target: 'http://localhost:8080',
      },
    },
  },
});
