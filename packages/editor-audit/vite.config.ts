import { defineConfig } from 'vite';
import { resolve } from 'node:path';

/**
 * The bundle audit's library build of `bundle-entry.ts`. `minify: false` keeps the emitted code readable, so a grep result
 * for a cloud call is reviewable.
 */
export default defineConfig({
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    minify: false,
    sourcemap: false,
    target: 'es2022',
    lib: {
      entry: resolve(__dirname, 'bundle-entry.ts'),
      formats: ['es'],
      fileName: () => 'audit.js',
    },
    rollupOptions: {
      // The lazy dependency gets its own chunk, so "lazy-loaded" is checkable in the artifact.
      output: {
        manualChunks: (id) => (id.includes('diff-match-patch') ? 'diff-match-patch' : undefined),
      },
    },
  },
});
