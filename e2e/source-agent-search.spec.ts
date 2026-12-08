/**
 * The pinned-source search end to end (sources-and-evidence.md §4.2): a passage discussed from the
 * reader pins its source, the scripted model discovers `source.search` and calls it, and the worker's
 * answer comes back with the exact page and span — no key, no network beyond the fake endpoint.
 */
import { expect, test } from '@playwright/test';

import { sourcePdfFixtureBytes } from '../apps/desktop/test/source-pdf/fixture.js';
import { fakeEndpoint, useFakeEndpoint } from './endpoint.js';
import { createProject } from './support.js';

const fixture = { name: 'study.pdf', mimeType: 'application/pdf', buffer: Buffer.from(sourcePdfFixtureBytes()) };

test('a pinned source answers source.search through the retrieval worker', async ({ page }) => {
  await fakeEndpoint(page, (request) => {
    if (request.tools === undefined) return 'Ready.';
    if (request.assistantTurns === 0) return { text: '', toolCalls: [{ id: 'discover', name: 'tool.search', arguments: '{"query":"search source passage"}' }] };
    if (request.assistantTurns === 1) return { text: '', toolCalls: [{ id: 'search', name: 'source.search', arguments: '{"query":"first line"}' }] };
    return { text: request.tool.includes('"page":1') ? 'The passage is on page one of the pinned source.' : 'The search returned nothing I can use.' };
  });
  await useFakeEndpoint(page);
  await createProject(page, 'Source Agent Book');

  await page.locator('#center-sources').click();
  await page.getByTestId('sources-file-input').locator('input[type="file"]').setInputFiles([fixture]);
  await expect(page.locator('.source-text-layer')).toContainText('The first line of the page.');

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
  const intent = page.getByRole('combobox', { name: 'Intent' });
  await expect(intent).toBeFocused();
  await intent.fill('Where does the study say this?');
  await page.getByRole('button', { name: 'Send', exact: true }).click();

  const panel = page.getByTestId('agent-panel');
  await expect(panel.locator('.agent-turn').last()).toContainText('The passage is on page one of the pinned source.', { timeout: 30000 });
  await expect(panel).toHaveAttribute('data-state', 'idle');
});

test('source.search without a pin is refused and the refusal reaches the model', async ({ page }) => {
  await fakeEndpoint(page, (request) => {
    if (request.tools === undefined) return 'Ready.';
    if (request.assistantTurns === 0) return { text: '', toolCalls: [{ id: 'discover', name: 'tool.search', arguments: '{"query":"search source passage"}' }] };
    if (request.assistantTurns === 1) return { text: '', toolCalls: [{ id: 'search', name: 'source.search', arguments: '{"query":"first line"}' }] };
    return { text: request.tool.includes('No source is pinned') ? 'The search was refused because nothing is pinned.' : 'The search went through.' };
  });
  await useFakeEndpoint(page);
  await createProject(page, 'Unpinned Search Book');

  await page.locator('#center-sources').click();
  await page.getByTestId('sources-file-input').locator('input[type="file"]').setInputFiles([fixture]);
  await expect(page.locator('.source-text-layer')).toContainText('The first line of the page.');

  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  const intent = page.getByRole('combobox', { name: 'Intent' });
  await intent.fill('Search the shelf.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();

  const panel = page.getByTestId('agent-panel');
  await expect(panel.locator('.agent-turn').last()).toContainText('The search was refused because nothing is pinned.', { timeout: 30000 });
  await expect(panel).toHaveAttribute('data-state', 'idle');
});
