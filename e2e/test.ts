import { test as base } from '@playwright/test';
import { modernWebkitBudget } from './test-budget.js';

export { expect } from '@playwright/test';

/**
 * What a spec asks the page to start with, written to local storage before every load of the page (`test.use({ shell: 'modern' })`).
 * Unset, nothing is written, so the Classic pin (classic-pin.ts) and the app's own defaults stand. Only the `page` fixture gets them:
 * a spec that opens its own context writes its own.
 */
export interface StoredPreferences {
  /** `caotang.interface`: which shell opens. */
  readonly shell: 'classic' | 'modern' | undefined;
  /** `caotang.theme`. */
  readonly theme: 'light' | 'dark' | undefined;
  /** `caotang.pseudo` set to `'1'`: the pseudo-locale catalogue a development build offers (i18n/language.ts). */
  readonly pseudo: boolean;
}

export const test = base.extend<StoredPreferences & { modernBudget: void }>({
  shell: [undefined, { option: true }],
  theme: [undefined, { option: true }],
  pseudo: [false, { option: true }],
  page: async ({ page, shell, theme, pseudo }, provide) => {
    const stored: [string, string][] = [];
    if (shell !== undefined) stored.push(['caotang.interface', shell]);
    if (theme !== undefined) stored.push(['caotang.theme', theme]);
    if (pseudo) stored.push(['caotang.pseudo', '1']);
    if (stored.length > 0) {
      await page.addInitScript((entries) => {
        for (const [key, value] of entries) localStorage.setItem(key, value);
      }, stored);
    }
    await provide(page);
  },
  modernBudget: [async ({ browserName }, use, testInfo) => {
    const timeout = modernWebkitBudget(browserName, testInfo.tags, testInfo.timeout);
    if (timeout !== testInfo.timeout) testInfo.setTimeout(timeout);
    await use();
  }, { auto: true }],
});
