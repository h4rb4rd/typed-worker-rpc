import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';

// Пакет резолвится напрямую в исходники корневого репозитория —
// playground всегда проверяет актуальный код библиотеки без пересборки dist.
export default defineConfig({
  // GitHub Pages: демо живёт на https://h4rb4rd.github.io/typed-worker-rpc/
  base: '/typed-worker-rpc/',
  plugins: [react()],
  resolve: {
    alias: [
      {
        find: /^typed-worker-rpc\/core$/,
        replacement: fileURLToPath(new URL('../src/core/index.ts', import.meta.url)),
      },
      {
        find: /^typed-worker-rpc$/,
        replacement: fileURLToPath(new URL('../src/index.ts', import.meta.url)),
      },
    ],
  },
});
