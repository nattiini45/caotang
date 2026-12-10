/** The interface language and formatter locale a case runs in. Hooks as in env.ts. */
import { afterEach, beforeEach } from 'vitest';

import { pinFormatLocale } from '../../src/i18n/locale.js';
import { activateEnglish } from '../../src/i18n/runtime.js';

/**
 * Activates the English catalogue before each case. `after: true` also switches back after each case, for a file whose cases
 * leave another language active; `before: false` keeps only that.
 */
export function setupEnglish(options: { readonly before?: boolean; readonly after?: boolean } = {}): void {
  if (options.before !== false) beforeEach(() => activateEnglish());
  if (options.after === true) afterEach(() => activateEnglish());
}

/** Pins the formatter locale to `tag` for each case, and unpins it after. */
export function setupFormatLocale(tag: string): void {
  beforeEach(() => pinFormatLocale(tag));
  afterEach(() => pinFormatLocale(undefined));
}
