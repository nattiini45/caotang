/**
 * The pinned-source citation end to end (sources-and-evidence.md §5.1): a passage discussed from the
 * reader pins its source, the scripted model reads the page and then cites a span of it, and the answer
 * comes back with the citation's record — no key, no network beyond the fake endpoint. A citation of a
 * passage the turn never read is refused with the corrective read named, and the refusal reaches the model.
 */
import { expect, test, type Page } from '@playwright/test';

import { sourcePdfFixtureBytes } from '../apps/desktop/test/source-pdf/fixture.js';
import { fakeEndpoint, useFakeEndpoint, type FakeReply, type FakeRequest } from './endpoint.js';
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
  const citedTurn = panel.locator('.agent-turn').last();
  // The chip replaces the id in the rendered prose (§5.2): the model's sentence is intact and the chip carries [1].
  await expect(citedTurn).toContainText('The citation came back verified as', { timeout: 30000 });
  await expect(citedTurn.getByTestId('citation-chip-c_1')).toHaveText('[1]');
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

test('the answer carries its citation as a numbered chip that opens the passage in its reader', async ({ page }) => {
  test.setTimeout(90000);
  await fakeEndpoint(page, (request) => {
    const sourceId = /Source id: (s_[A-Za-z0-9_-]+)\./.exec(`${request.system}\n${request.user}`)?.[1] ?? '*';
    if (request.tools === undefined) return 'Ready.';
    if (request.assistantTurns === 0) return { text: '', toolCalls: [{ id: 'discover', name: 'tool.search', arguments: '{"query":"cite source passage"}' }] };
    if (request.assistantTurns === 1) return { text: '', toolCalls: [{ id: 'read', name: 'source.read', arguments: JSON.stringify({ sourceId, from: 1, to: 1 }) }] };
    if (request.assistantTurns === 2) return { text: '', toolCalls: [{ id: 'cite', name: 'source.cite', arguments: JSON.stringify({ sourceId, page: 1, start: 0, end: 28, quote: 'first line' }) }] };
    if (request.tool.includes('"c_1"')) return { text: 'The first line matters c_1 because it opens the study.' };
    return { text: 'No citation.' };
  });
  await useFakeEndpoint(page);
  await importAndDiscuss(page, 'Citation Chips Book');

  const intent = page.getByRole('combobox', { name: 'Intent' });
  await intent.fill('Cite the first line.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();

  const panel = page.getByTestId('agent-panel');
  const turn = panel.locator('.agent-turn').last();
  // §5.2: the chip replaces the id in the prose, numbered in first-appearance order; the strip names the citation.
  await expect(turn.getByTestId('citation-chip-c_1')).toHaveText('[1]', { timeout: 30000 });
  await expect(turn).toContainText('The first line matters');
  await expect(turn).toContainText('because it opens the study.');
  await expect(turn).not.toContainText('c_1 because');
  const strip = turn.getByTestId('citation-strip');
  await expect(strip).toContainText('A Study');
  await expect(strip).toContainText('page 1');
  await expect(strip).toContainText('first line');
  // The chip sits in the prose line without inflating it: its box stays inside the line height plus its border.
  const chipHeight = await turn.getByTestId('citation-chip-c_1').evaluate((node) => node.getBoundingClientRect().height);
  const lineHeight = await turn.locator('.agent-report').first().evaluate((node) => Number.parseFloat(globalThis.getComputedStyle(node).lineHeight));
  expect(chipHeight).toBeLessThanOrEqual(lineHeight + 2);
  // Hovering or focusing the chip shows the passage.
  await turn.getByTestId('citation-chip-c_1').hover();
  await expect(turn.locator('.citation-passage')).toContainText('first line');
  // The open card never covers the strip row that says what the citation is: the rectangles do not intersect.
  const overlap = await page.evaluate(() => {
    const card = document.querySelector('.citation-passage');
    if (card === null) return null;
    const cardRect = card.getBoundingClientRect();
    return [...document.querySelectorAll('.citation-strip-row')].map((row) => {
      const rowRect = row.getBoundingClientRect();
      return !(cardRect.right <= rowRect.left || cardRect.left >= rowRect.right || cardRect.bottom <= rowRect.top || cardRect.top >= rowRect.bottom);
    });
  });
  expect(overlap).not.toBeNull();
  expect(overlap!.every((hit) => !hit)).toBe(true);
  // Activating the chip opens the shelf's reader at the passage's page.
  await turn.getByTestId('citation-chip-c_1').click();
  await expect(page.locator('.source-text-layer')).toContainText('The first line of the page.', { timeout: 15000 });
  // §5.2: the passage is highlighted where it sits in the page, and focus lands in the page.
  await expect(page.locator('.source-text-layer [data-focus-passage]').first()).toBeVisible();
  await expect(page.locator('.source-text-layer')).toBeFocused();
  // The chips survive a reload through the presentation round-trip: the current session's conversation is open
  // again once the project is, without touching the sessions list.
  await page.reload();
  const row = page.getByRole('listitem').filter({ hasText: 'Citation Chips Book' });
  await expect(row).toBeVisible({ timeout: 20000 });
  await row.getByRole('button', { name: 'Open' }).click();
  await expect(page.getByRole('tree', { name: 'Binder' })).toBeVisible();
  const reloadedPanel = page.getByTestId('agent-panel');
  await reloadedPanel.locator('.agent-toggle').click();
  await expect(reloadedPanel.getByTestId('agent-sessions')).toHaveAttribute('data-state', 'ready');
  const reloaded = reloadedPanel.locator('.agent-turn').last();
  await expect(reloaded.getByTestId('citation-chip-c_1')).toHaveText('[1]', { timeout: 30000 });
  await expect(reloaded.getByTestId('citation-strip')).toContainText('A Study');
});

test('a turn that cited nothing on the shelf says so', async ({ page }) => {
  test.setTimeout(60000);
  await fakeEndpoint(page, (request) => {
    if (request.tools === undefined) return 'Ready.';
    return { text: 'A plain answer with no citation.' };
  });
  await useFakeEndpoint(page);
  await importAndDiscuss(page, 'Cites Nothing Book');

  const intent = page.getByRole('combobox', { name: 'Intent' });
  await intent.fill('Say hello.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();

  const panel = page.getByTestId('agent-panel');
  const turn = panel.locator('.agent-turn').last();
  await expect(turn).toContainText('A plain answer with no citation.', { timeout: 30000 });
  await expect(turn.getByTestId('cites-nothing')).toHaveText('This answer cites nothing on the shelf.');
  await expect(turn.locator('.citation-chip')).toHaveCount(0);
});

/**
 * Rewrites or drops the projection artifact's byte row in the browser's store — the "a machine without the file"
 * and "bytes changed under the citation" cases of sources-and-evidence.md §5.4, which no command can produce
 * because projections are immutable through the app. The change is invisible to the open page, so the journey
 * reloads before it checks what the citation shows.
 */
async function editProjectionRow(page: Page, edit: 'drop' | 'corrupt' | 'duplicate' | 'shift'): Promise<void> {
  await page.evaluate(async (mode) => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('caotang');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      const tx = database.transaction('sourceArtifacts', 'readwrite');
      const store = tx.objectStore('sourceArtifacts');
      const rows = await new Promise<{ projectId: string; path: string; bytes: Uint8Array }[]>((resolve, reject) => {
        const request = store.getAll() as IDBRequest<{ projectId: string; path: string; bytes: Uint8Array }[]>;
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const row = rows.find((candidate) => candidate.path.endsWith('.text.json'));
      if (row === undefined) throw new Error('no projection row in the store');
      if (mode === 'drop') {
        store.delete([row.projectId, row.path]);
      } else {
        const projection = JSON.parse(new TextDecoder().decode(row.bytes)) as { pages: { lines: string[] }[] };
        const first = projection.pages[0];
        if (first === undefined) throw new Error('projection carries no page');
        first.lines = mode === 'duplicate' || mode === 'shift'
          ? ['first line one', 'first line two', 'first line three']
          : first.lines.map((line) => line.replace('first line', 'first liNe'));
        // 'shift' moves every later occurrence one character along, so a settled anchor drifts while the quote still occurs three times.
        if (mode === 'shift') first.lines = first.lines.map((line, index) => (index === 0 ? `x${line}` : line));
        row.bytes = new TextEncoder().encode(JSON.stringify(projection));
        store.put(row);
      }
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      database.close();
    }
  }, edit);
}

async function reopenProject(page: Page, title: string): Promise<void> {
  await page.reload();
  const row = page.getByRole('listitem').filter({ hasText: title });
  await expect(row).toBeVisible({ timeout: 20000 });
  await row.getByRole('button', { name: 'Open' }).click();
  // Classic shows the binder's tree; Modern keeps it in a closed sidebar and shows its tab bar.
  await expect(page.getByRole('tree', { name: 'Binder' }).or(page.getByTestId('modern-binder-bar')).first()).toBeVisible();
  const panel = page.getByTestId('agent-panel');
  // Classic's drawer has the toggle (its click auto-waits); the modern companion does not, and Control+j opens it.
  const toggle = panel.locator('.agent-toggle');
  try {
    await expect(toggle).toBeVisible({ timeout: 5000 });
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  } catch {
    await page.keyboard.press('Control+j');
  }
  await expect(panel.getByTestId('agent-sessions')).toHaveAttribute('data-state', 'ready');
}

/** The fake endpoint's script for a turn that reads page 1 and cites the first line — the chips test's script, shared. */
function readThenCite(request: FakeRequest): ReturnType<FakeReply> {
  const sourceId = /Source id: (s_[A-Za-z0-9_-]+)\./.exec(`${request.system}\n${request.user}`)?.[1] ?? '*';
  if (request.tools === undefined) return 'Ready.';
  if (request.assistantTurns === 0) return { text: '', toolCalls: [{ id: 'discover', name: 'tool.search', arguments: '{"query":"cite source passage"}' }] };
  if (request.assistantTurns === 1) return { text: '', toolCalls: [{ id: 'read', name: 'source.read', arguments: JSON.stringify({ sourceId, from: 1, to: 1 }) }] };
  if (request.assistantTurns === 2) return { text: '', toolCalls: [{ id: 'cite', name: 'source.cite', arguments: JSON.stringify({ sourceId, page: 1, start: 0, end: 28, quote: 'first line' }) }] };
  if (request.tool.includes('"c_1"')) return { text: 'The first line matters c_1 because it opens the study.' };
  return { text: 'No citation.' };
}

async function citeFirstLine(page: Page, title: string): Promise<void> {
  await importAndDiscuss(page, title);
  await page.getByRole('combobox', { name: 'Intent' }).fill('Cite the first line.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const turn = page.getByTestId('agent-panel').locator('.agent-turn').last();
  await expect(turn.getByTestId('citation-chip-c_1')).toHaveText('[1]', { timeout: 30000 });
}

test('a citation of a source whose file is not in the project is marked missing, the stored quote still visible', async ({ page }) => {
  test.setTimeout(90000);
  await fakeEndpoint(page, readThenCite);
  await useFakeEndpoint(page);
  await citeFirstLine(page, 'Missing Citation Book');
  await editProjectionRow(page, 'drop');
  await reopenProject(page, 'Missing Citation Book');

  const turn = page.getByTestId('agent-panel').locator('.agent-turn').last();
  // §5.2: the chip carries the word and the warning glyph, never colour alone; the stored quote stays visible
  // because what was cited is the point of storing it (§5.4).
  await expect(turn.getByTestId('citation-chip-c_1')).toHaveText('[1] ⚠ missing', { timeout: 30000 });
  await expect(turn.getByTestId('citation-strip')).toContainText('missing');
  await expect(turn.getByTestId('citation-strip')).toContainText('first line');
});

test('a citation whose text changed under it is marked drifted with the nearest match beside the stored quote', async ({ page }) => {
  test.setTimeout(90000);
  // The modern shell: the narrow companion window is where the card must stay inside the panel.
  await page.addInitScript(() => {
    localStorage.setItem('caotang.interface', 'modern');
  });
  await fakeEndpoint(page, readThenCite);
  await useFakeEndpoint(page);
  await citeFirstLine(page, 'Drifted Citation Book');
  await editProjectionRow(page, 'corrupt');
  await reopenProject(page, 'Drifted Citation Book');

  const turn = page.getByTestId('agent-panel').locator('.agent-turn').last();
  await expect(turn.getByTestId('citation-chip-c_1')).toHaveText('[1] ⚠ drifted', { timeout: 30000 });
  // Hovering shows the stored quote beside the current text's nearest match, so the difference is visible (§5.2).
  await turn.getByTestId('citation-chip-c_1').hover();
  const card = turn.locator('.citation-passage');
  await expect(card).toContainText('first line');
  await expect(card).toContainText('Nearest match in the current text:');
  await expect(card).toContainText('first liNe');
  // The card stays inside the panel: its right edge never passes the panel's, and the panel gains no horizontal scrollbar.
  const boxes = await page.evaluate(() => {
    const panel = document.querySelector('[data-testid="agent-panel"]');
    const passage = document.querySelector('.citation-passage');
    if (panel === null || passage === null) return null;
    return { panelRight: panel.getBoundingClientRect().right, cardRight: passage.getBoundingClientRect().right, scroll: panel.scrollWidth - panel.clientWidth };
  });
  expect(boxes).not.toBeNull();
  expect(boxes!.cardRight).toBeLessThanOrEqual(boxes!.panelRight + 1);
  expect(boxes!.scroll).toBeLessThanOrEqual(1);
  // The open card never covers a strip row — least of all the drifted row that says what drifted (Held finding).
  const overlap = await page.evaluate(() => {
    const passage = document.querySelector('.citation-passage');
    if (passage === null) return null;
    const cardRect = passage.getBoundingClientRect();
    return [...document.querySelectorAll('.citation-strip-row')].map((row) => {
      const rowRect = row.getBoundingClientRect();
      return !(cardRect.right <= rowRect.left || cardRect.left >= rowRect.right || cardRect.bottom <= rowRect.top || cardRect.top >= rowRect.bottom);
    });
  });
  expect(overlap).not.toBeNull();
  expect(overlap!.every((hit) => !hit)).toBe(true);
  // The strip row reads as one wrapping line of prose, never scattered flex columns.
  const stripRowLayout = await turn.getByTestId('citation-strip-c_1').evaluate((node) => {
    const style = getComputedStyle(node);
    return { display: style.display, whiteSpace: style.whiteSpace };
  });
  expect(stripRowLayout.display).not.toBe('inline-flex');
  expect(stripRowLayout.whiteSpace).toBe('normal');
});

test('an ambiguous citation opens the evidence picker, and choosing an occurrence settles it past a reopen', async ({ page }) => {
  test.setTimeout(120000);
  await fakeEndpoint(page, readThenCite);
  await useFakeEndpoint(page);
  await citeFirstLine(page, 'Ambiguous Citation Book');
  // The quote leaves its recorded span and occurs three times in the current text: the derivation reads ambiguous.
  await editProjectionRow(page, 'duplicate');
  await reopenProject(page, 'Ambiguous Citation Book');

  const panel = page.getByTestId('agent-panel');
  const turn = panel.locator('.agent-turn').last();
  const chip = turn.getByTestId('citation-chip-c_1');
  await expect(chip).toHaveText('[1] ⚠ ambiguous', { timeout: 30000 });

  // §5.3: the chip opens the picker — every occurrence in page order, with its context lines and the page number.
  await chip.click();
  const picker = page.getByTestId('citation-evidence-picker');
  await expect(picker).toBeVisible();
  const hits = picker.getByTestId('citation-evidence-hit');
  await expect(hits).toHaveCount(3);
  await expect(hits.nth(1)).toContainText('Page 1');
  await expect(hits.nth(1)).toContainText('first line two');
  await expect(hits.nth(1)).toContainText('first line one');
  await expect(hits.nth(1)).toContainText('first line three');
  // One tab stop: exactly one row is in the tab order at a time.
  await expect(picker.locator('[role="option"][tabindex="0"]')).toHaveCount(1);

  // Enter chooses: focus the listbox, move to the second occurrence, choose it.
  await picker.locator('[role="option"][tabindex="0"]').focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(picker).toBeHidden();
  // The choice is project data, so the derivation settles the chip on the strength of the annotation it wrote.
  await expect(chip).toHaveText('[1]', { timeout: 15000 });

  // And the settlement survives a reopen, because the annotation is project data rather than a session note.
  await reopenProject(page, 'Ambiguous Citation Book');
  const again = page.getByTestId('agent-panel').locator('.agent-turn').last();
  await expect(again.getByTestId('citation-chip-c_1')).toHaveText('[1]', { timeout: 30000 });

  // A re-extraction's worth of drift later, the settled anchor no longer verifies and the quote still occurs three times,
  // so the chip reads ambiguous again. Choosing once more re-points the same annotation (§5.5): exactly one citation
  // annotation of the quote exists afterwards, not a graveyard of drifted copies.
  await editProjectionRow(page, 'shift');
  await reopenProject(page, 'Ambiguous Citation Book');
  const driftedAgain = page.getByTestId('agent-panel').locator('.agent-turn').last();
  const chipAgain = driftedAgain.getByTestId('citation-chip-c_1');
  await expect(chipAgain).toHaveText('[1] ⚠ ambiguous', { timeout: 30000 });
  await chipAgain.click();
  const pickerAgain = page.getByTestId('citation-evidence-picker');
  await expect(pickerAgain).toBeVisible();
  await pickerAgain.locator('[role="option"][tabindex="0"]').focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(pickerAgain).toBeHidden();
  await expect(chipAgain).toHaveText('[1]', { timeout: 15000 });
  const citationAnnotations = await page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('caotang');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      const tx = database.transaction('sourceArtifacts', 'readonly');
      const rows = await new Promise<{ path: string; bytes: Uint8Array }[]>((resolve, reject) => {
        const request = tx.objectStore('sourceArtifacts').getAll() as IDBRequest<{ path: string; bytes: Uint8Array }[]>;
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const shelf = rows.find((candidate) => candidate.path.endsWith('sources.json'));
      if (shelf === undefined) throw new Error('no shelf row in the store');
      const data = JSON.parse(new TextDecoder().decode(shelf.bytes)) as { annotations: { kind: string }[] };
      return data.annotations.filter((annotation) => annotation.kind === 'citation').length;
    } finally {
      database.close();
    }
  });
  expect(citationAnnotations).toBe(1);
});

test('the Modern transcript keeps an ambiguous chip still while its card opens, so the first click lands', async ({ page }) => {
  test.setTimeout(120000);
  // Held finding: in Modern, hovering the chip opened the card and the transcript's scroll anchoring moved the
  // chip up, so a click aimed at it landed on the report instead and the picker never opened.
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.addInitScript(() => {
    localStorage.setItem('caotang.interface', 'modern');
  });
  await fakeEndpoint(page, readThenCite);
  await useFakeEndpoint(page);
  await citeFirstLine(page, 'Still Chip Book');
  await editProjectionRow(page, 'duplicate');
  await reopenProject(page, 'Still Chip Book');

  const panel = page.getByTestId('agent-panel');
  const turn = panel.locator('.agent-turn').last();
  const chip = turn.getByTestId('citation-chip-c_1');
  await expect(chip).toHaveText('[1] ⚠ ambiguous', { timeout: 30000 });

  // The defect's geometry: the transcript at its bottom edge, the chip inside the scrollport, the layout settled.
  const body = panel.locator('.agent-body');
  await body.evaluate((node) => { node.scrollTop = node.scrollHeight; });
  await page.waitForTimeout(800);
  await body.evaluate((node) => { node.scrollTop = node.scrollHeight; });
  const before = await chip.boundingBox();
  expect(before).not.toBeNull();
  const bodyBox = await body.boundingBox();
  expect(bodyBox).not.toBeNull();
  // The chip is in the scrollport, or the geometry cannot reproduce the held finding and the test says so.
  expect(before!.y).toBeGreaterThanOrEqual(bodyBox!.y - 1);
  expect(before!.y + before!.height).toBeLessThanOrEqual(bodyBox!.y + bodyBox!.height + 1);

  // Hover opens the card; the chip does not move while it opens.
  await page.mouse.move(before!.x + before!.width / 2, before!.y + before!.height / 2);
  await expect(turn.locator('.citation-passage')).toBeVisible();
  const after = await chip.boundingBox();
  expect(after).not.toBeNull();
  expect(Math.abs(after!.y - before!.y)).toBeLessThanOrEqual(1);
  expect(Math.abs(after!.x - before!.x)).toBeLessThanOrEqual(1);

  // One click at the pre-hover position opens the picker — no re-aimed second click.
  await page.mouse.click(before!.x + before!.width / 2, before!.y + before!.height / 2);
  await expect(page.getByTestId('citation-evidence-picker')).toBeVisible();
});

test('a reopened Modern transcript settles with its end in view', async ({ page }) => {
  test.setTimeout(120000);
  // The panel snaps to the end at mount before the lazy transcript content is measurable; when the content then
  // finishes expanding, nothing re-snaps, so a reopened conversation used to stay scrolled away from its end.
  await page.addInitScript(() => {
    localStorage.setItem('caotang.interface', 'modern');
  });
  await fakeEndpoint(page, readThenCite);
  await useFakeEndpoint(page);
  await citeFirstLine(page, 'Bottom Snap Book');
  await reopenProject(page, 'Bottom Snap Book');

  const panel = page.getByTestId('agent-panel');
  const chip = panel.locator('.agent-turn').last().getByTestId('citation-chip-c_1');
  await expect(chip).toHaveText('[1]', { timeout: 30000 });
  const body = panel.locator('.agent-body');
  // Let the lazy transcript content finish rendering and expanding, then the end is in view — and stays so.
  await page.waitForTimeout(1500);
  const gap = async () => body.evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight);
  expect(await gap()).toBeLessThan(24);
  await page.waitForTimeout(1500);
  expect(await gap()).toBeLessThan(24);
});
