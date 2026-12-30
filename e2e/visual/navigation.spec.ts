import { expect, test } from '@playwright/test';

import { createProject, showInkSource, waitForSaved } from '../support.js';
import { blur, shot, still } from './still.js';

for (const kind of ['screenplay', 'dialogue'] as const) {
  test(`Modern document modes: ${kind}`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await still(page, { scheme: 'light', shell: 'modern' });
    await createProject(page, 'The Ferry');
    await page.getByTestId('new-menu').click();
    await page.getByTestId(`new-${kind}`).click();
    const bar = page.getByTestId('modern-top-ornament');
    const sourceMode = kind === 'screenplay' ? 'Source' : 'Ink';
    await bar.getByRole('radio', { name: sourceMode, exact: true }).click();
    if (kind === 'dialogue') await showInkSource(page);
    await page.getByRole('textbox', { name: kind === 'screenplay' ? 'Fountain source' : 'Ink source' }).fill(
      kind === 'screenplay' ? 'INT. FERRY - DAY\n\nThe last passenger waits by the rail.' : '-> start\n=== start ===\nMara: Is this the last ferry?\n* [Stay] -> END\n',
    );
    await waitForSaved(page);
    await bar.getByRole('radio', { name: kind === 'screenplay' ? 'Script' : 'Graph', exact: true }).click();
    const banner = page.getByTestId('storage-banner');
    if (await banner.isVisible()) await banner.getByRole('button', { name: 'Dismiss', exact: true }).click();
    await page.mouse.move(1300, 450);
    await blur(page);
    await shot(page, `modern-light-glass-document-${kind}`);
    if (kind === 'screenplay') {
      await page.setViewportSize({ width: 390, height: 844 });
      // The narrow layout's panels are a chunk of their own, fetched below 960 px and not before (modern-shell.tsx, §13), so a window
      // narrowed after it opened holds "Loading the binder…" over the bottom ornament until that chunk arrives: an opaque capsule at the
      // foot of the page, drawn by the boundary around the panels. A capture taken inside that window holds the capsule's pixels instead
      // of the tab bar's (#881). Since #698 the drawer is the shared tree's rail, in the page but hidden until that chunk is in
      // (modernDrawerRail), so its being attached says nothing; the scrim is that chunk's own, and is in the page once it has rendered.
      await expect(page.getByTestId('modern-narrow-scrim')).toHaveCount(1);
      await shot(page, 'modern-light-glass-document-screenplay-narrow');
    }
  });
}
