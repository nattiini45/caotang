/**
 * A WebP picture on the storyboard contact sheet (storyboard.md §6). The PDF library embeds PNG and JPEG only, so the app decodes
 * the WebP on a canvas and hands the PDF a PNG. The app's CSP refuses WebAssembly, so no decoder runs in the page: the page is
 * checked for a CSP violation as well as for the picture in the file.
 */

import type { Page } from '@playwright/test';

import { webpFixture } from '../packages/exporter/test/webp-fixtures.js';
import { compileIn, CONTACT_SHEET, exportOnly, storyboardWithShot } from './export-support.js';
import { expect, test } from './test.js';

const PROJECT = 'Picture Book';
const fixture = (name: 'lossy' | 'alpha'): Buffer => Buffer.from(webpFixture(name));

/** A storyboard with one shot whose picture is `file`, chosen from the desktop. */
async function storyboardWithPicture(page: Page, name: string, mimeType: string, buffer: Buffer): Promise<void> {
  await storyboardWithShot(page, PROJECT, { picture: { name, mimeType, buffer } });
}

/** Compiles the storyboard as a contact sheet and gives the file as text, every byte of it ASCII. */
async function compileSheet(page: Page): Promise<string> {
  return (await compileIn(page, await exportOnly(page, 'Storyboard', CONTACT_SHEET))).text('latin1');
}

test('a WebP picture on a shot is drawn on the contact sheet as one image, with no change to the CSP', async ({ page }) => {
  const violations: string[] = [];
  page.on('console', (message) => {
    if (/Content Security Policy|wasm/i.test(message.text())) violations.push(message.text());
  });
  await storyboardWithPicture(page, 'frame.webp', 'image/webp', fixture('lossy'));
  const pdf = await compileSheet(page);

  expect(pdf.startsWith('%PDF-')).toBe(true);
  expect(pdf.match(/\/Subtype \/Image/g)).toHaveLength(1);
  // The picture is 96 × 64 pixels, below the cap for its card, so it is embedded at its own size.
  expect(pdf).toMatch(/\/Width 96\b/);
  expect(pdf).toMatch(/\/Height 64\b/);
  expect(violations).toEqual([]);
});

test('a WebP picture with transparency is drawn with its alpha as a soft mask', async ({ page }) => {
  await storyboardWithPicture(page, 'frame.webp', 'image/webp', fixture('alpha'));
  const pdf = await compileSheet(page);

  expect(pdf).toMatch(/\/Width 64\b/);
  expect(pdf).toContain('/SMask');
});
