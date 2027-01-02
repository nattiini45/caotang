/* global process, console, URL */
/**
 * Rasterises the brand mark into the PNG icons the web app manifest names (docs/architecture/mobile.md §7).
 *
 * The source is the app's own icon, site/favicon.svg, drawn by the Playwright Chromium already installed for the end-to-end
 * suite at exact sizes. No dependency is added and no service is called. The manifest needs a 192 px and a 512 px icon with
 * the mark as drawn, and a 512 px maskable one: a platform crops a maskable icon to its own shape, so its mark sits in the
 * central 80% of a full-bleed tile, with no rounded corners of its own for the mask to cut across.
 *
 * The PNGs are stored as base64 text in icons.json beside this script: a binary file under apps/ is refused by
 * test/searchable-sources.test.ts, which keeps every file under apps/ searchable by ripgrep. tools/vite-plugin-pwa.mjs
 * decodes them into the web build only.
 *
 * Run: node apps/desktop/src/pwa/rasterise-icons.mjs --write
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const SOURCE = fileURLToPath(new URL('../../../../site/favicon.svg', import.meta.url));
/** The ink and the paper of the favicon: the maskable tile is full bleed in the mark's own blue. */
const BRAND_BLUE = '#2c5d8f';

/** The mark with no tile of its own, for the maskable icon: the paths only, scaled into the central 80%. */
function innerPathsOf(svg) {
  const inner = svg.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>[\s\S]*$/, '');
  const withoutTile = inner.replace(/<rect\b[^>]*\/>/u, '');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="${BRAND_BLUE}"/><g transform="translate(32 32) scale(0.8) translate(-32 -32)">${withoutTile}</g></svg>`;
}

/** The icon at one pixel size, rendered by Chromium and returned as PNG bytes. */
async function render(page, svg, size) {
  await page.setViewportSize({ width: size, height: size });
  const sized = svg.replace('<svg ', `<svg width="${size}" height="${size}" `);
  await page.setContent(`<!doctype html><html><body style="margin:0;background:transparent">${sized}</body></html>`);
  return page.screenshot({ type: 'png', omitBackground: true });
}

const any = readFileSync(SOURCE, 'utf8').trim();
const maskable = innerPathsOf(any);
const icons = [
  { file: 'icon-192.png', svg: any, size: 192 },
  { file: 'icon-512.png', svg: any, size: 512 },
  { file: 'icon-maskable-512.png', svg: maskable, size: 512 },
];

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  const encoded = {};
  for (const icon of icons) {
    const png = await render(page, icon.svg, icon.size);
    encoded[icon.file] = png.toString('base64');
    console.log(`${icon.file}: ${png.length} bytes at ${icon.size}x${icon.size}`);
  }
  if (process.argv.includes('--write')) {
    const document = { source: 'site/favicon.svg', writtenBy: 'node apps/desktop/src/pwa/rasterise-icons.mjs --write', icons: encoded };
    writeFileSync(HERE + 'icons.json', JSON.stringify(document, null, 2) + '\n', 'utf8');
    console.log(`wrote ${HERE}icons.json`);
  }
} finally {
  await browser.close();
}
