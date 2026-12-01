import { defineConfig } from 'vite';
import { resolve } from 'node:path';

// Content script build: a single self-contained IIFE file (content scripts cannot be modules).
export default defineConfig({
  resolve: { alias: { '@': resolve(__dirname, 'src') } },
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    target: 'es2022',
    lib: {
      entry: resolve(__dirname, 'src/content/riya.ts'),
      name: 'ShopszeRiyaContent',
      formats: ['iife'],
      fileName: () => 'content-riya.js',
    },
  },
});
