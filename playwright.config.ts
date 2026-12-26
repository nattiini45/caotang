import { delimiter, resolve } from 'node:path';

import { defineConfig, devices } from '@playwright/test';

import { classicPin } from './e2e/classic-pin.js';

// Playwright's Babel pipeline does not run the Lingui macro transform, and the pure-model specs import app
// modules that use `t`/`msg`. Run the same macro through babel-plugin-macros for those files, and import the
// English fallback before they evaluate. The scope names the app source as well as e2e/unit because three
// browser specs import macro-free app modules; the transform leaves those modules unchanged.
process.env['PW_TEST_SOURCE_TRANSFORM'] = resolve('e2e/playwright-lingui-plugin.cjs');
process.env['PW_TEST_SOURCE_TRANSFORM_SCOPE'] = [resolve('e2e/unit'), resolve('apps/desktop/src')].join(delimiter);

// One port for the dev server and the suite. CAOTANG_E2E_PORT gives a parallel checkout its
// own server; with it set, an existing server is never reused, because on a shared machine
// the one already listening may be another checkout's build of the app.
const port = Number(process.env['CAOTANG_E2E_PORT'] ?? 5173);
const isolated = process.env['CAOTANG_E2E_PORT'] !== undefined;

// The production preview has its own port, derived from the dev port (a thousand above it), so two checkouts
// running their suites at once never share a preview server. CAOTANG_E2E_PREVIEW_PORT overrides it.
const previewPort = Number(process.env['CAOTANG_E2E_PREVIEW_PORT'] ?? port + 1000);

// The Firefox and WebKit projects exist only when CAOTANG_E2E_BROWSERS=all, so `pnpm test:e2e` on a machine (or a CI job) with only
// Chromium installed keeps working. The e2e-browsers workflow sets it for pull requests, nightly and on-demand runs.
const crossBrowser = process.env['CAOTANG_E2E_BROWSERS'] === 'all';

// CAOTANG_E2E_NO_SERVER=1 starts neither web server, for the one spec that needs none: the real-key round, which runs in the Node
// worker with no page (.github/workflows/provider-smoke.yml). Every other run keeps both servers.
const noServer = process.env['CAOTANG_E2E_NO_SERVER'] === '1';

// CAOTANG_VISUAL=1 adds the `visual` project: the Classic screenshots (e2e/visual/), comparable only with ones taken by CI's pinned
// Linux Chromium image, so they are left out of `pnpm test:e2e` and run in CI's own `visual` job (modern-interface.md §15.4).
const visual = process.env['CAOTANG_VISUAL'] === '1';

// CAOTANG_SMOKE=1 adds the `smoke` project: the real-key round (e2e/provider-smoke.spec.ts), which spends money at a real provider. Without it the
// spec is in the default chromium project's testIgnore, so a plain `pnpm test:e2e` lists none of it, even with keys in the shell or in caotang.env
// (the spec itself reads nothing without the gate). .github/workflows/provider-smoke.yml sets it for the one step that runs the spec.
const smoke = process.env['CAOTANG_SMOKE'] === '1';

// CAOTANG_E2E_MODERN_GATE=skip leaves out the Modern gate's two browser specs (the reachability walk and the accessibility gate, M12,
// #313): CI runs them in jobs of their own (ci.yml's `e2e (chromium, Modern gate)`, e2e-browsers.yml's `Modern gate` legs), so the
// main suite and its shards stay inside their time limits. Unset, every spec runs, as `pnpm test:e2e` always has.
const modernGateSpecs = [/[\\/]e2e[\\/]modern-gate\.spec\.ts$/, /[\\/]e2e[\\/]modern-reachability\.spec\.ts$/];
const withoutModernGate = process.env['CAOTANG_E2E_MODERN_GATE'] === 'skip' ? modernGateSpecs : [];

// CAOTANG_PERF=1 adds the `perf` project (#396): e2e/perf/ measures the 300k-word fixture's cold start, typing latency
// (Event Timing, LoAF, CDP tracing) and memory on the built web app and the Electron shell. The scenarios launch their own
// browser or app, and perf/run.mjs sets CAOTANG_E2E_NO_SERVER=1 and serves the build itself. Without it every other
// project ignores e2e/perf/, so `pnpm test:e2e` never runs a benchmark.
const perf = process.env['CAOTANG_PERF'] === '1';
const perfSpecs = /[\\/]e2e[\\/]perf[\\/]/;

/** What Firefox and WebKit leave to Chromium: pure model specs (the same in any browser), the build smoke, the CDP-driven IME suite, the perf scenarios, and the specs that call real provider endpoints. */
const chromiumOnlySpecs = [/[\\/]e2e[\\/]visual[\\/]/, /[\\/]e2e[\\/]unit[\\/]/, /[\\/]e2e[\\/]perf[\\/]/, /prod-smoke\.spec\.ts/, /providers-cors\.spec\.ts/, /provider-smoke\.spec\.ts/, /mobile-shell\.spec\.ts/, /[\\/]e2e[\\/]ime-composition\.spec\.ts/];

/**
 * E2E wiring. Browsers are installed on demand with
 * `pnpm exec playwright install chromium` (add `firefox webkit` for those projects), once per machine, not every run.
 *
 * Up to eight projects (`perf`, the eighth, only with CAOTANG_PERF=1: the e2e/perf/ benchmarks, run by perf/run.mjs). `chromium` runs the suite against the dev server, less the production smoke, the real-key round and the narrow-layout spec. `smoke` runs only
 * e2e/provider-smoke.spec.ts, and exists only with CAOTANG_SMOKE=1. `firefox` and `webkit` run the suite too, minus the specs that are
 * browser-independent or need Chromium (e2e/unit, the production smoke, the provider specs), so a writer in those browsers meets the
 * bundle-only storage path tested (File System Access is Chromium-only). They exist only with CAOTANG_E2E_BROWSERS=all, which the
 * cross-browser workflow .github/workflows/e2e-browsers.yml sets for pull requests, nightly and on-demand runs. `production-preview` runs only
 * e2e/prod-smoke.spec.ts against `vite preview` of a fresh build, so a build-only failure (a root-absolute asset path, a
 * DEV-only hook) is caught here and not by a writer. The preview server builds before it starts, so it tests the source
 * this checkout holds. `mobile` and `mobile-iphone-size` run only e2e/mobile-shell.spec.ts, the narrow layout below 960 px, in
 * Chromium with touch: the Pixel 7 device, and an iPhone-sized 390 by 844 viewport. They emulate a phone's size and touch input;
 * they are not WebKit and not a device, so they say nothing about iOS Safari (decisions.md, End-to-end tests run in Chromium only).
 */
export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: 'list',
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    // The browser's languages are pinned, so the formatter locale (i18n.md §4.1, D3) and every date and count the specs read
    // are en-US on any machine (i18n.md §8.3). A new project's language also defaults to the app locale (packages/store
    // project-identity), so a de-DE machine would otherwise hand the specs German labels while they assert English. Every
    // project inherits this, production-preview included, and a spec that wants another locale overrides it with test.use.
    locale: 'en-US',
    trace: 'on-first-retry',
    // Every context starts on Classic (e2e/classic-pin.ts, modern-interface.md §3.4); a spec that checks the default opts out.
    storageState: classicPin([`http://127.0.0.1:${port}`, `http://127.0.0.1:${previewPort}`]),
  },
  projects: [
    {
      name: 'chromium',
      // The real-key round is left out here as well as in the other browser projects: it runs only in `smoke`, which exists only with CAOTANG_SMOKE=1.
      testIgnore: [/prod-smoke\.spec\.ts/, /mobile-shell\.spec\.ts/, /provider-smoke\.spec\.ts/, /[\\/]e2e[\\/]visual[\\/]/, perfSpecs, ...withoutModernGate],
      use: { ...devices['Desktop Chrome'] },
    },
    { name: 'mobile', testMatch: /mobile-shell\.spec\.ts/, use: { ...devices['Pixel 7'] } },
    {
      name: 'mobile-iphone-size',
      testMatch: /mobile-shell\.spec\.ts/,
      // Chromium, not the iPhone device (which runs WebKit, not installed here and covered by #14): the viewport and touch of an iPhone 14.
      use: { ...devices['Desktop Chrome'], viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 },
    },
    ...(visual ? [{ name: 'visual', testMatch: /[\\/]e2e[\\/]visual[\\/].*\.spec\.ts/, snapshotPathTemplate: '{testDir}/visual/__snapshots__/{arg}{ext}', use: { ...devices['Desktop Chrome'] } }] : []),
    ...(crossBrowser
      ? [
          { name: 'firefox', testIgnore: [...chromiumOnlySpecs, ...withoutModernGate], use: { ...devices['Desktop Firefox'] } },
          { name: 'webkit', testIgnore: [...chromiumOnlySpecs, ...withoutModernGate], use: { ...devices['Desktop Safari'] } },
        ]
      : []),
    {
      name: 'production-preview',
      testMatch: /prod-smoke\.spec\.ts/,
      use: { ...devices['Desktop Chrome'], baseURL: `http://127.0.0.1:${previewPort}` },
    },
    // The only project that runs the real-key round, and only when asked for. It starts no page and no server of its own beyond the shared ones.
    ...(smoke ? [{ name: 'smoke', testMatch: /provider-smoke\.spec\.ts/, use: { ...devices['Desktop Chrome'] } }] : []),
    // The performance scenarios, only with CAOTANG_PERF=1: they launch their own browser or the Electron shell (perf/run.mjs).
    ...(perf ? [{ name: 'perf', testMatch: /[\\/]e2e[\\/]perf[\\/].*\.spec\.ts$/, use: { ...devices['Desktop Chrome'] } }] : []),
  ],
  webServer: noServer ? [] : [
    {
      command: 'pnpm --filter @caotang/web dev',
      url: `http://127.0.0.1:${port}`,
      env: { ...process.env, CAOTANG_E2E_SERVER: '1' },
      reuseExistingServer: !process.env.CI && !isolated,
      timeout: 60_000,
    },
    {
      command: 'pnpm --filter @caotang/web build && pnpm --filter @caotang/web preview',
      url: `http://127.0.0.1:${previewPort}`,
      env: { ...process.env, CAOTANG_E2E_PREVIEW_PORT: String(previewPort) },
      reuseExistingServer: !process.env.CI && !isolated,
      timeout: 240_000,
    },
  ],
});
