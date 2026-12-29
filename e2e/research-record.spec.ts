/**
 * The research record end to end (sources-and-evidence.md §6): save an answer from a turn with its citations and reopen its
 * passage after a restart; open, cite, resolve and supersede a gap with the link shown both ways; and *Continue from here*,
 * which seeds a follow-up without a provider request and leaves the old answer as no evidence — the new turn cannot cite
 * its passage without reading it.
 */
import { expect, test, type Page } from '@playwright/test';

import { agent } from './agent-page.js';
import type { FakeReply, FakeRequest } from './endpoint.js';
import { answerWith, askAndExpect, countedEndpoint, toolTurns } from './agent-run-support.js';
import { FIRST_LINE, importAndDiscuss, sourceIdIn } from './source-shelf-flow.js';
import { reopenProject } from './support.js';

const read = (request: FakeRequest) => ({ id: 'read', name: 'source.read', params: { sourceId: sourceIdIn(request), from: 1, to: 1 } });
const cite = (request: FakeRequest) => ({ id: 'cite', name: 'source.cite', params: { sourceId: sourceIdIn(request), page: 1, start: 0, end: 28, quote: 'first line' } });

const citedAnswer = toolTurns('cite source passage', [read, cite], (request) => (request.tool.includes('"c_1"') ? 'The first line matters c_1 because it opens the study.' : 'No citation.'));

const SEED = 'Continue from this record: what is still open, and what would settle it?';

/** A record body far taller than the shelf: two hundred paragraphs, inside the 20,000-character bound. */
const LONG_BODY = Array.from({ length: 200 }, (_, index) => `Line ${index} of a long open question about the survey instrument.`).join('\n\n');

const lastTurn = (page: Page) => page.getByTestId('agent-panel').locator('.agent-turn').last();
const pane = (page: Page) => page.getByTestId('research-record-pane');

async function saveAnswer(page: Page, title: string): Promise<void> {
  const turn = lastTurn(page);
  await turn.getByTestId('save-answer-record').click();
  await turn.getByRole('textbox', { name: 'Record title' }).fill(title);
  await turn.getByTestId('save-answer-form').getByRole('button', { name: 'Save record' }).click();
  await expect(turn.getByTestId('saved-record')).toContainText(title);
}

test('an answer saved from a turn keeps its citations, and each opens its passage after a restart', async ({ page }) => {
  test.setTimeout(120000);
  await answerWith(page, citedAnswer);
  await importAndDiscuss(page, 'Research Record Book');
  await askAndExpect(page, 'Cite the first line.', 'The first line matters');
  await saveAnswer(page, 'First line answer');

  // The saved turn opens its record in the Sources view; the record's body carries the chip and its citation strip.
  await lastTurn(page).getByTestId('open-saved-record').click();
  const record = pane(page);
  await expect(record.getByTestId('record-title')).toHaveText('First line answer');
  const detail = record.getByTestId('record-detail');
  await expect(detail.locator('.citation-chip').first()).toHaveText('[1]');
  await expect(detail.locator('.citation-strip')).toContainText('A Study');
  await detail.locator('.citation-strip-row').first().click();
  await expect(page.locator('.source-text-layer')).toContainText(FIRST_LINE, { timeout: 15000 });

  // The record and its citation survive a restart, and the citation still opens its passage.
  await reopenProject(page, 'Research Record Book');
  await page.locator('#center-sources').click();
  await expect(pane(page).getByTestId('record-title')).toHaveText('First line answer');
  const reopened = pane(page).getByTestId('record-detail');
  await expect(reopened.locator('.citation-strip')).toContainText('A Study');
  await reopened.locator('.citation-strip-row').first().click();
  await expect(page.locator('.source-text-layer')).toContainText(FIRST_LINE, { timeout: 15000 });
});

test('a gap is opened, cited and resolved, and a superseded record links both ways', async ({ page }) => {
  test.setTimeout(120000);
  await answerWith(page, citedAnswer);
  await importAndDiscuss(page, 'Research Gap Book');
  await askAndExpect(page, 'Cite the first line.', 'The first line matters');
  await saveAnswer(page, 'Cohort answer');
  await lastTurn(page).getByTestId('open-saved-record').click();
  const record = pane(page);
  await expect(record.getByTestId('record-title')).toHaveText('Cohort answer');

  // A gap opened while the answer is selected cites the answer's citations by default.
  await record.getByTestId('new-gap').click();
  await record.getByRole('textbox', { name: 'Open question' }).fill('Which instrument?');
  await record.getByRole('textbox', { name: 'What is still open' }).fill('Which survey instrument was used for the 2021 wave?');
  await record.getByTestId('save-gap').click();
  await expect(record.getByTestId('record-title')).toHaveText('Which instrument?');
  const detail = record.getByTestId('record-detail');
  await expect(detail.locator('.citation-strip')).toContainText('A Study');

  await record.getByTestId('gap-status-resolved').click();
  await expect(detail).toContainText('Resolved');

  // The answer supersedes the gap: the gap names the answer, and the answer shows the gap it supersedes.
  await record.getByRole('combobox', { name: 'Superseded by' }).click();
  await page.getByRole('option', { name: 'Cohort answer' }).click();
  await expect(record.getByTestId('superseded-by-link')).toContainText('Cohort answer');
  await record.getByTestId('superseded-by-link').click();
  await expect(record.getByTestId('record-title')).toHaveText('Cohort answer');
  await expect(record.getByTestId('supersedes')).toContainText('Which instrument?');

  // The supersession links cross the kind filter: the gap under Gaps opens the answer, and the answer under Answers
  // opens the gap again, instead of each staying on a record its own filter showed.
  await record.getByRole('combobox', { name: 'Filter records' }).click();
  await page.getByRole('option', { name: 'Gaps' }).click();
  await record.locator('.research-record-row', { hasText: 'Which instrument?' }).click();
  await expect(record.getByTestId('record-title')).toHaveText('Which instrument?');
  await record.getByTestId('superseded-by-link').click();
  await expect(record.getByTestId('record-title')).toHaveText('Cohort answer');
  await record.getByRole('combobox', { name: 'Filter records' }).click();
  await page.getByRole('option', { name: 'Answers' }).click();
  await record.locator('.research-record-row', { hasText: 'Cohort answer' }).click();
  await expect(record.getByTestId('record-title')).toHaveText('Cohort answer');
  await record.getByTestId('supersedes').getByRole('button', { name: 'Which instrument?' }).click();
  await expect(record.getByTestId('record-title')).toHaveText('Which instrument?');

  // A gap is never listed as a finding: the Findings list holds findings alone, and the answer's own back-link is
  // in the detail pane, not the list.
  await record.getByRole('combobox', { name: 'Filter records' }).click();
  await page.getByRole('option', { name: 'Findings' }).click();
  const list = record.locator('.research-record-list');
  await expect(list).not.toContainText('Which instrument?');
  await expect(list).toContainText('No records of this kind.');
});

test('a record taller than a wide shelf keeps the reader usable and its own actions reachable', async ({ page }) => {
  test.setTimeout(120000);
  await answerWith(page, citedAnswer);
  await importAndDiscuss(page, 'Long Record Book');
  await askAndExpect(page, 'Cite the first line.', 'The first line matters');
  await saveAnswer(page, 'Cohort answer');

  // A window wide enough for the shelf to stay above the 880px breakpoint: the record pane is a row under the reader.
  await page.setViewportSize({ width: 1600, height: 900 });
  await lastTurn(page).getByTestId('open-saved-record').click();
  const record = pane(page);
  await expect(record.getByTestId('record-title')).toHaveText('Cohort answer');

  const measure = () => page.evaluate(() => Object.fromEntries(['.source-shelf-body', '.source-reader-pane', '.research-record-pane'].map((selector) => {
    const box = document.querySelector(selector)?.getBoundingClientRect();
    return [selector, box?.height ?? 0];
  })));
  // A pane with nothing to show takes only the height it needs: the filter that lists no record leaves the reader the rest.
  await record.getByRole('combobox', { name: 'Filter records' }).click();
  await page.getByRole('option', { name: 'Findings' }).click();
  await expect(record.getByTestId('record-detail')).toContainText('Choose a record to read it.');
  const shortHeights = await measure();
  await record.getByRole('combobox', { name: 'Filter records' }).click();
  await page.getByRole('option', { name: 'All records' }).click();
  await expect(record.getByTestId('record-title')).toHaveText('Cohort answer');

  // A gap whose body is far taller than the shelf (§6.3): the pane may take its own row, never the reader's.
  await record.getByTestId('new-gap').click();
  await record.getByRole('textbox', { name: 'Open question' }).fill('Which instrument?');
  await record.getByRole('textbox', { name: 'What is still open' }).fill(LONG_BODY);
  await record.getByTestId('save-gap').click();
  await expect(record.getByTestId('record-title')).toHaveText('Which instrument?');

  const heights = await measure();
  expect(heights['.source-reader-pane'] ?? 0).toBeGreaterThan((heights['.source-shelf-body'] ?? 0) * 0.5);
  // The long record grows its row to the cap, and only then does the reader give up that height.
  expect(heights['.research-record-pane'] ?? 0).toBeGreaterThan(shortHeights['.research-record-pane'] ?? 0);
  expect(shortHeights['.source-reader-pane'] ?? 0).toBeGreaterThan(heights['.source-reader-pane'] ?? 0);
  // The pane scrolls inside its own row, so the actions under a long body are still reachable.
  const overflow = await record.evaluate((node) => ({ scrollHeight: node.scrollHeight, clientHeight: node.clientHeight }));
  expect(overflow.scrollHeight).toBeGreaterThan(overflow.clientHeight);

  await record.getByTestId('continue-from-record').click();
  await expect(page.getByRole('combobox', { name: 'Intent' })).toHaveValue(SEED);
});

test('Continue from here prepares the next turn without sending, and the old answer cannot be cited without reading', async ({ page }) => {
  test.setTimeout(150000);
  // The second turn first tries to cite the old answer's passage without reading it: the citation must be refused as
  // unread in this turn; only after source.read does a fresh citation come back.
  const continueTurn: FakeReply = (request) => {
    if (request.tools === undefined) return 'Ready.';
    if (request.tool === '') return { text: '', toolCalls: [{ id: 'discover', name: 'tool.search', arguments: JSON.stringify({ query: 'cite source passage' }) }] };
    const refused = request.tool.includes('was not read at those lines');
    const cited = request.tool.includes('"c_1"');
    const readDone = request.tool.includes('"spans"');
    if (!refused && !cited) return { text: '', toolCalls: [{ id: 'cite-without-read', name: 'source.cite', arguments: JSON.stringify(cite(request).params) }] };
    if (refused && !readDone) return { text: '', toolCalls: [{ id: 'read', name: 'source.read', arguments: JSON.stringify(read(request).params) }] };
    if (!cited) return { text: '', toolCalls: [{ id: 'cite-after-read', name: 'source.cite', arguments: JSON.stringify(cite(request).params) }] };
    return { text: 'The old answer was not evidence; after reading the page the passage is cited c_1.' };
  };
  const requests = await countedEndpoint(page, (request) => (request.user.includes('Continue from this record') ? continueTurn(request) : citedAnswer(request)));
  await importAndDiscuss(page, 'Continue Book');
  await askAndExpect(page, 'Cite the first line.', 'The first line matters');
  await saveAnswer(page, 'First line answer');
  const turnsBefore = await page.getByTestId('agent-panel').locator('.agent-turn').count();
  const before = requests();

  await lastTurn(page).getByTestId('open-saved-record').click();
  await expect(pane(page).getByTestId('record-title')).toHaveText('First line answer');
  await pane(page).getByTestId('continue-from-record').click();

  // Nothing is sent: the intent box holds the seeded follow-up, the record is an attached excerpt and its source is pinned.
  const intent = page.getByRole('combobox', { name: 'Intent' });
  await expect(intent).toHaveValue(SEED);
  await expect(intent).toBeFocused();
  const attached = page.getByRole('list', { name: 'Attached passages for the next request' });
  await expect(attached).toContainText('Attached record');
  await expect(attached).toContainText('First line answer');
  const choices = page.getByRole('list', { name: 'Context choices for the next request' });
  await expect(choices).toContainText('Pinned');
  await expect(choices).toContainText('A Study');
  expect(requests()).toBe(before);
  await expect(page.getByTestId('agent-panel').locator('.agent-turn')).toHaveCount(turnsBefore);

  // The writer sends the seeded follow-up: the citation without a read is refused, and a fresh read cites the passage.
  await agent(page).send(SEED);
  const next = lastTurn(page);
  await expect(next).toContainText('The old answer was not evidence; after reading the page the passage is cited', { timeout: 30000 });
  await expect(page.getByTestId('agent-panel')).toHaveAttribute('data-state', 'idle');
  await expect(next.getByTestId('citation-chip-c_1')).toHaveText('[1]');
  expect(requests()).toBeGreaterThan(before);
});
