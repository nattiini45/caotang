#!/usr/bin/env node
/** Command wrapper for the local eval modes: it parses public flags into env vars, then invokes the eval Vitest config. */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const mode = process.argv[2];
if (mode !== 'record' && mode !== 'bench') {
  console.error('usage: node tools/eval/run.mjs <record|bench> [flags]');
  process.exit(2);
}
const args = process.argv.slice(3);
const env = { ...process.env, CAOTANG_EVAL_MODE: mode };
for (let index = 0; index < args.length; index += 1) {
  const flag = args[index];
  const value = args[index + 1];
  if (!flag?.startsWith('--') || value === undefined || value.startsWith('--')) {
    console.error(`eval ${mode}: every flag needs a value; got ${flag ?? 'nothing'}`);
    process.exit(2);
  }
  env[`CAOTANG_EVAL_${flag.slice(2).replaceAll('-', '_').toUpperCase()}`] = value;
  index += 1;
}
const vitest = fileURLToPath(new URL('../../node_modules/vitest/vitest.mjs', import.meta.url));
const config = fileURLToPath(new URL('./vitest.eval.config.ts', import.meta.url));
const run = spawnSync(process.execPath, [vitest, 'run', '--config', config], {
  stdio: 'inherit',
  env,
});
process.exit(run.status ?? 1);
