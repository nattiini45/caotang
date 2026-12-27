#!/usr/bin/env node
/**
 * Runs the @perf Playwright scenarios (#396) against one built checkout of Caotang.
 *
 *   node perf/run.mjs --surface all --out .local/perf-results             # web + desktop, light profile
 *   node perf/run.mjs --surface web --app .local/ab/base --out .local/perf-results/base
 *   node perf/run.mjs --surface soak --profile nightly                   # the 30-minute soak
 *
 * --app names the checkout whose built web app (apps/desktop/dist) and desktop shell are measured; the harness,
 * fixture generator and Playwright config come from the current directory (the pull request's checkout). The fixture
 * is generated under .local/ (ignored by git) from tools/perf/make-fixture.ts --seed 395 and never committed. For the
 * web surface a small static server serves apps/desktop/dist on an ephemeral loopback port; nothing needs to be built
 * here beyond `pnpm build` (and, for desktop, `pnpm --filter @caotang/mcp-server build` plus
 * `pnpm --filter @caotang/desktop-shell build` and `install-electron`).
 */
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

function parseArgs(argv) {
  const parsed = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith('--')) throw new Error('unexpected argument ' + arg);
    const name = arg.slice(2);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) {
      parsed[name] = true;
    } else {
      parsed[name] = value;
      index += 1;
    }
  }
  return parsed;
}

function contentType(file) {
  const types = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
    '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff',
    '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf', '.wasm': 'application/wasm',
    '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8',
  };
  return types[extname(file).toLowerCase()] ?? 'application/octet-stream';
}

/** Serves a built static app on loopback with an ephemeral port; paths without an extension fall back to index.html. */
function startStaticServer(distDir) {
  const root = resolve(distDir);
  const server = createServer((request, response) => {
    try {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      let relative = decodeURIComponent(url.pathname);
      if (relative.endsWith('/')) relative += 'index.html';
      let file = resolve(root, '.' + sep + relative.replace(/^\/+/, ''));
      if (file !== root && !file.startsWith(root + sep)) {
        response.writeHead(403).end('forbidden');
        return;
      }
      if (!existsSync(file) || statSync(file).isDirectory()) {
        if (extname(relative) === '') file = join(root, 'index.html');
        else {
          response.writeHead(404).end('not found');
          return;
        }
      }
      response.writeHead(200, { 'Content-Type': contentType(file), 'Cache-Control': 'no-store' });
      createReadStream(file).pipe(response);
    } catch {
      response.writeHead(500).end('error');
    }
  });
  return new Promise((resolvePromise, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = address !== null && typeof address === 'object' ? address.port : 0;
      resolvePromise({ server, url: 'http://127.0.0.1:' + port });
    });
  });
}

const args = parseArgs(process.argv.slice(2));
// The harness runs from the checkout that holds it, whichever directory it was started in.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const surface = typeof args.surface === 'string' ? args.surface : 'all';
if (!['web', 'desktop', 'all', 'soak'].includes(surface)) {
  console.error('--surface must be web, desktop, all or soak');
  process.exit(2);
}
const appDir = resolve(root, typeof args.app === 'string' ? args.app : '.');
const outDir = resolve(root, typeof args.out === 'string' ? args.out : '.local/perf-results');
const fixtureDir = resolve(root, typeof args.fixture === 'string' ? args.fixture : '.local/perf-fixture-396');
const profile = typeof args.profile === 'string' ? args.profile : 'pr';
const summaryFile = fixtureDir + '.summary.json';
mkdirSync(outDir, { recursive: true });

let summary;
if (existsSync(join(fixtureDir, 'caotang.json')) && existsSync(summaryFile)) {
  summary = JSON.parse(readFileSync(summaryFile, 'utf8'));
} else {
  const generated = spawnSync(process.execPath, ['tools/perf/make-fixture.ts', '--out', fixtureDir, '--seed', '395', '--force'], { cwd: root, encoding: 'utf8' });
  if (generated.status !== 0) {
    console.error(generated.stderr || generated.stdout);
    process.exit(generated.status ?? 1);
  }
  const start = generated.stdout.indexOf('{');
  summary = JSON.parse(generated.stdout.slice(start));
  writeFileSync(summaryFile, JSON.stringify(summary, null, 2) + '\n', 'utf8');
}

let server = null;
let webUrl = '';
if (surface === 'web' || surface === 'all' || surface === 'soak') {
  const dist = join(appDir, 'apps', 'desktop', 'dist');
  if (!existsSync(join(dist, 'index.html'))) {
    console.error('No web build at ' + dist + '; run pnpm build in ' + appDir + ' first.');
    process.exit(2);
  }
  const started = await startStaticServer(dist);
  server = started.server;
  webUrl = started.url;
}

const env = {
  ...process.env,
  CAOTANG_PERF: '1',
  CAOTANG_E2E_NO_SERVER: '1',
  CAOTANG_PERF_OUT: outDir,
  CAOTANG_PERF_FIXTURE: fixtureDir,
  CAOTANG_PERF_SUMMARY: summaryFile,
  CAOTANG_PERF_APP_DIR: appDir,
  CAOTANG_PERF_PROFILE: profile,
  ...(webUrl === '' ? {} : { CAOTANG_PERF_WEB_URL: webUrl }),
  ...(surface === 'soak' ? { CAOTANG_PERF_SOAK: '1' } : {}),
};
const specs = surface === 'web' ? ['e2e/perf/web.spec.ts']
  : surface === 'desktop' ? ['e2e/perf/desktop.spec.ts']
  : surface === 'soak' ? ['e2e/perf/soak.spec.ts']
  : ['e2e/perf/web.spec.ts', 'e2e/perf/desktop.spec.ts'];
// Asynchronous on purpose: the static server lives in this process, so a blocking spawnSync would starve the browser of responses.
// Playwright's CLI runs under this Node binary directly (pnpm exec only when the CLI is missing), which avoids a shell on Windows.
const cli = resolve(root, 'node_modules', '@playwright', 'test', 'cli.js');
const playwrightArgs = ['test', '--project=perf', '--workers=1', ...specs];
const child = existsSync(cli)
  ? spawn(process.execPath, [cli, ...playwrightArgs], { cwd: root, env, stdio: 'inherit' })
  : spawn(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', ['exec', 'playwright', ...playwrightArgs], { cwd: root, env, stdio: 'inherit', shell: process.platform === 'win32' });
const exitCode = await new Promise((resolveExit) => {
  child.on('error', (error) => {
    console.error(error);
    resolveExit(1);
  });
  child.on('exit', (code, signal) => {
    if (signal !== null) console.error('Playwright was killed by signal ' + signal + '; reporting failure.');
    resolveExit(code ?? 1);
  });
});
if (server !== null) server.close();
process.exit(exitCode);
