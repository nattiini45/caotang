/**
 * The pinned-source reads end to end (sources-and-evidence.md §4.2): a passage discussed from the
 * reader pins its source, the scripted model discovers `source.list` and `source.read`, and the
 * answers come back with the page map and the page's exact text — no key, no network beyond the fake endpoint.
 * A turn that pins nothing is refused, and the refusal reaches the model.
 */
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';

import { sourcePdfFixtureBytes } from '../apps/desktop/test/source-pdf/fixture.js';
import { fakeEndpoint, useFakeEndpoint } from './endpoint.js';
import { createProject } from './support.js';

const STORE_URL = `/@fs/${fileURLToPath(new URL('../packages/store/src/index.ts', import.meta.url)).replaceAll('\\', '/').replace(/^\/+/, '')}`;

const fixture = { name: 'study.pdf', mimeType: 'application/pdf', buffer: Buffer.from(sourcePdfFixtureBytes()) };

async function discussPassage(page: Page): Promise<void> {
  await page.locator('.source-text-layer span').first().evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = globalThis.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  await page.locator('.source-text-layer').evaluate((node) => node.focus());
  await page.keyboard.press('Shift+F10');
  await page.getByRole('menuitem', { name: 'Discuss selection' }).click();
}

test('a pinned source answers source.list and source.read with its pages', async ({ page }) => {
  test.setTimeout(60000);
  // The pin envelope in the assembled context names the source's id (§4.1); the model reads it from there.
  await fakeEndpoint(page, (request) => {
    const sourceId = /Source id: (s_[A-Za-z0-9_-]+)\./.exec(`${request.system}\n${request.user}`)?.[1] ?? '*';
    if (request.tools === undefined) return 'Ready.';
    if (request.assistantTurns === 0) return { text: '', toolCalls: [{ id: 'discover', name: 'tool.search', arguments: '{"query":"read source page"}' }] };
    if (request.assistantTurns === 1) return { text: '', toolCalls: [{ id: 'list', name: 'source.list', arguments: JSON.stringify({ sourceId }) }] };
    if (request.assistantTurns === 2) return { text: '', toolCalls: [{ id: 'read', name: 'source.read', arguments: JSON.stringify({ sourceId, from: 1, to: 1 }) }] };
    if (request.tool.includes('The first line of the page.')) return { text: 'The read returned the first page of the pinned source.' };
    return { text: 'The read returned nothing I can use.' };
  });
  await useFakeEndpoint(page);
  await createProject(page, 'Source Reads Book');

  await page.locator('#center-sources').click();
  await page.getByTestId('sources-file-input').locator('input[type="file"]').setInputFiles([fixture]);
  await expect(page.locator('.source-text-layer')).toContainText('The first line of the page.');
  await discussPassage(page);

  const intent = page.getByRole('combobox', { name: 'Intent' });
  await intent.fill('Read the first page.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();

  const panel = page.getByTestId('agent-panel');
  await expect(panel.locator('.agent-turn').last()).toContainText('The read returned the first page of the pinned source.', { timeout: 30000 });
  await expect(panel).toHaveAttribute('data-state', 'idle');
});

test('source.read without a pin is refused and the refusal reaches the model', async ({ page }) => {
  test.setTimeout(60000);
  let capturedId = '*';
  await fakeEndpoint(page, (request) => {
    if (request.tools === undefined) return 'Ready.';
    if (request.assistantTurns === 0) return { text: '', toolCalls: [{ id: 'discover', name: 'tool.search', arguments: '{"query":"read source page"}' }] };
    if (request.assistantTurns === 1) return { text: '', toolCalls: [{ id: 'read', name: 'source.read', arguments: JSON.stringify({ sourceId: capturedId, from: 1, to: 1 }) }] };
    return { text: request.tool.includes('not pinned') || request.tool.includes('is not pinned') ? 'The read was refused because nothing is pinned.' : 'The read went through.' };
  });
  await useFakeEndpoint(page);
  await createProject(page, 'Unpinned Read Book');

  await page.locator('#center-sources').click();
  await page.getByTestId('sources-file-input').locator('input[type="file"]').setInputFiles([fixture]);
  await expect(page.locator('.source-text-layer')).toContainText('The first line of the page.');
  capturedId = await page.evaluate(async ({ url }) => {
    const projectId = (globalThis as unknown as { __caotang?: { projectId(): string | null } }).__caotang?.projectId();
    if (projectId === undefined || projectId === null) return '*';
    const store = await import(/* @vite-ignore */ url);
    const runtime = await store.openRuntimeStore(indexedDB);
    try {
      const state = await store.readProjectState(runtime, projectId);
      return state.sources?.sources[0]?.id ?? '*';
    } finally { runtime.close(); }
  }, { url: STORE_URL });

  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  const intent = page.getByRole('combobox', { name: 'Intent' });
  await intent.fill('Read the shelf.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();

  const panel = page.getByTestId('agent-panel');
  await expect(panel.locator('.agent-turn').last()).toContainText('The read was refused because nothing is pinned.', { timeout: 30000 });
  await expect(panel).toHaveAttribute('data-state', 'idle');
});
