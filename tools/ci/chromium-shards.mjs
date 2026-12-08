/**
 * Chromium's three duration-balanced shards: `1`, `2`, `3`, or `--plan` for the whole assignment without starting a browser.
 *
 * Why three rather than two: Chromium's whole suite is about 150 minutes of worker time on CI's two workers, so a balanced pair
 * still spends roughly 37 minutes of wall time in each leg on a slow runner — inside the 45-minute job limit only by luck, and
 * over it on the runs where the runner is slowest (#1100, #1093). Three legs leave every one of them near 25.
 *
 * The planner, the inventory and the filters live in `shard-plan.mjs`, which Firefox's four shards and WebKit's three use too. The
 * measurement is `chromium-durations.json`; CONTRIBUTING.md says how to refresh it, and a spec it does not name takes the median of
 * its kind.
 *
 * The fallback is deliberate and the same as Firefox's and WebKit's: a plan that cannot be built runs the leg with Playwright's own
 * `--shard=<n>/3` and says so in the log, because a tooling fault must not fail a suite whose tests are fine. A plan that *is* built
 * must cover every Chromium spec exactly once; `planShards` throws otherwise and this falls back rather than run with a hole.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { planShards, root, runPlannedShard } from './shard-plan.mjs';

const SHARDS = 3;
const args = ['--reporter=list,blob'];

function planned() {
  return planShards({
    browser: 'chromium',
    shardCount: SHARDS,
    durations: JSON.parse(readFileSync(new URL('./chromium-durations.json', import.meta.url), 'utf8')),
  });
}

function nativeShard(index, reason) {
  console.warn(`Chromium shard ${index}/${SHARDS}: ${reason}; running Playwright's own --shard=${index}/${SHARDS} instead.`);
  const result = spawnSync('pnpm', ['exec', 'playwright', 'test', ...args, `--shard=${index}/${SHARDS}`], {
    cwd: root,
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}

const selection = process.argv[2];

if (selection === '--plan') {
  console.log(JSON.stringify(planned(), null, 2));
} else {
  const index = Number(selection);
  if (!Number.isInteger(index) || index < 1 || index > SHARDS) throw new Error(`Use chromium-shards.mjs 1, 2, 3 or --plan.`);
  let plan;
  try {
    plan = planned();
  } catch (error) {
    nativeShard(index, `no plan (${error instanceof Error ? error.message : String(error)})`);
  }
  runPlannedShard({ plan, index, label: 'Chromium', args });
}
