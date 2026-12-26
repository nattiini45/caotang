import type { Page } from '@playwright/test';

/** The project's hall as its manifest holds it, read through the dev-only hook. */
export async function hallOf(page: Page): Promise<{ id: string; version: number; starter?: string } | null> {
  return page.evaluate(() => {
    const caotang = (globalThis as unknown as { __caotang?: { hall(): { id: string; version: number; starter?: string } | null } }).__caotang;
    return caotang?.hall() ?? null;
  });
}

/** The project's hooks as its manifest holds them, read through the dev-only hook: each one's name and the hall origin it may carry. */
export async function hooksOf(page: Page): Promise<readonly { id: string; name: string; origin?: string }[]> {
  return page.evaluate(() => {
    const caotang = (globalThis as unknown as { __caotang?: { hooks(): readonly { id: string; name: string; origin?: string }[] } }).__caotang;
    return caotang?.hooks() ?? [];
  });
}
