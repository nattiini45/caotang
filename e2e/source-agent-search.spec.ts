/**
 * The pinned-source search end to end (sources-and-evidence.md §4.2): a passage discussed from the
 * reader pins its source, the scripted model discovers `source.search` and calls it, and the worker's
 * answer comes back with the exact page and span — no key, no network beyond the fake endpoint.
 */
import { expect, test } from '@playwright/test';

import { fakeEndpoint, useFakeEndpoint, type FakeRequest } from './endpoint.js';
import { askAndExpect, toolTurns } from './agent-run-support.js';
import { FIRST_LINE, importAndDiscuss, openShelf } from './source-shelf-flow.js';

const searchFirstLine = (answer: (request: FakeRequest) => string) =>
  toolTurns('search source passage', [() => ({ id: 'search', name: 'source.search', params: { query: 'first line' } })], answer);

test('a pinned source answers source.search through the retrieval worker', async ({ page }) => {
  await fakeEndpoint(page, searchFirstLine((request) => (request.tool.includes('"page":1') ? 'The passage is on page one of the pinned source.' : 'The search returned nothing I can use.')));
  await useFakeEndpoint(page);
  await importAndDiscuss(page, 'Source Agent Book');
  await expect(page.getByRole('combobox', { name: 'Intent' })).toBeFocused();
  await askAndExpect(page, 'Where does the study say this?', 'The passage is on page one of the pinned source.');
});

test('source.search without a pin is refused and the refusal reaches the model', async ({ page }) => {
  await fakeEndpoint(page, searchFirstLine((request) => (request.tool.includes('No source is pinned') ? 'The search was refused because nothing is pinned.' : 'The search went through.')));
  await useFakeEndpoint(page);
  await openShelf(page, 'Unpinned Search Book');
  await expect(page.locator('.source-text-layer')).toContainText(FIRST_LINE);

  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  await askAndExpect(page, 'Search the shelf.', 'The search was refused because nothing is pinned.');
});
