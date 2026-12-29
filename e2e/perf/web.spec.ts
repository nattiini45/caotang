import { test } from '@playwright/test';

import {
  commitOf,
  machineInfo,
  measureTyping,
  measureWebColdStart,
  measureWebMemory,
  openWebProject,
  percentile,
  perfContext,
  round1,
  summarizeTyping,
  trace,
  TYPING_TEXT,
  writeResult,
} from './harness.js';

/**
 * @perf — the web build on the 300k-word fixture (#395, #396): cold start to interactive over fresh profiles, typing
 * latency in the 12,000-word scene (Event Timing, Long Animation Frames, CDP devtools.timeline trace) and the JS heap
 * left after typing. It measures and writes web.json; perf/compare.mjs applies the budgets and the A/B rule.
 */
test('@perf web: cold start, typing latency and memory on the 300k-word fixture', async () => {
  test.setTimeout(300_000);
  const ctx = perfContext();
  trace('web spec: starting (url ' + ctx.webUrl + ')');
  const cold = await measureWebColdStart(ctx.webUrl, ctx.startsWeb);
  trace('web spec: cold start done');
  const session = await openWebProject(ctx);
  try {
    const typing = summarizeTyping(await measureTyping(session.page, session.cdp, TYPING_TEXT, ctx.keyDelayMs), TYPING_TEXT.length);
    await session.page.waitForTimeout(1_500);
    const memory = await measureWebMemory(session.cdp);
    writeResult(ctx.outDir, 'web', {
      suite: 'web',
      measuredAt: new Date().toISOString(),
      commit: commitOf(ctx.appDir),
      machine: machineInfo(),
      profile: ctx.profile,
      runtime: 'chromium ' + session.version,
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
        starts: ctx.startsWeb,
        coldStartMs: cold.samplesMs,
        coldStartNavigationMs: cold.navSamplesMs,
        typing,
        memory,
      },
    });
  } finally {
    await session.browser.close();
  }
});
