/**
 * The Sources shelf and PDF reader (sources-and-evidence.md §2.7, §13 slice 1): a PDF comes in through the file control, the shelf
 * lists it, and the reader paints its page with a selectable text layer. The extraction and import stay inside the browser session.
 */

import { expect, test, type Page } from '@playwright/test';

import { CHAPTERS, countProviderPosts, FIRST_LINE, LONG, openShelf, pageMenu, SCAN, selectPassage, shelfInput, STUDY, TWO_PAGES } from './source-shelf-flow.js';
import { sourceEpubFixtureBytes } from '../apps/desktop/test/source-epub/fixture.js';
import { countOf, createProject } from './support.js';
import { storedZip } from './zip-entries.js';

const sources = (page: Page) => page.getByRole('listbox', { name: 'Sources' });
const annotations = (page: Page) => page.getByRole('list', { name: 'Annotations', exact: true });
const attached = (page: Page) => page.getByRole('list', { name: 'Attached passages for the next request' });
const readerTools = (page: Page) => page.locator('.source-reader-tools');
const textLayer = (page: Page) => page.locator('.source-text-layer');
const SEED = 'What does this passage say, and what supports it? Cite the original passages.';

test('the shelf imports a PDF, lists it, paints its page and finds its text', async ({ page }) => {
  await openShelf(page, 'Source Book', []);
  await expect(page.getByRole('heading', { name: 'Nothing on the shelf yet.' })).toBeVisible();

  await shelfInput(page).setInputFiles([STUDY]);
  await expect(sources(page)).toContainText('A Study');
  await expect(sources(page)).toContainText('Jane Doe · John Roe · 2020');
  await expect(sources(page)).toContainText('1 page');

  const canvas = page.locator('.source-page canvas');
  await expect(canvas).toBeVisible();
  await expect.poll(async () => canvas.evaluate((node) => (node as HTMLCanvasElement).width)).toBeGreaterThan(100);
  await expect(textLayer(page)).toContainText(FIRST_LINE);
  await expect.poll(() => countOf(page, 'source.import')).toBe(1);

  await page.getByLabel('Find in source').fill('hyphenated');
  await expect(readerTools(page)).toContainText('1 page');
  await page.getByLabel('Find in source').press('Enter');
  await expect(readerTools(page)).toContainText('Page 1 of 1');
});

test('the same PDF is already on the shelf and the shelf filter uses title, author and year words', async ({ page }) => {
  await openShelf(page, 'Source Search Book');
  await expect(sources(page)).toContainText('A Study');

  await shelfInput(page).setInputFiles([{ ...STUDY, name: 'copy.pdf' }]);
  await expect(sources(page).getByRole('option')).toHaveCount(1);
  await expect(page.locator('.status-line')).toContainText('1 file was already on the shelf.');

  await page.getByLabel('Search sources').fill('jane 2020');
  await expect(sources(page)).toContainText('A Study');
  await page.getByLabel('Search sources').fill('missing');
  await expect(page.getByRole('heading', { name: 'No sources match.' })).toBeVisible();
});

test('the inspector edits source details through undoable commands', async ({ page }) => {
  await openShelf(page, 'Source Inspector Book');
  await expect(sources(page)).toContainText('A Study');

  const inspector = page.locator('.source-inspector');
  await expect(inspector.getByRole('heading', { name: 'Source details' })).toBeVisible();
  const yearInput = inspector.getByLabel('Year');
  const saveDetails = inspector.getByRole('button', { name: 'Save details' });
  const yearIsInvalid = () => yearInput.evaluate((node) => !(node as HTMLInputElement).checkValidity());
  await yearInput.fill('not a year');
  await saveDetails.click();
  await expect(yearInput).toBeFocused();
  await expect.poll(yearIsInvalid).toBe(true);
  await expect(inspector).toContainText('Use a whole year from 1 to 2200, or leave Year empty.');
  await yearInput.fill('2201');
  await saveDetails.click();
  await expect(yearInput).toBeFocused();
  await expect.poll(yearIsInvalid).toBe(true);

  await inspector.getByLabel('Title').fill('A Study Renamed');
  await inspector.getByLabel('Authors').fill('Jane Doe, John Roe, Ana Example');
  await yearInput.fill('2021');
  await inspector.getByLabel('Bibliography key').fill('doe2021');
  await inspector.getByLabel('Tags', { exact: true }).fill('method, evidence');
  await saveDetails.click();

  await expect(sources(page)).toContainText('A Study Renamed');
  await expect(sources(page)).toContainText('Jane Doe · John Roe · Ana Example · 2021');
  await expect(page.locator('.source-reader-head')).toContainText('A Study Renamed');
  await expect.poll(() => countOf(page, 'source.rename')).toBe(1);
  await expect.poll(() => countOf(page, 'source.setMeta')).toBe(1);

  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(sources(page)).toContainText('Jane Doe · John Roe · 2020');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(sources(page)).toContainText('A Study');
});

test('the inspector and narrow shelf layout stay inside their space', async ({ page }) => {
  await openShelf(page, 'Source Layout Book');
  await expect(sources(page)).toContainText('A Study');
  const desktopOverflow = await page.locator('.source-inspector').evaluate((node) => node.scrollWidth - node.clientWidth);
  expect(desktopOverflow).toBeLessThanOrEqual(1);

  await openShelf(page, 'Source Narrow Book', []);
  await page.setViewportSize({ width: 692, height: 720 });
  const emptyListHeight = await page.locator('.source-list-pane').evaluate((node) => node.getBoundingClientRect().height);
  expect(emptyListHeight).toBeGreaterThan(100);
  await expect(page.locator('.source-reader-empty')).toBeHidden();
  await shelfInput(page).setInputFiles([STUDY]);
  await expect(sources(page)).toContainText('A Study');
  const heights = await page.evaluate(() => Object.fromEntries(['.source-list-pane', '.source-reader-pane', '.source-inspector'].map((selector) => {
    const box = document.querySelector(selector)?.getBoundingClientRect();
    return [selector, box?.height ?? 0];
  })));
  expect(heights['.source-list-pane']).toBeGreaterThan(100);
  expect(heights['.source-reader-pane']).toBeGreaterThan(300);
  expect(heights['.source-inspector']).toBeGreaterThan(100);
  await expect(page.locator('.source-inspector').getByRole('button', { name: 'Save details' })).toBeVisible();
});

test('a scan keeps its page visible and says why search and highlight are unavailable', async ({ page }) => {
  await openShelf(page, 'Source Scan Book', [SCAN]);
  await expect(sources(page)).toContainText('A Scanned Study');
  await expect(page.locator('.source-limitation')).toContainText('cannot search it or quote it');
  await expect(page.locator('.source-page canvas')).toBeVisible();
  await expect(page.getByLabel('Find in source')).toBeDisabled();
  const highlight = page.getByRole('button', { name: 'Highlight' }).first();
  await expect(highlight).toHaveAttribute('aria-disabled', 'true');
  const describedBy = await highlight.getAttribute('aria-describedby');
  expect(describedBy).toBeTruthy();
  await expect(page.locator(`[id="${describedBy}"]`)).toContainText('cannot search it or quote it');
  await highlight.focus();
  await expect(highlight).toBeFocused();
  await page.keyboard.press('Enter');
  expect(await countOf(page, 'source.annotate')).toBe(0);
});

test('a scan offers re-extraction and reports when no text is found', async ({ page }) => {
  await openShelf(page, 'Source Scan Retext Book', [SCAN]);
  await expect(sources(page)).toContainText('A Scanned Study');
  const retext = page.getByRole('button', { name: 'Re-extract text' });
  await expect(retext).toBeVisible();
  await retext.click();
  await expect(page.locator('.status-line')).toContainText('found no text, so nothing changed');
  expect(await countOf(page, 'source.retext')).toBe(0);
});

test('a selected passage becomes a highlighted note that returns to its page', async ({ page }) => {
  await openShelf(page, 'Source Annotation Book');
  await expect(textLayer(page)).toContainText(FIRST_LINE);

  await selectPassage(page);
  await expect(page.getByRole('button', { name: 'Highlight' })).toBeEnabled();
  await pageMenu(page, 'Highlight');
  await expect(annotations(page)).toContainText(FIRST_LINE);

  await annotations(page).getByRole('button', { name: 'Note' }).click();
  await page.getByLabel('Annotation note').fill('Check this against the chapter.');
  await page.getByRole('button', { name: 'Save note' }).click();
  await expect(annotations(page)).toContainText('Check this against the chapter.');
  await expect(sources(page)).toContainText('1 annotation');

  await page.getByRole('combobox', { name: 'Filter sources' }).click();
  await page.getByRole('option', { name: 'No annotations' }).click();
  await expect(page.getByRole('heading', { name: 'No sources match.' })).toBeVisible();
  await page.getByRole('combobox', { name: 'Filter sources' }).click();
  await page.getByRole('option', { name: 'All sources' }).click();
  await expect(sources(page)).toContainText('1 annotation');

  await annotations(page).getByRole('button', { name: 'Delete' }).click();
  await expect(page.locator('.source-annotations')).toContainText('No annotations yet.');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(annotations(page)).toContainText(FIRST_LINE);
  await expect(annotations(page)).toContainText('Check this against the chapter.');
});

test('an annotation discusses its stored passage with nothing sent', async ({ page }) => {
  const providerPosts = await countProviderPosts(page);
  await openShelf(page, 'Discuss Annotation Book');
  await expect(textLayer(page)).toContainText(FIRST_LINE);

  await selectPassage(page);
  await pageMenu(page, 'Highlight');
  await expect(annotations(page)).toContainText(FIRST_LINE);

  // The stored quote is what the gesture attaches — no selection in the page is needed.
  await textLayer(page).evaluate(() => globalThis.getSelection()?.removeAllRanges());
  await annotations(page).getByRole('button', { name: 'Discuss this passage' }).click();

  await expect(page.getByRole('combobox', { name: 'Intent' })).toHaveValue(SEED);
  const chip = attached(page);
  await expect(chip).toContainText('A Study');
  await expect(chip).toContainText('page 1');
  const choices = page.getByRole('list', { name: 'Context choices for the next request' });
  await expect(choices).toContainText('Pinned');
  await expect(choices).toContainText('A Study');
  await expect(page.locator('.agent-turn')).toHaveCount(0);

  // The inspector's own annotation list offers the same gesture on the stored quote.
  await chip.getByRole('button').first().click();
  await expect(attached(page)).toHaveCount(0);
  await page.locator('.source-inspector-annotations').getByRole('button', { name: 'Discuss this passage' }).click();
  await expect(attached(page)).toContainText('A Study');
  await expect(page.locator('.agent-turn')).toHaveCount(0);
  expect(providerPosts()).toBe(0);
});

test('a repeated word is highlighted at the selected line, not guessed from the first match', async ({ page }) => {
  await openShelf(page, 'Repeated Source Passage Book');
  await expect(textLayer(page)).toContainText('The second, with a hy-');

  await selectPassage(page, { span: 1, start: 0, end: 3 });
  await page.getByRole('button', { name: 'Highlight' }).click();
  await expect(annotations(page)).toContainText('The');
  await expect(page.locator('.source-highlight-layer span')).toHaveCount(1);

  const target = await page.locator('.source-text-layer span').nth(1).boundingBox();
  const painted = await page.locator('.source-highlight-layer span').boundingBox();
  expect(target).not.toBeNull();
  expect(painted).not.toBeNull();
  expect(Math.abs((painted?.y ?? 0) - (target?.y ?? 1))).toBeLessThan(4);
});

test('a selection across extracted lines keeps the line break space in its anchor', async ({ page }) => {
  await openShelf(page, 'Source Line Selection Book');
  await expect(textLayer(page)).toContainText('phenated break.');

  await selectPassage(page, { span: 0, start: 0, endSpan: 1, end: 3 });
  await page.getByRole('button', { name: 'Highlight' }).click();
  await expect(annotations(page)).toContainText('The first line of the page. The');
});

test('the inspector lists annotations and returns to their passage', async ({ page }) => {
  await openShelf(page, 'Source Inspector Annotation Book', [TWO_PAGES]);
  await expect(textLayer(page)).toContainText('Shared passage on every page.');
  await selectPassage(page);
  await page.getByRole('button', { name: 'Highlight' }).click();
  await expect(annotations(page)).toContainText('Shared passage on every page.');

  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await expect(readerTools(page)).toContainText('Page 2 of 2');
  const inspectorAnnotations = page.locator('.source-inspector').getByRole('list', { name: 'Source annotations' });
  await expect(inspectorAnnotations).toContainText('Shared passage on every page.');
  await inspectorAnnotations.getByRole('button', { name: 'Go to passage' }).click();
  await expect(readerTools(page)).toContainText('Page 1 of 2');
});

test('find in all sources lists matching passages and opens one in its reader', async ({ page }) => {
  await openShelf(page, 'Source Shelf Search Book', [STUDY, TWO_PAGES]);
  await expect(sources(page)).toContainText('A Study');

  await page.getByLabel('Find in all sources').fill('shared passage');
  await page.keyboard.press('Enter');
  const results = page.getByRole('listbox', { name: 'Passages in all sources' });
  await expect(results).toContainText('Shared passage on every page.');
  await expect(results).toContainText('Page 1');
  await results.getByRole('option').first().click();
  await expect(readerTools(page)).toContainText('Page 1 of 2');
  await expect(textLayer(page)).toContainText('Shared passage on every page.');

  await sources(page).getByRole('option', { name: /A Study/ }).click();
  await expect(readerTools(page)).toContainText('Page 1 of 1');
  await results.getByRole('option').first().click();
  await expect(readerTools(page)).toContainText('Page 1 of 2');

  await page.getByLabel('Find in all sources').fill('nothing like this is anywhere');
  await page.keyboard.press('Enter');
  await expect(page.locator('.source-shelf-view')).toContainText('No passage matches.');
});

test('find in all sources stays usable in the narrow shelf layout', async ({ page }) => {
  await openShelf(page, 'Source Shelf Narrow Book', [TWO_PAGES]);
  await expect(sources(page)).toContainText('two-pages');

  await page.setViewportSize({ width: 792, height: 800 });
  await page.getByLabel('Find in all sources').fill('shared passage');
  await page.keyboard.press('Enter');
  const results = page.getByRole('listbox', { name: 'Passages in all sources' });
  await expect(results).toContainText('Shared passage on every page.');
  const box = await results.boundingBox();
  expect(box).not.toBeNull();
  expect(box?.height ?? 0).toBeGreaterThan(40);
});

test('changing pages clears a retained selection instead of highlighting it elsewhere', async ({ page }) => {
  await openShelf(page, 'Source Page Selection Book', [TWO_PAGES]);
  await expect(textLayer(page)).toContainText('Shared passage on every page.');

  await selectPassage(page);
  await expect(page.getByRole('button', { name: 'Highlight' })).toBeEnabled();
  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await expect(readerTools(page)).toContainText('Page 2 of 2');
  await expect(page.getByRole('button', { name: 'Highlight' })).toBeDisabled();
  await expect(page.locator('.source-annotations')).toContainText('No annotations yet.');
});

test('the inspector re-extracts a source after the writer confirms the count', async ({ page }) => {
  await openShelf(page, 'Source Retext Book', [TWO_PAGES]);
  await expect(textLayer(page)).toContainText('Shared passage on every page.');

  await selectPassage(page);
  await expect(page.getByRole('button', { name: 'Highlight' })).toBeEnabled();
  await page.getByRole('button', { name: 'Highlight' }).click();
  await expect(annotations(page)).toHaveCount(1);

  const inspector = page.locator('.source-inspector');
  await inspector.getByRole('button', { name: 'Re-extract text' }).click();
  const confirmation = inspector.getByRole('group', { name: 'Confirm re-extraction' });
  await expect(confirmation).toBeVisible();
  await expect(confirmation).toContainText('none would change status');
  await confirmation.getByRole('button', { name: 'Re-extract' }).click();
  await expect(confirmation).toBeHidden();
  await expect.poll(() => countOf(page, 'source.retext')).toBe(1);
  await expect(annotations(page)).toContainText('Shared passage on every page.');

  // The re-extracted projection lives in its hash-named artifact, and the shelf-wide search reads it there.
  await page.getByLabel('Find in all sources').fill('shared passage');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('listbox', { name: 'Passages in all sources' })).toContainText('Shared passage on every page.');

  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(annotations(page)).toContainText('Shared passage on every page.');
});

test('discuss selection attaches the passage, pins its source and seeds the intent without sending', async ({ page }) => {
  // sources-and-evidence.md §4.1's gesture: zero POSTs reach the configured endpoint through the whole journey.
  const providerPosts = await countProviderPosts(page);
  await openShelf(page, 'Discuss Passage Book');
  await expect(textLayer(page)).toContainText(FIRST_LINE);

  await selectPassage(page);
  await pageMenu(page, 'Discuss selection');

  // Nothing is sent: the passage waits as a chip, its source is pinned, the seed sits editable in the intent box.
  const intent = page.getByRole('combobox', { name: 'Intent' });
  await expect(intent).toHaveValue(SEED);
  await expect(intent).toBeFocused();
  const chip = attached(page);
  await expect(chip).toContainText('A Study');
  // The chip waits above the intent box, not below it.
  const chipBox = await chip.boundingBox();
  const intentBox = await intent.boundingBox();
  expect(chipBox !== null && intentBox !== null && chipBox.y < intentBox.y).toBe(true);
  await expect(chip).toContainText('Remove');
  const choices = page.getByRole('list', { name: 'Context choices for the next request' });
  await expect(choices).toContainText('Pinned');
  await expect(choices).toContainText('A Study');
  await expect(page.locator('.agent-turn')).toHaveCount(0);

  // The seed is plain text: the writer's own question replaces it before Enter means anything.
  await intent.fill('Is this consistent with the second chapter?');
  await expect(intent).toHaveValue('Is this consistent with the second chapter?');
  await expect(page.locator('.agent-turn')).toHaveCount(0);

  // The chip's own remove button takes the passage back off the request.
  await chip.getByRole('button').first().click();
  await expect(intent).toBeFocused();
  await expect(attached(page)).toHaveCount(0);
  expect(providerPosts()).toBe(0);
});

test('the prompt preview shows the attached passage\'s exact text before sending', async ({ page }) => {
  const providerPosts = await countProviderPosts(page);
  await openShelf(page, 'Preview Passage Book');
  await expect(textLayer(page)).toContainText(FIRST_LINE);

  await selectPassage(page);
  await pageMenu(page, 'Discuss selection');
  await expect(attached(page)).toContainText('A Study');

  // The writer sees the bytes before sending (sources-and-evidence.md §4.1): the passage's exact text, labelled as the
  // passage, in the prompt preview the seeded intent assembles.
  await page.getByText('Preview this request').click();
  const attachments = page.getByRole('list', { name: 'Attachments' });
  await expect(attachments).toContainText('attached passage (p. 1)');
  await expect(attachments.locator('.context-attachment-text')).toHaveText(FIRST_LINE);
  await expect(page.locator('.agent-turn')).toHaveCount(0);
  expect(providerPosts()).toBe(0);
});

test('a fourth source pin names its bound in the context menu', async ({ page }) => {
  await openShelf(page, 'Source Pin Bound Book');
  await expect(sources(page)).toContainText('A Study');
  await shelfInput(page).setInputFiles([SCAN]);
  await expect(sources(page)).toContainText('A Scanned Study');
  await shelfInput(page).setInputFiles([CHAPTERS]);
  await expect(sources(page)).toContainText('chapters');

  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  const intent = page.getByRole('combobox', { name: 'Intent' });
  const menu = page.getByTestId('command-menu');
  // Each needle narrows to one choice once the earlier pins leave the menu: pinned choices are not offered again.
  for (const needle of ['Scanned', 'Study', 'chapters']) {
    await intent.fill(`Consider @${needle}`);
    await expect(menu.getByRole('option')).toHaveCount(1);
    await intent.press('Enter');
    await expect(intent).toHaveValue('Consider ');
  }

  // Pinning one more source by name refuses with the bound named: no source is offered any more.
  await intent.fill('Consider @chapters');
  await expect(menu).toContainText('Three sources are pinned. Remove a source pin to choose another source.');
  await expect(menu.getByRole('option')).toHaveCount(0);
  await expect(page.locator('.agent-turn')).toHaveCount(0);
});

test('a fourth attached passage is refused with the bound named and nothing is sent', async ({ page }) => {
  const providerPosts = await countProviderPosts(page);
  await openShelf(page, 'Passage Bound Book');
  await expect(textLayer(page)).toContainText(FIRST_LINE);

  const chips = attached(page);
  for (const span of [0, 1, 2]) {
    await selectPassage(page, { span });
    await pageMenu(page, 'Discuss selection');
    await expect(chips.getByRole('listitem')).toHaveCount(span + 1);
    // Back to the shelf reader for the next selection.
    await page.locator('#center-sources').click();
  }

  // A fourth, distinct passage — a part of the first line — is refused with the bound named.
  await selectPassage(page, { span: 0, start: 0, end: 8 });
  await pageMenu(page, 'Discuss selection');
  await expect(chips.getByRole('listitem')).toHaveCount(3);
  await expect(page.getByText('At most 3 passages can be attached to one request. Remove one before attaching another.')).toBeVisible();
  await expect(page.locator('.agent-turn')).toHaveCount(0);
  expect(providerPosts()).toBe(0);
});

test('a passage over 4,000 characters is refused with the bound named and nothing is sent', async ({ page }) => {
  const providerPosts = await countProviderPosts(page);
  await openShelf(page, 'Long Passage Book', [LONG]);
  await expect(textLayer(page)).toContainText('word0');

  // The whole page's text is one selection well past the 4,000-character bound.
  await selectPassage(page, 'page');
  await pageMenu(page, 'Discuss selection');

  await expect(page.getByText('A passage is at most 4,000 characters. Select a shorter passage.')).toBeVisible();
  await expect(attached(page)).toHaveCount(0);
  await expect(page.locator('.agent-turn')).toHaveCount(0);
  expect(providerPosts()).toBe(0);
});

test('the inspector records the source address and the reader offers it as a link that is never fetched', async ({ page }) => {
  // URL provenance (sources-and-evidence.md §2.6): the writer supplies the address, Caotang never opens it — the
  // reader's header offers it as a link the writer chooses to follow, with the no-fetch line as its tooltip.
  await createProject(page, 'Provenance Book');
  await page.locator('#center-sources').click();
  await page.getByTestId('sources-file-input').locator('input[type="file"]').setInputFiles([STUDY]);
  await expect(page.getByRole('listbox', { name: 'Sources' })).toContainText('A Study');

  const inspector = page.locator('.source-inspector');
  const addressInput = inspector.getByLabel('Address');
  await addressInput.fill('not an address');
  await inspector.getByRole('button', { name: 'Save details' }).click();
  await expect.poll(() => addressInput.evaluate((node) => !(node as HTMLInputElement).checkValidity())).toBe(true);

  await addressInput.fill('https://example.com/tide-study');
  await inspector.getByRole('button', { name: 'Save details' }).click();
  const link = page.locator('.source-reader-head').getByRole('link', { name: 'Open the saved address' });
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute('href', 'https://example.com/tide-study');
  await expect.poll(() => countOf(page, 'source.setMeta')).toBe(1);

  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(link).toHaveCount(0);
});

test('identical bytes dedup across kinds', async ({ page }) => {
  // The dedup is the bytes' hash (sources-and-evidence.md §2.6): the same text as .txt and as .md is one source.
  await createProject(page, 'Dedup Book');
  await page.locator('#center-sources').click();
  const text = 'The harbour tide turned at dawn.\n\nMara counted the boats in winter.';
  const input = page.getByTestId('sources-file-input').locator('input[type="file"]');
  await input.setInputFiles([{ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from(text, 'utf8') }]);
  await expect(page.getByRole('listbox', { name: 'Sources' })).toContainText('notes');
  await input.setInputFiles([{ name: 'notes.md', mimeType: 'text/plain', buffer: Buffer.from(text, 'utf8') }]);
  await expect(page.locator('.status-line')).toContainText('1 file was already on the shelf.');
  const items = page.getByRole('listbox', { name: 'Sources' }).getByRole('option');
  await expect(items).toHaveCount(1);
});

test('the shelf imports a saved web page and its reader shows the text without the scripts', async ({ page }) => {
  // The html kind (sources-and-evidence.md §2.5): the shared XHTML walker reads the page, no script runs, no image is
  // fetched, and the projection's blocks are what a citation addresses. The page's <title> names the source.
  await createProject(page, 'Web Source Book');
  await page.locator('#center-sources').click();
  const html = '<html><head><title>Tide Notes Online</title><script>alert(1)</script></head><body><h1>Harbour study</h1><p>The first paragraph of the page.</p><p>The second paragraph, with more to say.</p><img src="https://example.com/x.png"><p>After the image.</p></body></html>';
  await page.getByTestId('sources-file-input').locator('input[type="file"]').setInputFiles([{ name: 'page.html', mimeType: 'text/html', buffer: Buffer.from(html, 'utf8') }]);
  await expect(page.getByRole('listbox', { name: 'Sources' })).toContainText('Tide Notes Online');
  await expect(page.locator('.source-block-list')).toContainText('The first paragraph of the page.');
  await expect(page.locator('.source-block-list')).toContainText('After the image.');
  await expect(page.locator('.source-block-list')).not.toContainText('alert');
  await expect(page.locator('.source-page canvas')).toHaveCount(0);
  await expect.poll(() => countOf(page, 'source.import')).toBe(1);

  await page.getByLabel('Find in source').fill('second');
  await page.getByLabel('Find in source').press('Enter');
  await expect(page.locator('.source-reader-tools')).toContainText('1 block');

  await page.locator('.source-block-list p', { hasText: 'first paragraph' }).evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = globalThis.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  await expect(page.getByRole('button', { name: 'Highlight' })).toBeEnabled();
});

test('the shelf imports an ebook and its reader shows the spine in reading order without the scripts', async ({ page }) => {
  // The epub kind (sources-and-evidence.md §2.5): the shared EPUB reader walks the spine in reading order, the book's
  // title names the source, and a script's text never reaches the projection.
  await createProject(page, 'Ebook Source Book');
  await page.locator('#center-sources').click();
  const bytes = await sourceEpubFixtureBytes();
  await page.getByTestId('sources-file-input').locator('input[type="file"]').setInputFiles([{ name: 'letters.epub', mimeType: 'application/epub+zip', buffer: Buffer.from(bytes) }]);
  await expect(page.getByRole('listbox', { name: 'Sources' })).toContainText('The Harbour Letters');
  const blocks = page.locator('.source-block-list');
  await expect(blocks).toContainText('The harbour letters began in spring.');
  await expect(blocks).toContainText('By winter the tin box was full.');
  await expect(blocks).not.toContainText('alert');
  await expect(page.locator('.source-page canvas')).toHaveCount(0);
  await expect.poll(() => countOf(page, 'source.import')).toBe(1);

  await page.getByLabel('Find in source').fill('tin box');
  await page.getByLabel('Find in source').press('Enter');
  await expect(page.locator('.source-reader-tools')).toContainText('2 blocks');

  await page.locator('.source-block-list p', { hasText: 'began in spring' }).evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = globalThis.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  await expect(page.getByRole('button', { name: 'Highlight' })).toBeEnabled();
});

test('the shelf imports an RTF file and its reader shows its paragraphs', async ({ page }) => {
  // The rtf kind (sources-and-evidence.md §2.5): the shared RTF reader answers the blocks, and they are the projection.
  await createProject(page, 'RTF Source Book');
  await page.locator('#center-sources').click();
  const rtf = '{\\rtf1\\ansi{\\fonttbl{\\f0\\fnil Helvetica;}}\\f0\\pard\\par The harbour letters began in spring.\\par Mara kept them in a tin box.\\par\\pard By winter the tin box was full.\\par}';
  await page.getByTestId('sources-file-input').locator('input[type="file"]').setInputFiles([{ name: 'letters.rtf', mimeType: 'application/rtf', buffer: Buffer.from(rtf, 'utf8') }]);
  await expect(page.getByRole('listbox', { name: 'Sources' })).toContainText('letters');
  const blocks = page.locator('.source-block-list');
  await expect(blocks).toContainText('The harbour letters began in spring.');
  await expect(blocks).toContainText('By winter the tin box was full.');
  await expect(page.locator('.source-page canvas')).toHaveCount(0);
  await expect.poll(() => countOf(page, 'source.import')).toBe(1);

  await page.getByLabel('Find in source').fill('tin box');
  await page.getByLabel('Find in source').press('Enter');
  await expect(page.locator('.source-reader-tools')).toContainText('2 blocks');

  await page.locator('.source-block-list p', { hasText: 'began in spring' }).evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = globalThis.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  await expect(page.getByRole('button', { name: 'Highlight' })).toBeEnabled();
});

test('the shelf imports a plain-text file and its reader highlights a passage', async ({ page }) => {
  // The block reader (sources-and-evidence.md §2.5): no canvas — the projection's blocks are the document, and a selection's
  // DOM offsets are the anchor's offsets.
  await createProject(page, 'Text Source Book');
  await page.locator('#center-sources').click();
  const text = 'A Study of Notes\n\nThe first paragraph of the study.\n\nThe second paragraph, with more to say.\n';
  await page.getByTestId('sources-file-input').locator('input[type="file"]').setInputFiles([{ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from(text, 'utf8') }]);
  await expect(page.getByRole('listbox', { name: 'Sources' })).toContainText('notes');
  await expect(page.locator('.source-block-list')).toContainText('The first paragraph of the study.');
  await expect(page.locator('.source-block-list')).toContainText('The second paragraph, with more to say.');
  await expect(page.locator('.source-page canvas')).toHaveCount(0);
  await expect.poll(() => countOf(page, 'source.import')).toBe(1);

  await page.getByLabel('Find in source').fill('second');
  await page.getByLabel('Find in source').press('Enter');
  await expect(page.locator('.source-reader-tools')).toContainText('1 block');

  await page.locator('.source-block-list p', { hasText: 'first paragraph' }).evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = globalThis.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  await expect(page.getByRole('button', { name: 'Highlight' })).toBeEnabled();
  await page.locator('.source-block-list').evaluate((node) => node.focus());
  await page.keyboard.press('Shift+F10');
  const highlightItem = page.getByRole('menuitem', { name: 'Highlight' });
  await expect(highlightItem).toBeVisible();
  await highlightItem.click();
  await expect(page.getByRole('list', { name: 'Annotations', exact: true })).toContainText('The first paragraph of the study.');
  await expect(page.locator('.source-block-list mark')).toContainText('The first paragraph of the study.');
  await expect(page.getByRole('listbox', { name: 'Sources' })).toContainText('1 annotation');

  // Find in all sources searches a block projection too, and the hit opens the reader at its block.
  await page.getByLabel('Find in all sources').fill('more to say');
  await page.getByLabel('Find in all sources').press('Enter');
  const hits = page.getByRole('listbox', { name: 'Passages in all sources' });
  await expect(hits).toContainText('The second paragraph, with more to say.');
  await expect(hits).toContainText('Block');
  await hits.getByRole('option').first().click();
  await expect(page.locator('.source-block-list')).toContainText('The second paragraph, with more to say.');
});

test('the shelf imports a Word file and its reader shows its paragraphs', async ({ page }) => {
  // The docx kind (sources-and-evidence.md §2.5): the shared Word reader answers the blocks, the document's title names
  // the source, and the blocks are the projection.
  await createProject(page, 'Word Source Book');
  await page.locator('#center-sources').click();
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const para = (text: string): string => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
  const body = para('The harbour letters began in spring.') + para('By winter the tin box was full.');
  const zip = storedZip({
    'word/document.xml': `<?xml version="1.0" encoding="UTF-8"?><w:document ${ns}><w:body>${body}</w:body></w:document>`,
    'docProps/core.xml': '<?xml version="1.0"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>The Harbour Letters</dc:title></cp:coreProperties>',
  });
  await page.getByTestId('sources-file-input').locator('input[type="file"]').setInputFiles([{ name: 'letters.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: zip }]);
  await expect(page.getByRole('listbox', { name: 'Sources' })).toContainText('The Harbour Letters');
  const blocks = page.locator('.source-block-list');
  await expect(blocks).toContainText('The harbour letters began in spring.');
  await expect(blocks).toContainText('By winter the tin box was full.');
  await expect(page.locator('.source-page canvas')).toHaveCount(0);
  await expect.poll(() => countOf(page, 'source.import')).toBe(1);

  await page.getByLabel('Find in source').fill('the');
  await page.getByLabel('Find in source').press('Enter');
  await expect(page.locator('.source-reader-tools')).toContainText('2 blocks');

  await page.locator('.source-block-list p', { hasText: 'began in spring' }).evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = globalThis.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  await expect(page.getByRole('button', { name: 'Highlight' })).toBeEnabled();
});

test('the shelf imports an OpenDocument file and its reader shows its paragraphs', async ({ page }) => {
  // The odt kind (sources-and-evidence.md §2.5): the shared OpenDocument reader answers the blocks, the document's title
  // names the source, and the blocks are the projection.
  await createProject(page, 'ODT Source Book');
  await page.locator('#center-sources').click();
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:dc="http://purl.org/dc/elements/1.1/"';
  const body = '<text:p>The <text:span text:style-name="Bold">harbour</text:span> <text:a xlink:href="https://example.com/">letters</text:a> began in spring.</text:p><text:p>By winter the tin box was full.</text:p>';
  const zip = storedZip({
    mimetype: 'application/vnd.oasis.opendocument.text',
    'content.xml': `<?xml version="1.0"?><office:document-content ${ns}><office:automatic-styles><style:style style:name="Bold" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style></office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`,
    'meta.xml': `<?xml version="1.0"?><office:document-meta ${ns}><office:meta><dc:title>The Harbour Notes</dc:title></office:meta></office:document-meta>`,
  });
  await page.getByTestId('sources-file-input').locator('input[type="file"]').setInputFiles([{ name: 'letters.odt', mimeType: 'application/vnd.oasis.opendocument.text', buffer: zip }]);
  await expect(page.getByRole('listbox', { name: 'Sources' })).toContainText('The Harbour Notes');
  const blocks = page.locator('.source-block-list');
  await expect(blocks).toContainText('The harbour letters began in spring.');
  await expect(blocks).not.toContainText('**');
  await expect(blocks).not.toContainText('](https://example.com/)');
  await expect(blocks).toContainText('By winter the tin box was full.');
  await expect(page.locator('.source-page canvas')).toHaveCount(0);
  await expect.poll(() => countOf(page, 'source.import')).toBe(1);

  await page.getByLabel('Find in source').fill('the');
  await page.getByLabel('Find in source').press('Enter');
  await expect(page.locator('.source-reader-tools')).toContainText('2 blocks');

  await page.locator('.source-block-list p', { hasText: 'began in spring' }).evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = globalThis.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  await expect(page.getByRole('button', { name: 'Highlight' })).toBeEnabled();
});
