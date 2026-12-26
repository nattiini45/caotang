import { chooseInterfaceLanguage, closeSettings, openSettings } from './support.js';
import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './test.js';
import { fakeEndpoint, useFakeEndpoint } from './endpoint.js';
import { discussPassage, FIRST_LINE, openShelf } from './source-shelf-flow.js';
import { win } from './windows/windows-support.js';

async function visibleTurnLines(page: Page): Promise<number> {
  return page.locator('.agent-body').evaluate((body) => {
    const bounds = body.getBoundingClientRect();
    return Math.max(0, ...Array.from(body.querySelectorAll('.agent-turn')).map((turn) => {
      const box = turn.getBoundingClientRect();
      const style = getComputedStyle(turn);
      const line = Number.parseFloat(style.lineHeight) || Number.parseFloat(style.fontSize) * 1.5;
      return Math.max(0, Math.min(box.bottom, bounds.bottom) - Math.max(box.top, bounds.top)) / line;
    }));
  });
}

for (const variant of [
  { shell: 'modern', language: 'en', width: 1280, height: 900, theme: 'dark' },
  { shell: 'modern', language: 'de', width: 390, height: 844, theme: 'light' },
  { shell: 'classic', language: 'en', width: 1280, height: 900, theme: 'light' },
  { shell: 'classic', language: 'de', width: 390, height: 844, theme: 'dark' },
] as const) {
  test(`${variant.shell} ${variant.language} context stays bounded in default and opened states`, { tag: variant.shell === 'modern' ? '@modern' : [] }, async ({ page }, testInfo) => {
    await page.addInitScript(({ shell, theme }) => {
      localStorage.setItem('caotang.interface', shell);
      localStorage.setItem('caotang.theme', theme);
    }, variant);
    await fakeEndpoint(page, () => JSON.stringify({ reply: 'Answered.' }));
    await useFakeEndpoint(page);
    await page.getByRole('button', { name: 'Check for continuity problems', exact: true }).click();
    const panel = page.getByTestId('agent-panel');
    await expect(panel).toHaveAttribute('data-state', 'idle');
    if (variant.language === 'de') {
      if (variant.shell === 'modern') await page.getByTestId('agent-close').click();
      const settings = await openSettings(page, { shell: variant.shell, tab: 'appearance' });
      await chooseInterfaceLanguage(page, settings, 'de');
      await expect(page.locator('html')).toHaveAttribute('lang', 'de');
      await closeSettings(settings);
      if (variant.shell === 'modern') await page.keyboard.press('Control+j');
    }
    await page.setViewportSize({ width: variant.width, height: variant.height });
    const input = panel.getByRole('combobox', { name: variant.language === 'de' ? 'Absicht' : 'Intent' });
    await input.fill('Consider @Storm');
    await expect(page.getByTestId('command-menu').getByRole('option')).toHaveCount(1);
    await input.press('Enter');
    const request = panel.getByTestId('request-context');
    await expect(request).toHaveAttribute('aria-busy', 'false');
    await expect(request.locator('details.context-preview')).not.toHaveAttribute('open');
    await expect(request.locator('details.context-accounting')).not.toHaveAttribute('open');
    if (variant.shell === 'modern') await expect.poll(() => visibleTurnLines(page)).toBeGreaterThanOrEqual(3);
    await page.screenshot({ path: testInfo.outputPath(`context-${variant.shell}-${variant.language}-${variant.width}-default.png`) });
    await request.locator('details.context-preview > summary').click();
    await expect(request.locator('details.context-preview')).toHaveAttribute('open', '');
    await request.locator('details.context-accounting > summary').click();
    await expect(request.locator('details.context-accounting')).toHaveAttribute('open', '');
    await expect(request.locator('.context-layers')).toBeVisible();
    await request.locator('.context-layers > li').first().scrollIntoViewIfNeeded();
    await expect(request.locator('.context-layers > li').first()).toBeInViewport();
    if (variant.shell === 'modern') await expect.poll(() => visibleTurnLines(page)).toBeGreaterThanOrEqual(3);
    const context = panel.locator('.composer-context');
    await expect.poll(() => context.evaluate((element) => element.clientHeight)).toBeLessThanOrEqual(Math.min(variant.height * 0.3, 256));
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`context-${variant.shell}-${variant.language}-${variant.width}-opened.png`) });
  });
}

test('context options show a document path or a codex type instead of storage IDs', async ({ page }) => {
  await fakeEndpoint(page, () => JSON.stringify({ reply: 'Answered.' }));
  await useFakeEndpoint(page);
  await page.getByRole('button', { name: 'Check for continuity problems', exact: true }).click();
  await expect(page.getByTestId('agent-panel')).toHaveAttribute('data-state', 'idle');
  const input = page.getByRole('combobox', { name: 'Intent' });
  for (const [query, description] of [['Landing', 'Manuscript / Chapter 1'], ['Elena', 'Character']]) {
    await input.fill(`Consider @${query}`);
    const option = page.getByRole('listbox', { name: 'Context to include' }).getByRole('option');
    await expect(option).toHaveCount(1);
    await expect(option).toContainText(description!);
    const id = await option.getAttribute('data-context-id');
    expect(id).toBeTruthy();
    await expect(option).not.toContainText(id!);
  }
});

for (const width of [390, 1440]) {
  test(`Modern Rewind labels and consequences fit at ${width}px`, { tag: '@modern' }, async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('caotang.interface', 'modern'));
    await page.goto('/');
    await page.getByRole('button', { name: 'Fill in the synopses', exact: true }).click();
    const panel = page.getByTestId('agent-panel');
    await panel.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(panel.getByTestId('checkpoint')).toBeVisible();
    await page.setViewportSize({ width, height: 900 });
    const menu = panel.getByTestId('turn-menu').last();
    const toggle = menu.locator('.turn-menu-toggle');
    await expect(toggle).toHaveText('Turn actions');
    expect(await toggle.evaluate((element) => element.scrollWidth <= element.clientWidth && getComputedStyle(element).whiteSpace === 'nowrap')).toBe(true);
    await toggle.focus();
    await page.keyboard.press('Enter');
    const options = menu.getByRole('group');
    await expect(options).toBeVisible();
    expect(await options.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const body = element.closest('.agent-body')!.getBoundingClientRect();
      return box.left >= body.left && box.right <= body.right && element.scrollWidth <= element.clientWidth &&
        Array.from(element.querySelectorAll('button, span')).every((node) => node.scrollWidth <= node.clientWidth);
    })).toBe(true);
    await page.keyboard.press('Escape');
    await expect(options).toHaveCount(0);
    await expect(toggle).toBeFocused();
    await toggle.click();
    await menu.getByRole('button', { name: /^Restore both/ }).click();
    await expect(page.getByRole('dialog', { name: 'Restore the project and rewind the conversation?' })).toBeVisible();
  });
}

/** Waits out the estimate's arrival, one update of it and its going, with \`input\` already holding a request. */
async function estimateComesAndGoes(panel: Locator, input: Locator): Promise<void> {
  const estimate = panel.getByTestId('request-context');
  await expect(estimate).toHaveAttribute('aria-busy', 'false');
  // The replacement estimate can be ready before a poll looks, so the page records that it was busy.
  const update = await estimate.evaluateHandle((element) => {
    const seen = { busy: false };
    new MutationObserver((changes) => {
      if (element.getAttribute('aria-busy') === 'true' || changes.some((change) => change.oldValue === 'true')) seen.busy = true;
    }).observe(element, { attributeFilter: ['aria-busy'], attributeOldValue: true });
    return seen;
  });
  await input.fill('Cite the first line of the page, and say in a sentence or two what else supports it.');
  await expect.poll(() => update.evaluate((seen) => seen.busy)).toBe(true);
  await expect(estimate).toHaveAttribute('aria-busy', 'false');
  await input.fill('');
  await expect(estimate).toHaveCount(0);
}

/**
 * Records every place the Intent box and the controls beside it take from now on. Layout offsets, less any scrolling, not
 * screen boxes: the window grows open on a transform, which moves what is drawn and nothing in the layout.
 */
async function watchControls(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const seen = new Set<string>();
    (window as unknown as { controlPlaces: Set<string> }).controlPlaces = seen;
    const place = (element: HTMLElement): string => {
      let x = 0;
      let y = 0;
      for (let node: HTMLElement | null = element; node !== null; node = node.offsetParent as HTMLElement | null) {
        x += node.offsetLeft;
        y += node.offsetTop;
      }
      for (let node = element.parentElement; node !== null; node = node.parentElement) {
        x -= node.scrollLeft;
        y -= node.scrollTop;
      }
      return `${x},${y} ${element.offsetWidth}x${element.offsetHeight}`;
    };
    const sample = (): void => {
      const form = document.querySelector<HTMLElement>('.agent-intent');
      if (form !== null && form.offsetWidth > 0) seen.add(Array.from(form.querySelectorAll<HTMLElement>('input, button'), place).join(' | '));
    };
    const eachFrame = (): void => {
      sample();
      requestAnimationFrame(eachFrame);
    };
    // A busy machine can go seconds without drawing a frame, so every change to the document is sampled as well.
    new MutationObserver(sample).observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
    eachFrame();
  });
  return () => page.evaluate(() => [...(window as unknown as { controlPlaces: Set<string> }).controlPlaces]);
}

for (const variant of [
  { shell: 'modern', language: 'en', width: 1600, height: 1000, entry: 'discuss' },
  { shell: 'modern', language: 'de', width: 390, height: 844, entry: 'shortcut' },
  { shell: 'classic', language: 'de', width: 1280, height: 900, entry: 'shortcut' },
  { shell: 'classic', language: 'en', width: 390, height: 844, entry: 'discuss' },
] as const) {
  test(`${variant.shell} ${variant.language} at ${variant.width}px keeps Send in place while the estimate arrives, changes and goes (${variant.entry})`, { tag: variant.shell === 'modern' ? '@modern' : [] }, async ({ page }) => {
    await page.addInitScript((shell) => localStorage.setItem('caotang.interface', shell), variant.shell);
    await fakeEndpoint(page, () => JSON.stringify({ reply: 'Answered.' }));
    await useFakeEndpoint(page);
    await openShelf(page, 'Steady Send Book');
    await expect(page.locator('.source-text-layer')).toContainText(FIRST_LINE, { timeout: 15000 });
    if (variant.language === 'de') {
      const settings = await openSettings(page, { shell: variant.shell, tab: 'appearance' });
      await chooseInterfaceLanguage(page, settings, 'de');
      await expect(page.locator('html')).toHaveAttribute('lang', 'de');
      await closeSettings(settings);
    }
    await page.setViewportSize({ width: variant.width, height: variant.height });
    // Narrowed after load, Modern fetches its narrow layout and stylesheet; a phone has them before its first frame.
    if (variant.shell === 'modern' && variant.width < 960) await expect(page.getByTestId('modern-narrow-scrim')).toBeAttached();
    const places = await watchControls(page);
    const panel = page.getByTestId('agent-panel');
    const input = page.getByRole('combobox', { name: variant.language === 'de' ? 'Absicht' : 'Intent' });
    if (variant.entry === 'discuss') await discussPassage(page);
    else {
      if (variant.shell === 'modern') await page.keyboard.press('Control+j');
      else await panel.locator('.agent-toggle').click();
      await input.fill('Cite the first line.');
    }
    await estimateComesAndGoes(panel, input);
    expect(await places()).toHaveLength(1);
  });
}

for (const variant of [
  { language: 'de', width: 1440 },
  { language: 'de', width: 1280 },
  { language: 'en', width: 1280 },
] as const) {
  test(`modern ${variant.language} at ${variant.width}x900 shows the whole estimate, clear of the Intent box`, { tag: '@modern' }, async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('caotang.interface', 'modern'));
    await fakeEndpoint(page, () => JSON.stringify({ reply: 'Answered.' }));
    await useFakeEndpoint(page);
    await openShelf(page, 'Steady Send Book');
    if (variant.language === 'de') {
      const settings = await openSettings(page, { shell: 'modern', tab: 'appearance' });
      await chooseInterfaceLanguage(page, settings, 'de');
      await closeSettings(settings);
    }
    await page.setViewportSize({ width: variant.width, height: 900 });
    await page.keyboard.press('Control+j');
    const panel = page.getByTestId('agent-panel');
    const input = page.getByRole('combobox', { name: variant.language === 'de' ? 'Absicht' : 'Intent' });
    await input.fill('Cite the first line.');
    await expect(panel.getByTestId('request-context')).toHaveAttribute('aria-busy', 'false');
    const context = panel.locator('.composer-context');
    await expect.poll(() => context.evaluate((element) => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(0);
    // The ring reaches 5 px past the box: its 3 px width at a 2 px offset.
    await expect.poll(async () => (await input.boundingBox())!.y - await context.evaluate((element) => element.getBoundingClientRect().bottom)).toBeGreaterThan(5);
    const places = await watchControls(page);
    const preview = context.locator('details.context-preview > summary');
    await preview.click();
    await context.locator('details.context-accounting > summary').click();
    await preview.click();
    await expect(context.locator('details.context-preview')).not.toHaveAttribute('open');
    await expect.poll(() => context.evaluate((element) => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(0);
    expect(await places()).toHaveLength(1);
  });
}

test("the windowed desktop's short home agent keeps Send inside the window with the request preview open", { tag: '@modern' }, async ({ page }) => {
  await fakeEndpoint(page, () => JSON.stringify({ reply: 'Answered.' }));
  await useFakeEndpoint(page);
  await page.evaluate(() => {
    localStorage.setItem('caotang.interface', 'modern');
    localStorage.setItem('caotang.modern.windows', 'on');
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const agent = win(page, 'agent');
  await agent.getByRole('combobox', { name: 'Intent' }).fill('Cite the first line.');
  const send = agent.getByRole('button', { name: 'Send', exact: true });
  const estimate = agent.getByTestId('request-context');
  await expect(estimate).toHaveAttribute('aria-busy', 'false');
  await estimate.locator('details.context-preview > summary').click();
  await estimate.locator('details.context-accounting > summary').click();
  await expect(estimate.locator('.context-layers')).toBeVisible();
  // At this height the window is about 320 px tall.
  await page.setViewportSize({ width: 1440, height: 420 });
  await expect(send).toBeInViewport({ ratio: 1 });
  const places = await watchControls(page);
  await estimateComesAndGoes(agent, agent.getByRole('combobox', { name: 'Intent' }));
  expect(await places()).toHaveLength(1);
});

for (const host of ['home agent', 'project agent'] as const) {
  test(`the windowed desktop's ${host} keeps Send in place while the estimate arrives, changes and goes`, { tag: '@modern' }, async ({ page }) => {
    await fakeEndpoint(page, () => JSON.stringify({ reply: 'Answered.' }));
    await useFakeEndpoint(page);
    await page.evaluate(() => {
      localStorage.setItem('caotang.interface', 'modern');
      localStorage.setItem('caotang.modern.windows', 'on');
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    if (host === 'project agent') {
      await page.getByLabel('Project name').fill('Steady Send Book');
      await page.getByRole('button', { name: 'Create project' }).click();
      await expect(win(page, 'binder')).toBeVisible();
      // The storage notice above the desktop, where a browser shows one, is taller than its loading line: it moves every window down.
      await expect(page.getByText('Loading Browser storage…')).toHaveCount(0);
      await page.keyboard.press('Control+j');
    }
    const agent = win(page, 'agent');
    const input = agent.getByRole('combobox', { name: 'Intent' });
    await expect(input).toBeEnabled();
    const places = await watchControls(page);
    await input.fill('Cite the first line.');
    await estimateComesAndGoes(agent, input);
    expect(await places()).toHaveLength(1);
  });
}
