/**
 * Bold CJK in the contact sheet (storyboard.md §6, #253). The sheet's header title is set in bold, so a project named in Chinese
 * prints its name in Noto Sans Mono CJK SC Bold, which the app fetches from its own origin only for such a sheet (its common file,
 * when every character is in it); the shot text in the cards is the Regular. Neither has the synthetic stroke (`2 Tr`), which is
 * the fallback when the Bold cannot be read. The PDF's page streams are compressed, so they are inflated here and read as text.
 */

import { inflateSync } from 'node:zlib';

import type { Page } from '@playwright/test';

import { compileIn, CONTACT_SHEET, exportOnly, storyboardWithShot, watchFonts } from './export-support.js';
import { expect, test } from './test.js';

/** Every stream of the file that inflates, as text: the page content among them. */
function streamsOf(file: Buffer): string[] {
  const text = file.toString('latin1');
  const streams: string[] = [];
  for (let at = text.indexOf('stream\n'); at >= 0; at = text.indexOf('stream\n', at + 1)) {
    if (text.slice(at - 3, at) === 'end') continue;
    const start = at + 'stream\n'.length;
    const end = text.indexOf('\nendstream', start);
    if (end < 0) break;
    try {
      streams.push(inflateSync(file.subarray(start, end)).toString('latin1'));
    } catch {
      // A stream that is not Flate (a font program is, an image may not be) is not a page.
    }
  }
  return streams;
}


/** The text-showing lines of a page set in a font resource (`/NotoCjk`, `/NotoCjkBold`), each under the last `Tf` before it. */
function runsIn(lines: readonly string[], resource: string): string[] {
  return lines.filter((line, index) => line.endsWith(' Tj') && new RegExp(`^/${resource}-?\\d* `).test(lines.slice(0, index).reverse().find((before) => before.endsWith(' Tf')) ?? ''));
}

async function compileSheet(page: Page, project: string): Promise<{ file: Buffer; lines: string[] }> {
  await storyboardWithShot(page, project, { action: '草堂的早晨' });
  const file = (await compileIn(page, await exportOnly(page, 'Storyboard', CONTACT_SHEET))).bytes;
  const pageContent = streamsOf(file).find((stream) => stream.includes(' Tj') && stream.includes(' Tf')) ?? '';
  expect(pageContent).not.toBe('');
  return { file, lines: pageContent.split('\n') };
}

test('a contact sheet of a project named in Chinese prints the name in the Bold face, and the shot text in the cards in the Regular', async ({ page }) => {
  const fonts = watchFonts(page);
  const { file, lines } = await compileSheet(page, '草堂的早晨');
  // The header title is set in the Bold, with no stroke; the action line is set in the Regular.
  expect(runsIn(lines, 'NotoCjkBold').length).toBeGreaterThan(0);
  expect(runsIn(lines, 'NotoCjk').length).toBeGreaterThan(0);
  expect(lines).not.toContain('2 Tr');
  const pdf = file.toString('latin1');
  expect(pdf).toMatch(/\/BaseFont \/CAOTCB\+NotoSansMonoCJKsc-Bold/);
  expect(pdf).toMatch(/\/BaseFont \/CAOTCJ\+NotoSansMonoCJKsc-Regular/);
  expect(pdf).not.toContain('CIDFontType0');
  // Every character is in the common files, so those are the ones fetched.
  expect([...new Set(fonts)].sort()).toEqual(['NotoSansMonoCJKsc-Bold-common.woff', 'NotoSansMonoCJKsc-Regular-common.woff']);
});

test('a contact sheet with CJK only in the cards does not fetch the Bold', async ({ page }) => {
  const fonts = watchFonts(page);
  const { file, lines } = await compileSheet(page, 'The Lighthouse');
  expect(runsIn(lines, 'NotoCjkBold')).toHaveLength(0);
  expect(runsIn(lines, 'NotoCjk').length).toBeGreaterThan(0);
  expect(file.toString('latin1')).not.toContain('NotoSansMonoCJKsc-Bold');
  expect([...new Set(fonts)]).toEqual(['NotoSansMonoCJKsc-Regular-common.woff']);
});
