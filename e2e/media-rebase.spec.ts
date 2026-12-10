/**
 * The media views after an undo (screenplay, dialogue and storyboard; editor-engine §9). An undo is a write of its own, so it moves the revision the
 * store holds up past the view's. A view that did not re-seed its autosave on that revision wrote its next text against a revision
 * the store no longer had: every flush was refused, and the text was gone after a reload. Each test types, undoes, types again, and
 * checks that the second text is the one the store keeps across a reload.
 */

import { expect, test } from '@playwright/test';

import { binderTitle, bodyOf, createProject, idOf, makeUnder, reopenProject, showInkSource, waitForSaved } from './support.js';

const PROJECT = 'Undo Lamp';
const INK_FIRST = '=== start ===\nAlice: First.\n-> END\n';
const INK_SECOND = '=== start ===\nAlice: Second.\n-> END\n';
const SCENE_FIRST = 'INT. LIGHTHOUSE - NIGHT\n\nThe lamp turns.\n';
const SCENE_SECOND = 'INT. HARBOUR - DAY\n\nThe gulls wheel.\n';

test('a dialogue container keeps the text typed after an undo, across a reload', async ({ page }) => {
  await createProject(page, PROJECT);
  await makeUnder(page, 'Manuscript', 'New dialogue here');
  await showInkSource(page);
  const ink = page.getByRole('textbox', { name: 'Ink source' });

  await ink.fill(INK_FIRST);
  await waitForSaved(page);
  const dialogueId = await idOf(page, 'Untitled dialogue');
  await expect.poll(() => bodyOf(page, dialogueId)).toBe(INK_FIRST);

  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  // The view takes the undone text, which is empty, and the store agrees with it.
  await expect(ink).toHaveValue('');
  await expect.poll(() => bodyOf(page, dialogueId)).toBe('');

  await ink.fill(INK_SECOND);
  await waitForSaved(page);
  await expect.poll(() => bodyOf(page, dialogueId)).toBe(INK_SECOND);

  await reopenProject(page, PROJECT);
  await binderTitle(page, 'Untitled dialogue').click();
  await showInkSource(page);
  await expect(page.getByRole('textbox', { name: 'Ink source' })).toHaveValue(INK_SECOND);
});

test('a screenplay scene keeps the text typed after an undo, across a reload', async ({ page }) => {
  await createProject(page, PROJECT);
  await makeUnder(page, 'Manuscript', 'New screenplay scene here');
  await page.getByRole('radio', { name: 'Source', exact: true }).click();
  const source = page.getByRole('textbox', { name: 'Fountain source' });

  await source.fill(SCENE_FIRST);
  await waitForSaved(page);
  const sceneId = await idOf(page, 'Untitled scene');
  await expect.poll(() => bodyOf(page, sceneId)).toContain('The lamp turns.');

  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(source).toHaveValue('');
  await expect.poll(() => bodyOf(page, sceneId)).toBe('');

  await source.fill(SCENE_SECOND);
  await waitForSaved(page);
  await expect.poll(() => bodyOf(page, sceneId)).toContain('The gulls wheel.');

  await reopenProject(page, PROJECT);
  await binderTitle(page, 'Untitled scene').click();
  await page.getByRole('radio', { name: 'Source', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Fountain source' })).toHaveValue(/The gulls wheel\./);
});
