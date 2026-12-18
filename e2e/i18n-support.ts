/**
 * The interface-language picker helpers the i18n specs share (i18n-german.spec.ts, i18n-switch.spec.ts): Appearance opened by
 * its stable id, the radio that offers one catalogue, and `<html lang dir>` read from the document. Not a spec file: it is
 * imported.
 */

import type { Locator, Page } from '@playwright/test';

import { openSettings } from './support.js';

/** Opens Settings on the Appearance section; the button and the section are found by their stable ids, not their words. */
export function openAppearance(page: Page): Promise<Locator> {
  return openSettings(page, { via: 'testid', tab: 'appearance' });
}

/** The radio that offers the interface language `value`. */
export function languageRadio(settings: Locator, value: string): Locator {
  return settings.locator(`input[name="interface-language"][value="${value}"]`);
}

/** A root-attribute assertion, so a switch is read from the document the browser exposes. */
export async function documentLanguage(page: Page): Promise<{ lang: string; dir: string }> {
  return page.evaluate(() => ({ lang: document.documentElement.lang, dir: document.documentElement.dir }));
}
