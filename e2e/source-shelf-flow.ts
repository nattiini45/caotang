import { expect, type Locator, type Page } from '@playwright/test';

import { longSourcePdfFixtureBytes, scanSourcePdfFixtureBytes, sourcePdfFixtureBytes, twoPageSourcePdfFixtureBytes } from '../apps/desktop/test/source-pdf/fixture.js';

import { fakeEndpoint, planThenAnswer, useFakeEndpoint as configureEndpoint, type FakeRequest } from './endpoint.js';
import type { ChosenFile } from './import-support.js';
import { createProject } from './support.js';

/**
 * What the Sources shelf specs share (sources-and-evidence.md): the repository's PDF fixtures, a project with them on the shelf, a
 * passage selected in the reader's text layer and its context menu, the provider POSTs counted, and the pinned source's id.
 * Not a spec file: it is imported.
 */

function pdf(name: string, bytes: Uint8Array): ChosenFile {
  return { name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) };
}

export const STUDY = pdf('study.pdf', sourcePdfFixtureBytes());
export const SCAN = pdf('scan.pdf', scanSourcePdfFixtureBytes());
export const CHAPTERS = pdf('chapters.pdf', twoPageSourcePdfFixtureBytes());
export const TWO_PAGES = pdf('two-pages.pdf', twoPageSourcePdfFixtureBytes());
export const LONG = pdf('long.pdf', longSourcePdfFixtureBytes());

/** The study's first line, which the reader's text layer shows once it is imported. */
export const FIRST_LINE = 'The first line of the page.';

/** The shelf's file input. */
export function shelfInput(page: Page): Locator {
  return page.getByTestId('sources-file-input').locator('input[type="file"]');
}

/** A new project named `project`, its Sources shelf shown, with `files` (none: nothing) chosen on its file input. */
export async function openShelf(page: Page, project: string, files: readonly ChosenFile[] = [STUDY]): Promise<void> {
  await createProject(page, project);
  await page.locator('#center-sources').click();
  if (files.length > 0) await shelfInput(page).setInputFiles([...files]);
}

/** Where a selection in the text layer starts and ends: a whole span by default, or `start`…`end` in its text, ending in `endSpan`. */
export interface PassageRange {
  readonly span?: number;
  readonly start?: number;
  readonly end?: number;
  readonly endSpan?: number;
}

/** Selects a passage in the reader's text layer, as a writer's drag does: one span (`range`), or the whole page's text. */
export async function selectPassage(page: Page, range: PassageRange | 'page' = {}): Promise<void> {
  const target = range === 'page' ? page.locator('.source-text-layer') : page.locator('.source-text-layer span').nth(range.span ?? 0);
  await target.evaluate((node, at) => {
    const selected = document.createRange();
    if (at === 'page' || at.end === undefined) selected.selectNodeContents(node);
    else {
      const last = at.endSpan === undefined ? node : node.parentElement?.children[at.endSpan];
      selected.setStart(node.firstChild!, at.start ?? 0);
      selected.setEnd(last!.firstChild!, at.end);
    }
    const selection = globalThis.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(selected);
  }, range);
}

/** Opens the text layer's context menu from the keyboard (Shift+F10) and chooses `item`. */
export async function pageMenu(page: Page, item: 'Highlight' | 'Discuss selection'): Promise<void> {
  await page.locator('.source-text-layer').evaluate((node) => node.focus());
  await page.keyboard.press('Shift+F10');
  const choice = page.getByRole('menuitem', { name: item });
  await expect(choice).toBeVisible();
  await choice.click();
}

/** Discusses a passage of the open source: selected, then Discuss selection from the context menu. */
export async function discussPassage(page: Page, range: PassageRange | 'page' = {}): Promise<void> {
  await selectPassage(page, range);
  await pageMenu(page, 'Discuss selection');
}

/** A new project with the study on its shelf, its first line discussed, so its source is pinned. */
export async function importAndDiscuss(page: Page, project: string): Promise<void> {
  await openShelf(page, project);
  await expect(page.locator('.source-text-layer')).toContainText(FIRST_LINE);
  await discussPassage(page);
}

/**
 * A configured, reachable fake provider whose POSTs are counted, so "nothing is sent" is asserted against it rather than against the
 * turns on screen. The setup's own readiness probe is the one legitimate POST, so the count starts once the endpoint is configured.
 */
export async function countProviderPosts(page: Page): Promise<() => number> {
  let posts = 0;
  await fakeEndpoint(page, planThenAnswer({ steps: [] }));
  await page.route('https://127.0.0.1:5999/**', async (route) => {
    if (route.request().method() === 'POST') posts += 1;
    await route.fallback();
  });
  await configureEndpoint(page);
  posts = 0;
  return () => posts;
}

/** The pinned source's id, as the pin envelope in the assembled context names it (§4.1), or `*`. */
export function sourceIdIn(request: FakeRequest): string {
  return /Source id: (s_[A-Za-z0-9_-]+)\./.exec(`${request.system}\n${request.user}`)?.[1] ?? '*';
}
