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
    // Алиас на ../src вытаскивает исходники библиотеки вне корня playground —
    // без dedupe 'react' для них резолвится из node_modules КОРНЕВОГО репо,
    // и в прод-бандл попадают две копии React (у второй dispatcher всегда null:
    // «Cannot read properties of null (reading 'useRef')» на GitHub Pages).
    dedupe: ['react', 'react-dom'],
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
