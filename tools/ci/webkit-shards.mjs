/**
 * WebKit's four duration-balanced shards: `1` to `4`, or `--plan` for the whole assignment without starting a browser.
 *
 * Why this exists rather than Playwright's own `--shard`: Playwright splits by test count, and WebKit's specs differ by more than
 * a hundredfold (e2e/agent-sessions.spec.ts is 467 s, an e2e/unit spec is under a second), so a count-based quarter leaves one leg
 * carrying the slow specs. The measurement is `webkit-durations.json`, refreshed the way CONTRIBUTING.md describes.
 *
 * The fallback is deliberate: a plan that cannot be built — a durations file that is missing, unparseable or empty, an inventory
 * that comes back empty — runs the leg with Playwright's own `--shard=<n>/4` and says so in the log, because a tooling fault must
 * not fail a suite whose tests are fine. A plan that *is* built must cover every WebKit spec exactly once; `planShards` throws
 * otherwise and this falls back rather than run with a hole.
 */
import { runShardCli } from './shard-plan.mjs';

const SHARDS = 4;
const args = ['--project=webkit', '--workers=2', '--reporter=blob,list'];

runShardCli({
  browser: 'webkit',
  label: 'WebKit',
  shards: SHARDS,
  args,
  durations: new URL('./webkit-durations.json', import.meta.url),
  fileName: 'webkit-shards.mjs',
});
