import { test } from '@playwright/test';

import {
  closeDesktop,
  commitOf,
  machineInfo,
  measureElectronColdStart,
  measureElectronMemory,
  measureTyping,
  openElectronProject,
  percentile,
  perfContext,
  round1,
  summarizeTyping,
  TYPING_TEXT,
  writeResult,
} from './harness.js';

/**
 * @perf — the desktop shell on the 300k-word fixture (#395, #396): cold start to the studio over fresh profiles,
 * typing latency in the 12,000-word scene (Event Timing, Long Animation Frames, CDP devtools.timeline trace) and the
 * working set of every Electron process from app.getAppMetrics(). It measures and writes desktop.json;
 * perf/compare.mjs applies the budgets and the A/B rule. On Linux the shell needs a display (xvfb-run or DISPLAY).
 */
test('@perf desktop: cold start, typing latency and memory on the 300k-word fixture', async () => {
  test.setTimeout(300_000);
  const ctx = perfContext();
  const cold = await measureElectronColdStart(ctx.appDir, ctx.startsDesktop);
  const session = await openElectronProject(ctx);
  try {
    const typing = summarizeTyping(await measureTyping(session.page, session.cdp, TYPING_TEXT, ctx.keyDelayMs), TYPING_TEXT.length);
    await session.page.waitForTimeout(1_500);
    const memory = await measureElectronMemory(session.electron);
    writeResult(ctx.outDir, 'desktop', {
      suite: 'desktop',
      measuredAt: new Date().toISOString(),
      commit: commitOf(ctx.appDir),
      machine: machineInfo(),
      profile: ctx.profile,
      runtime: 'electron ' + session.version,
      fixture: { seed: ctx.summary.seed, totalWords: ctx.summary.totalWords, largestScene: ctx.summary.largestScene.title },
      metrics: {
        typingP95Ms: typing.typingP95Ms,
        typingP99Ms: typing.typingP99Ms,
        typingMaxTaskMs: typing.typingMaxTaskMs,
        coldStartP50Ms: round1(percentile(cold.samplesMs, 50)),
        coldStartP95Ms: round1(percentile(cold.samplesMs, 95)),
        memoryAfterTypingMb: memory.memoryMb,
      },
      samples: {
        keyDelayMs: ctx.keyDelayMs,
        starts: ctx.startsDesktop,
        coldStartMs: cold.samplesMs,
        typing,
        memory,
      },
    });
  } finally {
    await closeDesktop(session);
  }
});
