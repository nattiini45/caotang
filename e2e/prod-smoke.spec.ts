import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { textZip } from '../packages/import-read/test/zip-fixtures.js';
import { sourcePdfFixtureBytes } from '../apps/desktop/test/source-pdf/fixture.js';
import type { SourcePdfHost } from '../apps/desktop/src/source-pdf/host.js';
import { NO_PIN } from './classic-pin.js';
import { createGoalScene } from './goal-scene-flow.js';
import { searchWhileTyping } from './text-search-flow.js';
import { scanStartupCancellation } from './harness-worker-flow.js';
import { fakeEndpoint, planThenAnswer, useFakeEndpoint } from './endpoint.js';
import { binderTitle, createProject, firstChapter, waitForSaved, chooseInterfaceLanguage, showInkSource } from './support.js';

/**
 * The production build, smoke-tested. This spec runs only in the `production-preview` project (playwright.config.ts), against
 * `vite preview` of a fresh build on its own port. The dev-only checks elsewhere in the suite (the test hook, the MCP fixture)
 * are gated out of the build, so this spec asserts what a writer sees: the first screen opens, the settings open, a project
 * compiles, and nothing the built app does on the way logs an error, fails to load, or is refused by the Content-Security-Policy
 * the build carries in its index.html. It also checks what the first download leaves out: Settings, the media views and the MCP SDK are
 * chunks that load when they are first used (lazy-view.tsx, lazy-wire.ts), from `assets/` under the build's base, with the policy on.
 */

/** The policy apps/desktop/index.html declares. The build must carry it unchanged: no nonce, nothing relaxed. */
const POLICY =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self' data:; connect-src *; worker-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'none'";

test('cold local passage search leaves typing responsive under the production CSP', async ({ page, context }) => {
  await searchWhileTyping(page, context);
});

test('a CPU scan stays cancellable without blocking typing under the production CSP', async ({ page, context }) => {
  await scanStartupCancellation(page, context, 'classic');
});

/** A 1×1 PNG, so the cover goes through the image paths (an object URL for the preview, the bytes into the EPUB). */
const COVER_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

declare global {
  interface Window {
    __cspViolations?: string[];
  }
}

/**
 * Errors the page reports on its way: console errors, uncaught exceptions, same-origin responses that failed, and every
 * `securitypolicyviolation` event. The event listener is installed before any of the page's own scripts run, so a refusal
 * during start-up is caught too.
 */
async function watchForProblems(page: Page): Promise<string[]> {
  const problems: string[] = [];
  await page.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener('securitypolicyviolation', (event) => {
      window.__cspViolations?.push(`${event.effectiveDirective} refused ${event.blockedURI || '(inline)'} at ${event.sourceFile}:${event.lineNumber}`);
    });
  });
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(`console error: ${message.text()}`);
  });
  page.on('pageerror', (error) => {
    problems.push(`uncaught: ${error.message}`);
  });
  page.on('response', (response) => {
    if (response.status() >= 400 && response.url().startsWith(new URL(response.url()).origin)) {
      problems.push(`HTTP ${response.status()} for ${new URL(response.url()).pathname}`);
    }
  });
  return problems;
}

/** The names of the JS chunks the page has requested so far, as the build names them (`Settings-<hash>.js` is `Settings`). */
function watchChunks(page: Page): () => string[] {
  const names: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    const file = path.slice(path.lastIndexOf('/') + 1);
    if (path.includes('/assets/') && file.endsWith('.js')) names.push(file.replace(/-[A-Za-z0-9_-]{8}\.js$/, '')); // the content hash is 8 characters and may itself hold a dash
  });
  return () => [...names];
}

/** The `securitypolicyviolation` events the page has seen so far. */
async function violations(page: Page): Promise<string[]> {
  return page.evaluate(() => window.__cspViolations ?? ['the violation listener was not installed']);
}

test('a source PDF extracts in the built lazy Worker under the production CSP', async ({ page }) => {
  const problems = await watchForProblems(page);
  await page.goto('/');
  const assets = resolve(process.cwd(), 'apps/desktop/dist/assets');
  // The extraction's pure logic is its own chunk beside the host's, and the directory order does not say which one a
  // prefix match meets first: the host chunk is the one whose module carries the host, so every candidate is tried.
  const candidates = readdirSync(assets).filter((file) => /^source-pdf-[\w-]+\.js$/.test(file) && !file.includes('worker'));
  expect(candidates.length, 'the built source PDF host chunk').toBeGreaterThan(0);
  const worker = page.waitForEvent('worker', (created) => /\/assets\/source-pdf\.worker-[\w-]+\.js$/.test(new URL(created.url()).pathname));
  const result = await page.evaluate(async ({ paths, data }) => {
    let exported: { SourcePdfHost: new () => SourcePdfHost } | undefined;
    for (const path of paths) {
      const module = await import(path);
      exported = Object.values(module).find((value) => typeof value === 'object' && value !== null && 'SourcePdfHost' in value) as { SourcePdfHost: new () => SourcePdfHost } | undefined;
      if (exported !== undefined) break;
    }
    if (exported === undefined) throw new Error('The built source PDF host chunk exports no host.');
    const host = new exported.SourcePdfHost();
    try {
      const extracted = await host.extract(new Uint8Array(data));
      return { scan: extracted.scan, metadata: extracted.metadata, lines: extracted.projection.pages?.[0]?.lines };
    } finally {
      host.dispose();
    }
  }, { paths: candidates.map((file) => `/assets/${file}`), data: [...sourcePdfFixtureBytes()] });
  await worker;
  expect(result).toEqual({
    scan: false,
    metadata: { title: 'A Study', authors: ['Jane Doe', 'John Roe'], year: 2020 },
    lines: ['The first line of the page.', 'The second, with a hy-', 'phenated break.'],
  });
  expect(problems).toEqual([]);
  expect(await violations(page)).toEqual([]);
});

test('a web-page zip imports in a lazy same-origin Worker under the production CSP', async ({ page }) => {
  const problems = await watchForProblems(page);
  const chunks = watchChunks(page);
  await createProject(page, 'Production HTML Import');
  expect(chunks()).not.toContain('reader.worker');
  const started = page.waitForEvent('worker', (worker) => /\/assets\/reader\.worker-[\w-]+\.js$/.test(new URL(worker.url()).pathname));
  await page.locator('input[type="file"][aria-label="HTML file"]').setInputFiles({
    name: 'production.zip',
    mimeType: 'application/zip',
    buffer: Buffer.from(textZip({
      'page.html': '<html><head><title>Production</title></head><body>' +
        '<h1>Chapter One</h1><p>The ferry came at noon.</p>' +
        '<h1>Chapter Two</h1><p>The letter arrived on a Tuesday.</p></body></html>',
    })),
  });
  const worker = await started;
  expect(new URL(worker.url()).origin).toBe(new URL(page.url()).origin);
  const dialog = page.getByRole('dialog', { name: 'Import “production.zip”' });
  await expect(dialog).toHaveAttribute('data-state', 'ready');
  await expect(dialog.getByRole('tree', { name: 'Binder (proposed)' })).toContainText('Chapter Two');
  await dialog.getByRole('button', { name: 'Import 2 chapters' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Imported 2 documents in 2 folders from production.zip.', { exact: true })).toBeVisible();
  await waitForSaved(page);
  expect(await violations(page)).toEqual([]);
  expect(problems).toEqual([]);
});

test('the goal form and its saved no-turn result work under the production CSP', async ({ page }) => {
  const problems = await watchForProblems(page);
  await createGoalScene(page, 'Goal Preview Book', 'classic', true);
  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  await page.getByRole('combobox', { name: 'Intent', exact: true }).fill('Keep the ordinary draft.');
  await page.getByRole('button', { name: 'Goal', exact: true }).click();
  await page.getByRole('textbox', { name: 'Goal intent', exact: true }).fill('Keep every synopsis filled.');
  await page.getByRole('checkbox', { name: 'Every synopsis is filled', exact: true }).check();
  await page.getByRole('checkbox', { name: 'Add an independent review', exact: true }).check();
  await page.getByRole('textbox', { name: 'Review criterion', exact: true }).fill('The synopsis names the departure.');
  await page.getByRole('spinbutton', { name: 'Model-call limit', exact: true }).fill('0');
  await page.getByRole('button', { name: 'Start the goal', exact: true }).click();
  const progress = page.getByRole('region', { name: /^Goal progress:/ });
  await expect(progress).toHaveAttribute('data-status', 'passed');
  await expect(progress).toContainText('Completed iterations: 0 of 10');
  await expect(page.getByTestId('goal-independent-review')).toContainText('Review unavailable');
  await expect(page.getByTestId('goal-independent-review')).toContainText('No changed, readable passages were available');
  await expect(page.getByTestId('goal-independent-review')).not.toContainText('Iteration 0');
  await expect(progress.getByRole('cell', { name: /Passed/ })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Intent', exact: true })).toHaveValue('Keep the ordinary draft.');
  expect(problems).toEqual([]);
  expect(await violations(page)).toEqual([]);
});

/** Compiles the manuscript in the given format and returns the downloaded file's name. */
async function compile(page: Page, format: RegExp): Promise<string> {
  await page.getByRole('button', { name: 'Compile…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Export' });
  await dialog.getByRole('radio', { name: format }).check();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    dialog.getByRole('button', { name: 'Compile', exact: true }).click(),
  ]);
  await expect(dialog).toHaveCount(0);
  return download.suggestedFilename();
}

test('the built app opens on the projects screen with no console errors and no failed requests', async ({ page }) => {
  const problems = await watchForProblems(page);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Caotang', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'No projects here yet' })).toBeVisible();
  expect(problems).toEqual([]);
  expect(await violations(page)).toEqual([]);
});

/**
 * The transform witness in the production build, and the pseudo catalogues' absence from it.
 *
 * `Settings` is the one string I3 converts with a Lingui macro (`components/Home.tsx`). It is rendered
 * from the compiled `en` catalogue that the entry imports, so seeing the English text proves the Vite
 * transform ran and the catalogue is present. This build has no URL switch: `?pseudo=1` is a negative
 * probe, and a production build must ignore it, request no pseudo chunk and carry no pseudo text.
 * The asset scan is the output half of that contract; the unit tests prove the loader's half.
 */
test('the built app renders the transform witness in English, and a `?pseudo=1` URL fetches no pseudo catalogue in the build', async ({ page }) => {
  const problems = await watchForProblems(page);
  const chunks = watchChunks(page);
  await page.goto('/?pseudo=1');
  await expect(page.getByRole('button', { name: 'Settings', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'No projects here yet' })).toBeVisible();
  expect(chunks().filter((name) => name.toLowerCase().includes('pseudo'))).toEqual([]);
  expect(problems).toEqual([]);
  expect(await violations(page)).toEqual([]);

  // The build's output, not just its behaviour: no pseudo catalogue file, and neither pseudo rendering
  // of the witness (the accented padded one, with the RTL override marks) is in any shipped script.
  const assets = resolve(process.cwd(), 'apps/desktop/dist/assets');
  const files = readdirSync(assets);
  expect(files.filter((file) => file.toLowerCase().includes('pseudo'))).toEqual([]);
  const pseudoLtr = '⟦ẍŚēţţĩńĝśẍ⟧';
  const pseudoRtl = '⟦ẍẍ\u202ESǝʇʇıuƃs\u202Cẍẍ⟧';
  const offenders = files
    .filter((file) => file.endsWith('.js'))
    .filter((file) => {
      const text = readFileSync(join(assets, file), 'utf8');
      return text.includes(pseudoLtr) || text.includes(pseudoRtl);
    });
  expect(offenders, 'no shipped script carries a pseudo catalogue entry').toEqual([]);
});

test('the built app lazy-loads German under its policy and restores the saved choice after a reload', async ({ page }) => {
  const problems = await watchForProblems(page);
  const chunks = watchChunks(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.getByTestId('settings');
  await settings.getByRole('button', { name: 'Appearance', exact: true }).click();
  await chooseInterfaceLanguage(page, settings, 'de');
  await expect(settings.locator('input[name="interface-language"][value="de"]')).toBeChecked();
  await expect(settings.locator('h2')).toHaveText('Einstellungen');
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await expect(settings).toContainText('Maschinell erstellte Übersetzung; nicht muttersprachlich geprüft');
  await expect(settings.getByRole('link', { name: 'Benutzerhandbuch lesen', exact: true })).toHaveAttribute(
    'href',
    'https://github.com/nattiini45/caotang/blob/main/docs/i18n/de/USER-GUIDE.md#einstellungen',
  );
  expect(chunks()).toContain('messages');
  expect(problems).toEqual([]);
  expect(await violations(page)).toEqual([]);

  await page.reload();
  await page.getByRole('button', { name: 'Einstellungen', exact: true }).click();
  await expect(page.getByTestId('settings').locator('h2')).toHaveText('Einstellungen');
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  expect(problems).toEqual([]);
  expect(await violations(page)).toEqual([]);
});

test('a failed production German download changes nothing and choosing Deutsch again retries it', async ({ page }) => {
  // The aborted download is a console error by design, so only the policy-violation listener this installs is read here.
  await watchForProblems(page);
  await page.goto('/');
  const catalogueRequest = /\/assets\/.*messages.*\.js(?:\?.*)?$/;
  let aborted = 0;
  await page.route(catalogueRequest, (route) => {
    aborted += 1;
    return route.abort('failed');
  });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.getByTestId('settings');
  await settings.getByRole('button', { name: 'Appearance', exact: true }).click();
  const german = settings.locator('input[name="interface-language"][value="de"]');
  const system = settings.locator('input[name="interface-language"][value="system"]');
  const notice =
    'The interface language could not be loaded, so nothing changed. Check your connection and choose the language again.';
  // Opening Settings warms the German catalogue (#721): its aborted request comes before each click's own.
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    await german.click();
    await expect.poll(() => aborted).toBe(attempt + 1);
    await expect(settings.getByRole('alert')).toHaveText(notice);
    await expect(system).toBeChecked();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  }
  await page.unroute(catalogueRequest);
  await german.click();
  await expect(german).toBeChecked();
  await expect(settings.locator('h2')).toHaveText('Einstellungen');
  await expect(settings.getByRole('alert')).toHaveCount(0);
  expect(await violations(page)).toEqual([]);
});

test('a failed production recovery download can be retried without reloading the project', async ({ page }) => {
  test.setTimeout(90_000);
  await watchForProblems(page);
  await fakeEndpoint(page, planThenAnswer({ steps: [
    { tool: 'notes.append', params: { doc: 'Opening', text: 'A note after retry.' }, expect: 'The note is added' },
    { tool: 'notes.append', params: { doc: 'Opening', text: 'A second note after retry.' }, expect: 'The second note is added' },
  ] }));
  await useFakeEndpoint(page);
  await createProject(page, 'Recovery Download Retry');
  await page.getByRole('button', { name: 'Create Chapter 1' }).click();
  await page.getByRole('toolbar', { name: 'Binder actions' }).getByRole('button', { name: 'New document' }).click();
  await page.getByRole('textbox', { name: 'Rename Untitled' }).fill('Opening');
  await page.keyboard.press('Enter');
  await waitForSaved(page);
  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  const urls: string[] = [];
  const recoveryRequest = /\/assets\/run-recovery-[\w-]+\.js(?:\?.*)?$/;
  await page.route(recoveryRequest, (route) => {
    urls.push(route.request().url());
    return route.abort('failed');
  });
  const intent = page.getByRole('combobox', { name: 'Intent' });
  const send = page.getByRole('button', { name: 'Send', exact: true });
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    await intent.fill('Add a note to Opening.');
    await send.click();
    const plan = page.locator('[data-testid="plan-card"].is-live');
    await plan.getByRole('button', { name: 'Approve plan', exact: true }).click();
    await expect.poll(() => urls.length).toBe(attempt);
    await expect(page.getByText(/The run’s restore point could not be saved/).last()).toBeVisible();
    await expect(page.getByTestId('checkpoint')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
  }
  expect(new Set(urls).size).toBe(3);
  await page.unroute(recoveryRequest);
  await intent.fill('Add a note to Opening.');
  await send.click();
  await page.locator('[data-testid="plan-card"].is-live').getByRole('button', { name: 'Approve plan', exact: true }).click();
  await expect(page.getByTestId('checkpoint')).toBeVisible();
  await waitForSaved(page);
  expect(await violations(page)).toEqual([]);
});

test.describe('the interface', () => {
  test.use({ storageState: NO_PIN });

  test('the built app starts a new writer in Modern, its stylesheet a chunk of its own under the policy, and Classic fetches none', async ({ page }) => {
    const problems = await watchForProblems(page);
    const sheets: string[] = [];
    page.on('request', (request) => {
      const name = new URL(request.url()).pathname.split('/').pop() ?? '';
      if (name.endsWith('.css')) sheets.push(name.replace(/-[\w-]{8}\.css$/, ''));
    });
    // A fresh profile is a new writer, who starts in Modern (app/interface.ts, #313): Modern's sheet is the `modern-shell` chunk's.
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'No projects here yet' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.dataset['shell'])).toBe('modern');
    expect(sheets).toContain('modern-shell');

    // Classic, once chosen, fetches none of it.
    await page.evaluate(() => localStorage.setItem('caotang.interface', 'classic'));
    sheets.length = 0;
    await page.reload();
    await expect(page.getByRole('heading', { name: 'No projects here yet' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.dataset['shell'])).toBe('classic');
    expect(sheets).not.toContain('modern-shell');
    expect(problems).toEqual([]);
    expect(await violations(page)).toEqual([]);
  });
});

test('the built app carries its Content-Security-Policy, unchanged', async ({ page }) => {
  await page.goto('/');
  const policy = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
  expect(policy?.replace(/\s+/g, ' ').trim()).toBe(POLICY);
});

test('the built app opens Settings, and the MCP & tools section is in the build', async ({ page }) => {
  const problems = await watchForProblems(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.getByTestId('settings');
  await settings.getByRole('button', { name: 'MCP & tools' }).click();
  await expect(settings.getByRole('heading', { name: 'MCP & tools' })).toBeVisible();
  expect(problems).toEqual([]);
  expect(await violations(page)).toEqual([]);
});

test('the built app writes a scene, sets a cover, and compiles Word and EPUB with nothing refused by its policy', async ({ page }) => {
  test.setTimeout(90_000);
  const problems = await watchForProblems(page);
  await createProject(page, 'The Lighthouse Keeper');
  await page.getByRole('button', { name: 'Create Chapter 1' }).click();
  await page.getByRole('toolbar', { name: 'Binder actions' }).getByRole('button', { name: 'New document' }).click();
  await page.getByRole('textbox', { name: 'Rename Untitled' }).fill('The Landing');
  await page.keyboard.press('Enter');
  await page.getByRole('textbox', { name: 'Document text' }).fill('The boat came in with the tide. Nobody was on it.');
  await waitForSaved(page);

  await page.getByRole('button', { name: 'The Lighthouse Keeper' }).click();
  const panel = page.getByRole('dialog', { name: 'Project' });
  await panel.getByLabel('Cover image file').setInputFiles({ name: 'cover.png', mimeType: 'image/png', buffer: COVER_PNG });
  await expect(page.getByRole('status').filter({ hasText: 'The cover is set' })).toBeVisible();
  await panel.getByRole('button', { name: 'Done' }).click();
  await expect(panel).toHaveCount(0);
  await waitForSaved(page);

  expect(await compile(page, /^Word \(\.docx\)/)).toMatch(/\.docx$/);
  expect(await compile(page, /^EPUB \(\.epub\)/)).toMatch(/\.epub$/);

  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  await expect(page.getByTestId('agent-provider')).toHaveText(/^Provider: \u2068?Demo \(no key\)\u2069?$/);

  expect(problems).toEqual([]);
  expect(await violations(page)).toEqual([]);
});

test('the first load leaves out Settings, the MCP SDK and the table import, and a project with no MCP server never fetches the SDK', async ({ page }) => {
  const problems = await watchForProblems(page);
  const chunks = watchChunks(page);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'No projects here yet' })).toBeVisible();
  expect(chunks()).not.toContain('Settings');
  expect(chunks()).not.toContain('wire');
  expect(chunks()).not.toContain('table-source');

  // Settings loads when it is opened; the MCP section is in it, and showing it contacts nothing and loads no SDK.
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.getByTestId('settings');
  await settings.getByRole('button', { name: 'MCP & tools' }).click();
  await expect(settings.getByRole('heading', { name: 'MCP & tools' })).toBeVisible();
  expect(chunks()).toContain('Settings');
  await settings.getByRole('button', { name: 'Close' }).click();

  // Writing in a project, with no server configured, does not fetch it either.
  await createProject(page, 'No Servers');
  await page.getByRole('button', { name: 'Create Chapter 1' }).click();
  await waitForSaved(page);
  expect(chunks()).not.toContain('wire');
  expect(problems).toEqual([]);
  expect(await violations(page)).toEqual([]);
});

test('the agent harness and the exporter are fetched when first used, not with the project', async ({ page }) => {
  test.setTimeout(90_000);
  const problems = await watchForProblems(page);
  const chunks = watchChunks(page);
  await createProject(page, 'Lazy Heavy');
  await page.getByRole('button', { name: 'Create Chapter 1' }).click();
  await page.getByRole('toolbar', { name: 'Binder actions' }).getByRole('button', { name: 'New document' }).click();
  await page.getByRole('textbox', { name: 'Rename Untitled' }).fill('The Landing');
  await page.keyboard.press('Enter');
  await page.getByRole('textbox', { name: 'Document text' }).fill('The boat came in with the tide.');
  await waitForSaved(page);
  // The editor, the binder and the rails are up and a scene is saved; the tool registry, the provider gateway's agent loop and the exporter are not.
  expect(chunks()).not.toContain('lazy-harness');
  expect(chunks()).not.toContain('exporter');

  expect(await compile(page, /^Word \(\.docx\)/)).toMatch(/\.docx$/);
  expect(chunks()).toContain('exporter');
  expect(chunks()).not.toContain('lazy-harness');

  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  const field = page.getByRole('combobox', { name: 'Intent' });
  await expect(field).toBeEnabled();
  await field.fill('Check for continuity problems');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(chunks).toContain('lazy-harness');
  expect(problems).toEqual([]);
  expect(await violations(page)).toEqual([]);
});

test('connecting a server loads the MCP SDK from the build, under the policy', async ({ page }) => {
  await watchForProblems(page);
  const chunks = watchChunks(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.getByTestId('settings');
  await settings.getByRole('button', { name: 'MCP & tools' }).click();
  await settings.getByTestId('mcp-master').check();
  const form = settings.getByRole('form', { name: 'Add a server' });
  await form.getByLabel('Name').fill('Local tools');
  await form.getByLabel('Server address (https://…, or http://localhost…)').fill('http://127.0.0.1:5997/mcp');
  await form.getByRole('button', { name: 'Add server' }).click();
  await expect(settings.getByText(/Added “\u2068?Local tools\u2069?”/)).toBeVisible();
  expect(chunks()).not.toContain('wire');

  // The address is a closed port: the connection is refused, and the card says so. The SDK chunk was fetched to try it.
  const local = settings.locator('[data-server="Local tools"]');
  await local.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(local).toHaveAttribute('data-state', 'failed', { timeout: 20_000 });
  await expect(local.getByRole('alert')).toHaveText('The server did not answer. Check the address above, then choose Connect to try again.');
  await expect(local.getByTestId('mcp-detail')).toHaveCount(0);
  expect(chunks()).toContain('wire');
  expect(await violations(page)).toEqual([]);
});

test('the shared XML reader is a chunk of its own, fetched when a Final Draft file is imported, under the policy (#268)', async ({ page }) => {
  const problems = await watchForProblems(page);
  const chunks = watchChunks(page);
  await createProject(page, 'Night Watch');
  expect(chunks()).not.toContain('xml');

  // UTF-16 with a byte-order mark, as some Windows tools save Final Draft files: the reader decodes it as XML says.
  const fdx = '<?xml version="1.0" encoding="UTF-16"?><FinalDraft><Content><Paragraph Type="Scene Heading"><Text>INT. CAFÉ - NIGHT</Text></Paragraph><Paragraph Type="Action"><Text>Rain.</Text></Paragraph></Content></FinalDraft>';
  await page.locator('input[type="file"][aria-label="Script file"]').setInputFiles({
    name: 'night.fdx',
    mimeType: 'application/xml',
    buffer: Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(fdx, 'utf16le')]),
  });
  // The decoded file is shown in the Final Draft report first (#264); nothing is written until Import is chosen.
  const preview = page.getByRole('dialog', { name: 'Import “night.fdx”' });
  await expect(preview).toBeVisible();
  await preview.getByRole('button', { name: 'Import 1 scene' }).click();
  await expect(page.getByText(/Imported 1 document in 1 folder from .*night\.fdx/)).toBeVisible();
  expect(chunks()).toContain('xml');
  expect(problems).toEqual([]);
  expect(await violations(page)).toEqual([]);
});

test('the Ink compiler is a chunk of its own: a project with no dialogue never fetches it, and one with a dialogue container loads it when it opens', async ({ page }) => {
  const problems = await watchForProblems(page);
  const chunks = watchChunks(page);
  await createProject(page, 'Branching Tale');
  await page.getByRole('button', { name: 'Create Chapter 1' }).click();
  await waitForSaved(page);
  expect(chunks()).not.toContain('ink-full');

  // A dialogue container loads it, from the build, under the policy, and the view then compiles the Ink.
  await binderTitle(page, await firstChapter(page)).click({ button: 'right' });
  await page.getByRole('menu', { name: 'Actions for Chapter 1' }).getByRole('menuitem', { name: 'New dialogue here' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('region', { name: 'Dialogue: Untitled dialogue' })).toBeVisible();
  expect(chunks()).toContain('ink-full');
  await showInkSource(page);
  await page.getByRole('textbox', { name: 'Ink source' }).fill('=== start ===\nAlice: Hello.\n* [Leave] -> END\n');
  await expect(page.getByRole('button', { name: /^start:/ })).toBeVisible();
  await waitForSaved(page);

  // Opening the project again fetches it before any container is chosen: the open waits for it.
  const reopened = watchChunks(page);
  await page.reload();
  await page.getByRole('listitem').filter({ hasText: 'Branching Tale' }).getByRole('button', { name: 'Open' }).click();
  await expect(page.getByRole('tree', { name: 'Binder' })).toBeVisible();
  expect(reopened()).toContain('ink-full');
  expect(problems).toEqual([]);
  expect(await violations(page)).toEqual([]);
});

test('the comic page and its notes load only when a comic opens, under the policy', async ({ page }) => {
  const problems = await watchForProblems(page);
  const chunks = watchChunks(page);
  await createProject(page, 'Comic Room');
  expect(chunks()).not.toContain('ComicPageView');
  const chapter = await firstChapter(page);
  await binderTitle(page, chapter).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'New comic here', exact: true }).click();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Expand Untitled comic' }).click();
  await binderTitle(page, 'Page 1').click();
  await page.getByRole('radio', { name: 'Editor', exact: true }).click();
  const note = page.locator('.comic-panel-empty').first();
  await expect(note).toHaveText('This panel is empty. Drop, paste or choose a picture to add art.');
  await expect(note).toHaveCSS('display', 'grid');
  expect(chunks()).toContain('ComicPageView');
  expect(problems).toEqual([]);
  expect(await violations(page)).toEqual([]);
});

test('Settings that cannot be fetched say so with a way out, and the page stays usable', async ({ page }) => {
  await page.route('**/assets/Settings-*.js', (route) => route.abort());
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const failure = page.getByRole('alert').filter({ hasText: 'Settings could not be loaded' });
  await expect(failure).toBeVisible();
  await expect(failure.getByRole('button', { name: 'Try again' })).toBeVisible();
  await expect(failure.getByRole('button', { name: 'Reload' })).toBeVisible();
  await failure.getByRole('button', { name: 'Close' }).click();
  await expect(failure).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'No projects here yet' })).toBeVisible();

  // With the network back, Reload fetches the page afresh and Settings open.
  await page.unroute('**/assets/Settings-*.js');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Try again' }).click();
  const settings = page.getByTestId('settings');
  const still = page.getByRole('alert').filter({ hasText: 'Settings still could not be loaded' });
  await expect(settings.or(still)).toBeVisible();
  if (await still.isVisible()) {
    await still.getByRole('button', { name: 'Reload' }).click();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
  }
  await expect(settings).toBeVisible();
});

test('the built app compiles a Hindi screenplay PDF: fontkit 2.0.4 and the Devanagari font load under the policy, with no eval and nothing refused', async ({ page }) => {
  test.setTimeout(90_000);
  const problems = await watchForProblems(page);
  const fonts: string[] = [];
  page.on('request', (request) => {
    const name = new URL(request.url()).pathname.split('/').pop() ?? '';
    if (/\.ttf$/i.test(name)) fonts.push(name.replace(/-[\w-]{8}(?=\.ttf)/, ''));
  });
  await createProject(page, 'Hindi Room');
  const parent = await firstChapter(page);
  await binderTitle(page, parent).click({ button: 'right' });
  await page.getByRole('menu', { name: `Actions for ${parent}` }).getByRole('menuitem', { name: 'New screenplay scene here' }).click();
  await page.keyboard.press('Escape');
  await page.getByRole('radio', { name: 'Source', exact: true }).click();
  await page.getByRole('textbox', { name: 'Fountain source' }).fill('INT. घर - NIGHT\n\nराम हिन्दी में क्षत्रिय श्रीमान् की बात करता है।\n\n@राम\nमैं हिन्दी बोलता हूँ।\n');
  await waitForSaved(page);

  await binderTitle(page, 'Untitled scene').click();
  await page.getByRole('button', { name: 'Compile…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Export' });
  await dialog.getByRole('radio', { name: /^Only “Untitled scene”/ }).check();
  await dialog.getByRole('radio', { name: /^Screenplay PDF \(\.pdf\)/ }).check();
  const [download] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: 'Compile', exact: true }).click()]);
  const pdf = readFileSync(await download.path(), 'latin1');

  expect(pdf).toMatch(/\/BaseFont \/[A-Z]{6}\+NotoSansDevanagari-Regular/);
  expect(pdf).toContain('/ActualText <FEFF0939093F0928094D09260940>');
  expect([...new Set(fonts)]).toEqual(['NotoSansDevanagari-Regular.ttf']);
  expect(problems).toEqual([]);
  expect(await violations(page)).toEqual([]);
});
