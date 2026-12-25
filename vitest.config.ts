import { lingui } from '@lingui/vite-plugin';
import { defineConfig } from 'vitest/config';

const verifyWorkers = process.env['CAOTANG_VERIFY_WORKERS'];

export default defineConfig({
  // The same macro transform as the app's build (apps/desktop/vite.config.ts): Lingui's native transform
  // reads lingui.config.ts, compiles a `.po` import to its message catalogue, and turns `msg`/`<Trans>`
  // into descriptors here too. `test/i18n-build.test.ts` proves it on a real fixture, and
  // `failOnCompileError` makes a broken ICU message fail `pnpm verify` rather than warn into a log.
  plugins: [lingui({ macroTransform: true, failOnCompileError: true })],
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
    ],
    // The Ink compiler loads on demand, so every test file starts with it loaded, as a Node host's entry does.
    setupFiles: ['test/setup-ink-compiler.ts'],
    reporters: ['default'],
  },
});
