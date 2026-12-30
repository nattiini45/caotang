import { expect, test, type Page } from '@playwright/test';

import {
  binderTitle,
  bodyOf,
  countOf,
  createProject,
  idbGet,
  idbPut,
  idOf,
  leaveProject,
  newScene,
  projectIdOf,
  reopenProject,
  waitForSaved,
} from './support.js';

/**
 * A stored review shown in place (editor-engine §15, review.md, issue #439): a document whose manifest holds a pending review opens with
 * the redline's marks on screen, and the entry follows each suggestion the writer settles.
 *
 * The entry is put where a redline's import leaves it — in the project's manifest, in the browser's own store — and the project is
 * reopened, so the marks come from what the project holds and not from anything the page was told. The review bar is the app's own, and the
 * project is opened in the default editor mode: a stored review is shown, and can be settled, whatever Settings > Writing says.
 */

const ACCEPTED = 'The harbour was silent and the tide was late.';
const REJECTED = 'The harbour was quiet and the tide was slow.';
const AUTHOR = 'A. Reviewer';
const DATE = '2026-01-05T09:00:00Z';

/** One document's pending review as the browser's store holds it, or `null` when it holds none. */
interface StoredEntry {
  readonly suggestions?: readonly { readonly kind?: string; readonly text?: string; readonly author?: string; readonly date?: string }[];
  readonly comments?: readonly unknown[];
}

async function storedEntry(page: Page, projectId: string | null, docId: string): Promise<StoredEntry | null> {
  const row = await idbGet<{ manifest?: { review?: Record<string, StoredEntry> } }>(page, 'caotang', 'projects', projectId ?? '');
  return row?.manifest?.review?.[docId] ?? null;
}

/**
 * Puts the entry a redline that reworded two words left against `body` into the manifest the browser's store holds for the project. Each
 * replacement is a deletion and an insertion at one offset into the stored body, which is the text with every pending change kept.
 */
async function seedReview(page: Page, projectId: string | null, docId: string, body: string): Promise<void> {
  const row = await idbGet<{ id: string; manifest: Record<string, unknown> }>(page, 'caotang', 'projects', projectId ?? '');
  if (row === undefined) throw new Error('the store holds no project row to write the review into');
  const silent = body.indexOf('silent');
  const late = body.indexOf('late');
  const entry = {
    suggestions: [
      { id: 's1', kind: 'delete', at: silent, text: 'quiet', author: AUTHOR, date: DATE },
      { id: 's2', kind: 'insert', at: silent, text: 'silent', author: AUTHOR, date: DATE },
      { id: 's3', kind: 'delete', at: late, text: 'slow', author: AUTHOR, date: DATE },
      { id: 's4', kind: 'insert', at: late, text: 'late', author: AUTHOR, date: DATE },
    ],
    comments: [],
  };
  await idbPut(page, 'caotang', 'projects', { ...row, manifest: { ...row.manifest, review: { [docId]: entry } } });
}

test('a stored review opens as marks, and the manifest follows each suggestion the writer settles', async ({ page }) => {
  await createProject(page, 'Redline Book');
  await newScene(page, 'The Friend', { text: ACCEPTED });
  const friend = await idOf(page, 'The Friend');
  const projectId = await projectIdOf(page);
  const body = (await bodyOf(page, friend)) ?? '';
  await leaveProject(page);
  await seedReview(page, projectId, friend, body);
  await reopenProject(page, 'Redline Book');
  await binderTitle(page, 'The Friend').click();

  // The redline's two reworded words are marked over the text the store holds, and opening them wrote nothing.
  const surface = page.getByRole('textbox', { name: 'Document text' });
  const bar = page.getByTestId('review-bar');
  await expect(bar).toContainText('2 suggestions pending review');
  await expect(surface.locator('del')).toContainText(['quiet', 'slow']);
  await expect(surface.locator('ins')).toContainText(['silent', 'late']);
  expect(await countOf(page, 'review.set')).toBe(0);

  // Put the first change back from the keyboard-reachable bar: the stored text becomes the reviewer's word, and the entry keeps the second.
  await surface.click();
  await surface.press('Control+Home');
  await bar.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(bar).toContainText('1 of 2');
  await bar.getByRole('button', { name: 'Reject', exact: true }).click();
  await expect(bar).toContainText('1 suggestion pending review');
  const oneRejected = `${REJECTED.replace('slow', 'late')}\n`;
  await expect.poll(() => bodyOf(page, friend)).toBe(oneRejected);
  await expect.poll(() => storedEntry(page, projectId, friend)).toMatchObject({
    suggestions: [
      { kind: 'delete', text: 'slow', author: AUTHOR, date: DATE },
      { kind: 'insert', text: 'late', author: AUTHOR, date: DATE },
    ],
  });

  // Keep the rest: nothing is pending, so the manifest holds no entry for the document at all.
  await bar.getByRole('button', { name: 'Accept all', exact: true }).click();
  await expect(bar).toHaveCount(0);
  await expect.poll(() => storedEntry(page, projectId, friend)).toBeNull();
  expect(await bodyOf(page, friend)).toBe(oneRejected);
});

test('a document with no entry opens as plain text: no marks, and no review command', async ({ page }) => {
  await createProject(page, 'Plain Book');
  await newScene(page, 'The Friend', { text: ACCEPTED });

  const surface = page.getByRole('textbox', { name: 'Document text' });
  await expect(surface).toHaveText(ACCEPTED);
  await expect(surface.locator('ins, del')).toHaveCount(0);
  await expect(page.getByTestId('review-bar')).toHaveCount(0);

  // Typing settles nothing, so nothing is written for it either.
  await surface.click();
  await page.keyboard.type('It was dusk. ');
  await waitForSaved(page);
  expect(await countOf(page, 'review.set')).toBe(0);
});
