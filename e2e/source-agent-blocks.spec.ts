/**
 * The pinned-source tools over a block projection end to end (sources-and-evidence.md §4.2, §5.1): a plain-text
 * source's positions are its blocks, the scripted model lists, reads, searches and cites them by their block
 * address, and the citation chip opens the block reader at the passage — no key, no network beyond the fake endpoint.
 */
import { expect, test, type Page } from '@playwright/test';

import { fakeEndpoint, useFakeEndpoint } from './endpoint.js';
import { createProject } from './support.js';

const TEXT = 'The harbour tide turned at dawn.\n\nMara counted the boats in winter.\n\nA quiet paragraph about rigging.\n';
const fixture = { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from(TEXT, 'utf8') };

async function importAndDiscuss(page: Page, title: string): Promise<void> {
  await createProject(page, title);
  await page.locator('#center-sources').click();
  await page.getByTestId('sources-file-input').locator('input[type="file"]').setInputFiles([fixture]);
  await expect(page.locator('.source-block-list')).toContainText('The harbour tide turned at dawn.');
  await page.locator('.source-block-list p', { hasText: 'harbour tide' }).evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = globalThis.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  await page.locator('.source-block-list').evaluate((node) => node.focus());
  await page.keyboard.press('Shift+F10');
  await page.getByRole('menuitem', { name: 'Discuss selection' }).click();
}

test('a pinned text source answers the read tools and source.cite by block, and the chip opens the passage', async ({ page }) => {
  test.setTimeout(90000);
  await fakeEndpoint(page, (request) => {
    const sourceId = /Source id: (s_[A-Za-z0-9_-]+)\./.exec(`${request.system}\n${request.user}`)?.[1] ?? '*';
    if (request.tools === undefined) return 'Ready.';
    if (request.assistantTurns === 0) return { text: '', toolCalls: [{ id: 'discover', name: 'tool.search', arguments: '{"query":"read source"}' }] };
    if (request.assistantTurns === 1) return { text: '', toolCalls: [{ id: 'list', name: 'source.list', arguments: JSON.stringify({ sourceId }) }] };
    if (request.assistantTurns === 2) return { text: '', toolCalls: [{ id: 'read', name: 'source.read', arguments: JSON.stringify({ sourceId, from: 1, to: 1 }) }] };
    if (request.assistantTurns === 3) return { text: '', toolCalls: [{ id: 'search', name: 'source.search', arguments: JSON.stringify({ sourceId, query: 'harbour' }) }] };
    if (request.assistantTurns === 4) return { text: '', toolCalls: [{ id: 'cite', name: 'source.cite', arguments: JSON.stringify({ sourceId, block: 'b_1', start: 4, end: 16, quote: 'harbour tide' }) }] };
    if (request.tool.includes('"c_1"')) return { text: 'The citation came back verified as c_1. [c_1]' };
    return { text: 'The citation did not come back.' };
  });
  await useFakeEndpoint(page);
  await importAndDiscuss(page, 'Block Reads Book');

  const intent = page.getByRole('combobox', { name: 'Intent' });
  await intent.fill('Cite the harbour line.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();

  const panel = page.getByTestId('agent-panel');
  await expect(panel.locator('.agent-turn').last()).toContainText('The citation came back verified as', { timeout: 30000 });
  await expect(panel).toHaveAttribute('data-state', 'idle');

  // The chip opens the shelf's block reader at the cited passage (§5.2).
  await panel.getByRole('button', { name: /Citation 1/ }).first().click();
  await expect(page.locator('.source-block-list')).toContainText('The harbour tide turned at dawn.', { timeout: 15000 });
});
