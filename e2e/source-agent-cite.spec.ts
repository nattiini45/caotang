/**
 * The pinned-source citation end to end (sources-and-evidence.md §5.1): a passage discussed from the
 * reader pins its source, the scripted model reads the page and then cites a span of it, and the answer
 * comes back with the citation's record — no key, no network beyond the fake endpoint. A citation of a
 * passage the turn never read is refused with the corrective read named, and the refusal reaches the model.
 */
import { expect, test, type Page } from '@playwright/test';

import { sourcePdfFixtureBytes } from '../apps/desktop/test/source-pdf/fixture.js';
import { fakeEndpoint, useFakeEndpoint } from './endpoint.js';
import { createProject } from './support.js';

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

async function importAndDiscuss(page: Page, title: string): Promise<void> {
  await createProject(page, title);
  await page.locator('#center-sources').click();
  await page.getByTestId('sources-file-input').locator('input[type="file"]').setInputFiles([fixture]);
  await expect(page.locator('.source-text-layer')).toContainText('The first line of the page.');
  await discussPassage(page);
}

test('a pinned source answers source.cite with a verified citation of a passage the turn read', async ({ page }) => {
  test.setTimeout(60000);
  await fakeEndpoint(page, (request) => {
    const sourceId = /Source id: (s_[A-Za-z0-9_-]+)\./.exec(`${request.system}\n${request.user}`)?.[1] ?? '*';
    if (request.tools === undefined) return 'Ready.';
    if (request.assistantTurns === 0) return { text: '', toolCalls: [{ id: 'discover', name: 'tool.search', arguments: '{"query":"cite source passage"}' }] };
    if (request.assistantTurns === 1) return { text: '', toolCalls: [{ id: 'read', name: 'source.read', arguments: JSON.stringify({ sourceId, from: 1, to: 1 }) }] };
    if (request.assistantTurns === 2) return { text: '', toolCalls: [{ id: 'cite', name: 'source.cite', arguments: JSON.stringify({ sourceId, page: 1, start: 0, end: 28, quote: 'first line' }) }] };
    if (request.tool.includes('"c_1"') && request.tool.includes('first line')) return { text: 'The citation came back verified as c_1.' };
    return { text: 'The citation did not come back.' };
  });
  await useFakeEndpoint(page);
  await importAndDiscuss(page, 'Source Cite Book');

  const intent = page.getByRole('combobox', { name: 'Intent' });
  await intent.fill('Cite the first line.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();

  const panel = page.getByTestId('agent-panel');
  await expect(panel.locator('.agent-turn').last()).toContainText('The citation came back verified as c_1.', { timeout: 30000 });
  await expect(panel).toHaveAttribute('data-state', 'idle');
});

test('source.cite of a passage the turn never read is refused and the refusal reaches the model', async ({ page }) => {
  test.setTimeout(60000);
  await fakeEndpoint(page, (request) => {
    const sourceId = /Source id: (s_[A-Za-z0-9_-]+)\./.exec(`${request.system}\n${request.user}`)?.[1] ?? '*';
    if (request.tools === undefined) return 'Ready.';
    if (request.assistantTurns === 0) return { text: '', toolCalls: [{ id: 'discover', name: 'tool.search', arguments: '{"query":"cite source passage"}' }] };
    if (request.assistantTurns === 1) return { text: '', toolCalls: [{ id: 'cite', name: 'source.cite', arguments: JSON.stringify({ sourceId, page: 1, start: 0, end: 28, quote: 'first line' }) }] };
    if (request.tool.includes('was not read at those lines')) return { text: 'The citation was refused because the page was never read.' };
    return { text: 'The citation went through.' };
  });
  await useFakeEndpoint(page);
  await importAndDiscuss(page, 'Unread Cite Book');

  const intent = page.getByRole('combobox', { name: 'Intent' });
  await intent.fill('Cite the first line.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();

  const panel = page.getByTestId('agent-panel');
  await expect(panel.locator('.agent-turn').last()).toContainText('The citation was refused because the page was never read.', { timeout: 30000 });
  await expect(panel).toHaveAttribute('data-state', 'idle');
});
