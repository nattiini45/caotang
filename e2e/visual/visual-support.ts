import type { Locator, Page } from '@playwright/test';

/** What a screenshot masks because it changes from run to run: the times shown and the save indicator. Not a spec file: it is imported. */
export function masks(page: Page): Locator[] {
  return [page.locator('time'), page.getByTestId('save-state')];
}
