import type { Page } from '@playwright/test';

/** The project's hall as its manifest holds it, read through the dev-only hook. */
export async function hallOf(page: Page): Promise<{ id: string; version: number; starter?: string } | null> {
  return page.evaluate(() => {
    const caotang = (globalThis as unknown as { __caotang?: { hall(): { id: string; version: number; starter?: string } | null } }).__caotang;
    return caotang?.hall() ?? null;
  });
}
