import { test } from '@playwright/test';

import {
  closeDesktop,
  commitOf,
  machineInfo,
  openElectronProject,
  openWebProject,
  perfContext,
  runSoak,
  soakSchedule,
  writeResult,
} from './harness.js';

/**
 * @perf — the soak (#396): the web build and the desktop shell both stay open in the 12,000-word scene with gentle
 * typing every interval, and memory is sampled after the first checkpoint (10 minutes in the full run) and at the
 * end (30 minutes). Writes soak.json, which perf/compare.mjs merges into each surface and, with --record, appends
 * to perf/history.jsonl. Runs only with CAOTANG_PERF_SOAK=1 (the nightly profile); CAOTANG_PERF_SOAK_MS shortens it
 * locally, scaling the first checkpoint to a third of the length. On Linux the shell needs a display (xvfb-run).
 */
test('@perf soak: memory stays within 450 MB and flat between the 10-minute and 30-minute checkpoints', async () => {
  const ctx = perfContext();
  const schedule = soakSchedule();
  test.skip(!ctx.soakEnabled, 'The soak runs in the nightly profile (CAOTANG_PERF_SOAK=1).');
  test.setTimeout(schedule.totalMs + 300_000);
  const web = await openWebProject(ctx);
  let desktop: Awaited<ReturnType<typeof openElectronProject>> | null = null;
  try {
    desktop = await openElectronProject(ctx, 'desktop-soak');
    const soak = await runSoak({
      web: { page: web.page, cdp: web.cdp },
      electron: { electron: desktop.electron, page: desktop.page },
    });
    writeResult(ctx.outDir, 'soak', {
      suite: 'soak',
      measuredAt: new Date().toISOString(),
      commit: commitOf(ctx.appDir),
      machine: machineInfo(),
      profile: ctx.profile,
      soakMinutes: schedule.totalMs / 60_000,
      firstCheckpointMinutes: schedule.firstMs / 60_000,
      runtimeWeb: 'chromium ' + web.version,
      runtimeDesktop: 'electron ' + desktop.version,
      web: soak.web,
      desktop: soak.desktop,
      samples: soak.samples,
    });
  } finally {
    if (desktop !== null) await closeDesktop(desktop);
    await web.browser.close();
  }
});
