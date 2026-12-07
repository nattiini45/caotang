/**
 * Modern's wallpaper choice (modern-interface.md §5.3, #1091): Settings › Appearance › Wallpaper offers the built-in pairs and a
 * picture of the writer's own. Only the chosen built-in's asset loads; a picture is kept in this browser only, and the glass over it
 * gets as dense as its text needs (app/wallpaper-glass.ts), from a dark picture in the light theme, while a pale one keeps the glass.
 */

import { expect, type Page } from '@playwright/test';

import { runStep, setUp, test } from './modern-walk.js';

/** Settings › Appearance › Wallpaper: from the palette inside a project, or from the projects screen's Settings button. */
async function openWallpaper(page: Page, from: 'project' | 'home' = 'project') {
  if (from === 'project') await runStep(page, { palette: 'Settings' });
  else await page.locator('.home').getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.getByTestId('settings');
  await settings.getByRole('button', { name: 'Appearance', exact: true }).click();
  return settings.getByTestId('wallpaper-choice');
}

const varOf = (page: Page, name: string): Promise<string> =>
  page.evaluate((property) => getComputedStyle(document.documentElement).getPropertyValue(property).trim(), name);

/** The wallpaper the stage draws: on the page's stage, or on the projects screen after a reload. */
const wallpaperImage = (page: Page): Promise<string> =>
  page.locator('[data-testid="modern-wallpaper"], .home').first().evaluate((element) => getComputedStyle(element).backgroundImage);

/** A plain picture of one colour, as a file chooser hands it over. */
async function picture(page: Page, name: string, colour: string): Promise<{ name: string; mimeType: string; buffer: Buffer }> {
  const base64 = await page.evaluate(async (fill) => {
    const canvas = new OffscreenCanvas(3200, 1800);
    const context = canvas.getContext('2d')!;
    context.fillStyle = fill;
    context.fillRect(0, 0, 3200, 1800);
    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  }, colour);
  return { name, mimeType: 'image/png', buffer: Buffer.from(base64, 'base64') };
}

test('a built-in wallpaper applies at once, loads only its own asset, and stays after a reload', { tag: '@modern' }, async ({ page }) => {
  const fetched: string[] = [];
  page.on('request', (request) => {
    const match = /wallpapers\/([a-z]+-(?:light|dark))/.exec(request.url());
    if (match !== null && request.resourceType() === 'image') fetched.push(match[1]!);
  });
  await setUp(page, 'scene', { scheme: 'light' });

  const choice = await openWallpaper(page);
  const group = choice.getByRole('radiogroup');
  await expect(group.getByRole('radio', { name: 'Harbour' })).toBeChecked();
  for (const name of ['Mountains', 'Dunes', 'Lake', 'Meadow', 'Tide']) await expect(group.getByRole('radio', { name })).toBeVisible();
  await group.getByRole('radio', { name: 'Tide' }).click();
  await expect(group.getByRole('radio', { name: 'Tide' })).toBeChecked();
  expect(await wallpaperImage(page)).toMatch(/tide-light[^)]*\.svg/);
  await page.keyboard.press('ArrowRight');
  await expect(group.getByRole('radio', { name: 'Harbour' })).toBeChecked();
  await group.getByRole('radio', { name: 'Lake' }).click();

  fetched.length = 0;
  await page.reload();
  await expect.poll(() => wallpaperImage(page)).toMatch(/lake-light[^)]*\.svg/);
  await expect.poll(() => fetched).toEqual(['lake-light']);
});

test('a dark picture thickens the light glass, a pale one keeps it, and removing the picture returns to the chosen built-in', { tag: '@modern' }, async ({ page }) => {
  // Two pictures are drawn, scaled and encoded at 3,200 × 1,800, and the app reloads between them.
  test.slow();
  await setUp(page, 'scene', { scheme: 'light' });
  const lightScrim = await varOf(page, '--m-scrim');
  const lightThick = await varOf(page, '--m-thick');
  const choice = await openWallpaper(page);
  await choice.getByRole('radio', { name: 'Dunes' }).click();

  const chooser = page.waitForEvent('filechooser');
  await choice.getByRole('button', { name: 'Use my own picture…' }).click();
  await (await chooser).setFiles(await picture(page, 'night.png', '#05060a'));
  await expect(page.locator('html')).toHaveAttribute('data-wallpaper', 'picture');
  await expect(choice.getByRole('radio', { name: 'My picture' })).toBeChecked();
  await expect(choice.getByRole('status')).toContainText('Glass over it is made as dense as the text needs');
  expect(await wallpaperImage(page)).toMatch(/^url\("blob:/);
  const alpha = (value: string): number => Number(/,\s*([\d.]+)\)$/.exec(value)?.[1]);
  expect(alpha(await varOf(page, '--m-scrim'))).toBeGreaterThan(alpha(lightScrim));
  expect(alpha(await varOf(page, '--m-thick'))).toBeGreaterThan(alpha(lightThick));

  const kept = await page.evaluate(() => JSON.parse(localStorage.getItem('caotang.modern.wallpaper.picture') ?? 'null') as { shown: boolean } | null);
  expect(kept?.shown).toBe(true);

  const again = page.waitForEvent('filechooser');
  await choice.getByRole('button', { name: 'Use another picture…' }).click();
  await (await again).setFiles(await picture(page, 'snow.png', '#fbfbfd'));
  await expect.poll(() => varOf(page, '--m-scrim')).toBe(lightScrim);
  expect(await varOf(page, '--m-thick')).toBe(lightThick);
  await expect(choice.locator('.form-message')).toBeEmpty();

  await page.reload();
  await expect.poll(() => wallpaperImage(page)).toMatch(/^url\("blob:/);

  const settings = await openWallpaper(page, 'home');
  await settings.getByRole('button', { name: 'Remove my picture' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-wallpaper', 'dunes');
  await expect(settings.getByRole('radio', { name: 'Dunes' })).toBeChecked();
  await expect(settings.getByRole('radio', { name: 'My picture' })).toHaveCount(0);
  expect(await wallpaperImage(page)).toMatch(/dunes-light[^)]*\.svg/);
});

test('Reduce transparency and More contrast keep working over a picture', { tag: '@modern' }, async ({ page, browserName }) => {
  await setUp(page, 'scene', { scheme: 'light', solid: true });
  const choice = await openWallpaper(page);
  const chooser = page.waitForEvent('filechooser');
  await choice.getByRole('button', { name: 'Use my own picture…' }).click();
  await (await chooser).setFiles(await picture(page, 'night.png', '#05060a'));
  await expect(page.locator('html')).toHaveAttribute('data-wallpaper', 'picture');
  const solid = await varOf(page, '--m-solid');
  expect(await varOf(page, '--mat-thick-bg')).toBe(solid);
  expect(await varOf(page, '--mat-glass-bg')).toBe(solid);
  await page.getByTestId('settings').getByRole('checkbox', { name: 'Reduce transparency' }).uncheck();
  expect(await varOf(page, '--mat-thick-bg')).not.toBe(solid);
  // The contrast preference is emulated through Chromium's DevTools protocol, as in modern-stage.spec.ts.
  if (browserName !== 'chromium') return;
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-contrast', value: 'more' }] });
  expect(await varOf(page, '--mat-thick-bg')).toBe(solid);
  expect(await varOf(page, '--scrim')).toBe(solid);
});
