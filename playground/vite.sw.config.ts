import { defineConfig } from 'vite';
import { fileURLToPath, URL } from 'node:url';

// Отдельная сборка Service Worker: на выходе один самодостаточный ESM-файл
// public/sw.js, который работает и в dev, и в production-сборке playground.
export default defineConfig({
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
  build: {
    outDir: fileURLToPath(new URL('./public', import.meta.url)),
    emptyOutDir: false,
    target: 'es2022',
    rollupOptions: {
      input: fileURLToPath(new URL('./src/sw.ts', import.meta.url)),
      output: {
        entryFileNames: 'sw.js',
        format: 'es',
      },
    },
  },
});
