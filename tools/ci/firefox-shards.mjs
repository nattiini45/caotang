/**
 * Firefox's four duration-balanced shards: `1` to `4`, or `--plan` for the whole assignment without starting a browser.
 *
 * Why this exists rather than Playwright's own `--shard`: Playwright splits by test count, and Firefox's specs differ by more than
 * a hundredfold (e2e/goal-run.spec.ts is 320 s, many specs are under ten), so a count-based third left one leg carrying the slow
 * specs and running up to its 40-minute limit. Four legs rather than three keep every leg well under that limit as the suite grows.
 * The measurement is `firefox-durations.json`, refreshed the way CONTRIBUTING.md describes.
 *
 * The fallback is deliberate and the same as WebKit's: a plan that cannot be built runs the leg with Playwright's own
 * `--shard=<n>/4` and says so in the log, because a tooling fault must not fail a suite whose tests are fine. A plan that *is*
 * built must cover every Firefox spec exactly once; `planShards` throws otherwise and this falls back rather than run with a hole.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { planShards, root, runPlannedShard } from './shard-plan.mjs';

const SHARDS = 4;
const args = ['--project=firefox', '--workers=2', '--reporter=blob,list'];

function planned() {
  return planShards({
    browser: 'firefox',
    shardCount: SHARDS,
    durations: JSON.parse(readFileSync(new URL('./firefox-durations.json', import.meta.url), 'utf8')),
  });
}

function nativeShard(index, reason) {
  console.warn(`Firefox shard ${index}/${SHARDS}: ${reason}; running Playwright's own --shard=${index}/${SHARDS} instead.`);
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
  if (!Number.isInteger(index) || index < 1 || index > SHARDS) throw new Error(`Use firefox-shards.mjs 1, 2, 3, 4 or --plan.`);
  let plan;
  try {
    plan = planned();
  } catch (error) {
    nativeShard(index, `no plan (${error instanceof Error ? error.message : String(error)})`);
  }
  runPlannedShard({ plan, index, label: 'Firefox', args });
}
