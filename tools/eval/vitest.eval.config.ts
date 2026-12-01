import { lingui } from '@lingui/vite-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [lingui({ macroTransform: true, failOnCompileError: true })],
  test: {
    environment: 'node',
    include: process.env['CAOTANG_EVAL_MODE'] === 'bench' ? ['packages/harness/test/eval-live/bench.eval.ts'] : ['packages/harness/test/eval-live/record.eval.ts'],
    setupFiles: ['test/setup-ink-compiler.ts'],
    testTimeout: 300_000,
    hookTimeout: 60_000,
    maxWorkers: 1,
    reporters: ['default'],
  },
});
