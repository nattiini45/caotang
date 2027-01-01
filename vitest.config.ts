import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { lingui } from '@lingui/vite-plugin';
import { configDefaults, defineConfig } from 'vitest/config';

import { derivedI18nPlugin } from './tools/vite-plugin-derived-i18n.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)));
const verifyWorkers = process.env['CAOTANG_VERIFY_WORKERS'];

export default defineConfig({
  // The same macro transform as the app's build (apps/desktop/vite.config.ts): Lingui's native transform
  // reads lingui.config.ts, compiles a `.po` import to its message catalogue, and turns `msg`/`<Trans>`
  // into descriptors here too. `test/i18n-build.test.ts` proves it on a real fixture, and
  // `failOnCompileError` makes a broken ICU message fail `pnpm verify` rather than warn into a log.
  plugins: [derivedI18nPlugin({ repoRoot: REPO_ROOT }), lingui({ macroTransform: true, failOnCompileError: true })],
  resolve: {
    alias: {
      '@caotang/mcp-client/stdio-node': fileURLToPath(new URL('./packages/mcp-client/src/stdio-node.ts', import.meta.url)),
    },
  },
  test: {
    // Default environment is node: the mock provider must be
    // importable headless, so nothing may silently require a DOM.
    environment: 'node',
    ...(verifyWorkers ? { maxWorkers: Number(verifyWorkers) } : {}),
    // `test/` is the repo-level suite — guards whose subject is the repository
    // rather than a package. It is listed explicitly because a `packages/*` glob
    // does not match it, and a guard that verify never collects is a guard that
    // is green because it never ran. `apps/desktop/test` holds the app's own
    // component-level checks (the React bidi helper, I4), which need the app's
    // React dependency and therefore cannot live under the root package.
    include: [
      'packages/*/test/**/*.test.ts',
      'test/**/*.test.ts',
      'apps/desktop/test/**/*.test.{ts,tsx}',
      // The shell's own checks of the main process (#869): a case that needs a vault which opens slowly, or a page that
      // aborts mid-call, cannot be told to a launched app on a runner with no keychain. `*.spec.ts` stays Playwright's.
      'apps/desktop-shell/test/**/*.test.ts',
      // The Android shell's pure twins (docs/architecture/mobile.md §9): the transport policy, the refusals and the
      // argument shapes the Java plugins are held to. `mobile/` is a workspace package, so a `packages/*` glob misses it.
      'mobile/test/**/*.test.ts',
    ],
    // The Ink compiler loads on demand, so every test file starts with it loaded, as a Node host's entry does.
    setupFiles: ['test/setup-ink-compiler.ts'],
    reporters: ['default'],
    // One suite in `packages/sync-server/test` — `quota.test.ts` — still reaches the five-second case deadline on GitHub's
    // Windows runner: its shared runtime boot is gone (#815), but its own concurrency cases make roughly thirty D1 round trips
    // through the Worker and sat at 4.6 s of the 5 s deadline in-file on a loaded Windows host (its concurrent-reservation case
    // took 17.3 s of its own 20 s allowance). Windows is where that bites, so the Windows legs set this variable and run the rest
    // of the gate; every other runner runs it, and the other six Worker suites share one Miniflare runtime per file and run
    // everywhere. Nothing is skipped silently: the job that sets it lists the file and the reason in its step's name.
    exclude: [
      ...configDefaults.exclude,
      ...(process.env['CAOTANG_SKIP_WORKER_SUITES'] === '1' ? ['packages/sync-server/test/quota.test.ts'] : []),
    ],
  },
});
