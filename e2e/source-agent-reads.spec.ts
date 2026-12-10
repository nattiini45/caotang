/**
 * The pinned-source reads end to end (sources-and-evidence.md §4.2): a passage discussed from the
 * reader pins its source, the scripted model discovers `source.list` and `source.read`, and the
 * answers come back with the page map and the page's exact text — no key, no network beyond the fake endpoint.
 * A turn that pins nothing is refused, and the refusal reaches the model.
 */
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

import { fakeEndpoint, useFakeEndpoint } from './endpoint.js';
import { askAndExpect, toolTurns } from './agent-run-support.js';
import { FIRST_LINE, importAndDiscuss, openShelf, sourceIdIn } from './source-shelf-flow.js';
import { projectIdOf } from './support.js';

const STORE_URL = `/@fs/${fileURLToPath(new URL('../packages/store/src/index.ts', import.meta.url)).replaceAll('\\', '/').replace(/^\/+/, '')}`;

test('a pinned source answers source.list and source.read with its pages', async ({ page }) => {
  test.setTimeout(60000);
  await fakeEndpoint(page, toolTurns('read source page', [
    (request) => ({ id: 'list', name: 'source.list', params: { sourceId: sourceIdIn(request) } }),
    (request) => ({ id: 'read', name: 'source.read', params: { sourceId: sourceIdIn(request), from: 1, to: 1 } }),
  ], (request) => (request.tool.includes(FIRST_LINE) ? 'The read returned the first page of the pinned source.' : 'The read returned nothing I can use.')));
  await useFakeEndpoint(page);
  await importAndDiscuss(page, 'Source Reads Book');
  await askAndExpect(page, 'Read the first page.', 'The read returned the first page of the pinned source.');
});

test('source.read without a pin is refused and the refusal reaches the model', async ({ page }) => {
  test.setTimeout(60000);
  let capturedId = '*';
  await fakeEndpoint(page, toolTurns('read source page', [
    () => ({ id: 'read', name: 'source.read', params: { sourceId: capturedId, from: 1, to: 1 } }),
  ], (request) => (request.tool.includes('not pinned') ? 'The read was refused because nothing is pinned.' : 'The read went through.')));
  await useFakeEndpoint(page);
  await openShelf(page, 'Unpinned Read Book');
  await expect(page.locator('.source-text-layer')).toContainText(FIRST_LINE);
  const projectId = await projectIdOf(page);
  capturedId = projectId === null ? '*' : await page.evaluate(async ({ url, projectId }) => {
    const store = await import(/* @vite-ignore */ url);
    const runtime = await store.openRuntimeStore(indexedDB);
    try {
      const state = await store.readProjectState(runtime, projectId);
      return state.sources?.sources[0]?.id ?? '*';
    } finally { runtime.close(); }
  }, { url: STORE_URL, projectId });

  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  await askAndExpect(page, 'Read the shelf.', 'The read was refused because nothing is pinned.');
});
