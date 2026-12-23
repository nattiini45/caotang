import { expect, type Locator, type Page } from '@playwright/test';

import { chooseInterfaceLanguage, createProject, waitForSaved } from './support.js';

type Shell = 'classic' | 'modern';

/** The goal composer's names in each interface language the goal specs run in. */
export const GOAL_WORDS = {
  en: {
    goal: 'Goal', intent: 'Goal intent', synopses: 'Every synopsis is filled', limit: 'Model-call limit', form: 'Run toward a goal',
    start: 'Start the goal', open: 'Open', approve: 'Approve',
  },
  de: {
    goal: 'Ziel', intent: 'Zielauftrag', synopses: 'Jede Synopsis ist ausgefüllt', limit: 'Limit für Modellaufrufe', form: 'Auf ein Ziel hinarbeiten',
    start: 'Das Ziel starten', open: 'Öffnen', approve: 'Genehmigen',
  },
} as const;

export async function createGoalScene(page: Page, title: string, shell: Shell, synopsis = false): Promise<void> {
  await createProject(page, title);
  if (shell === 'modern') {
    await page.getByRole('navigation', { name: 'Binder' }).getByRole('button', { name: 'Binder', exact: true }).click();
    await expect(page.getByTestId('modern-binder')).toHaveAttribute('data-state', 'open');
  }
  await page.getByRole('button', { name: 'Create Chapter 1' }).click();
  await page.getByRole('toolbar', { name: 'Binder actions' }).getByRole('button', { name: 'New document' }).click();
  await page.getByRole('textbox', { name: 'Rename Untitled' }).fill('Opening');
  await page.keyboard.press('Enter');
  await page.getByRole('textbox', { name: 'Document text' }).fill('The boat reached the harbour before dawn.');
  if (shell === 'modern') {
    await page.mouse.move(700, 450);
    await expect(page.getByTestId('modern-binder')).toHaveAttribute('data-state', 'closed');
  }
  if (synopsis) {
    if (shell === 'modern') {
      await page.keyboard.press('Control+k');
      const palette = page.getByRole('dialog', { name: 'Search and commands' });
      await palette.getByRole('combobox', { name: 'Search scenes, codex and commands' }).fill('Scene info');
      await palette.getByRole('option').filter({ has: page.locator('.modern-palette-label', { hasText: /^Scene info$/ }) }).first().click();
      const info = page.getByRole('dialog', { name: 'Scene info' });
      await info.getByRole('textbox', { name: 'Synopsis', exact: true }).fill('The boat returns.');
      await page.keyboard.press('Escape');
      await expect(info).toBeHidden();
    } else await page.getByRole('textbox', { name: 'Synopsis', exact: true }).fill('The boat returns.');
  }
  await waitForSaved(page);
}

/** Shows the agent: Modern's Control+J, Classic's Agent button. */
export async function openAgentIn(page: Page, shell: Shell): Promise<void> {
  if (shell === 'modern') await page.keyboard.press('Control+j');
  else await page.getByRole('button', { name: 'Agent', exact: true }).click();
}

/** Switches the interface to German from Settings › Appearance, opened from the scene toolbar's More menu in Modern. */
export async function switchToGerman(page: Page, shell: Shell): Promise<void> {
  if (shell === 'modern') {
    await page.getByRole('toolbar', { name: 'Scene' }).getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
  } else await page.getByTestId('open-settings').click();
  const settings = page.getByTestId('settings');
  await settings.locator('[data-section="appearance"]').click();
  await chooseInterfaceLanguage(page, settings, 'de');
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await page.keyboard.press('Escape');
  await expect(settings).toBeHidden();
}

/** Reloads to the projects screen and opens `title` by its row's Open button, named `open`. */
export async function reopenByRow(page: Page, title: string, open = 'Open'): Promise<void> {
  await page.reload();
  await page.getByRole('listitem').filter({ hasText: title }).getByRole('button', { name: open, exact: true }).click();
}

/** The element's computed colour `properties`, each resolved by a canvas to [r, g, b, a] with 0–255 channels. */
export async function rgbaOf(element: Locator, properties: readonly string[]): Promise<number[][]> {
  return element.evaluate((node, names) => {
    const style = getComputedStyle(node);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d');
    if (context === null) throw new Error('The contrast check needs a canvas.');
    return names.map((name) => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = style.getPropertyValue(name);
      context.fillRect(0, 0, 1, 1);
      return [...context.getImageData(0, 0, 1, 1).data];
    });
  }, properties);
}

/** The WCAG contrast of `foreground` ([r, g, b] 0–255, with an optional alpha 0–1) composited over the opaque `background`. */
export function contrastOver(foreground: readonly number[], background: readonly number[]): number {
  const alpha = foreground[3] ?? 1;
  const luminance = (channels: readonly number[]) => channels.map((channel) => channel / 255)
    .map((channel) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
    .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index]!, 0);
  const shown = luminance(foreground.slice(0, 3).map((channel, index) => channel * alpha + background[index]! * (1 - alpha)));
  const behind = luminance(background.slice(0, 3));
  return (Math.max(shown, behind) + 0.05) / (Math.min(shown, behind) + 0.05);
}
