import { expect, test, type Page } from '@playwright/test';

import { hallOf, hooksOf } from './halls-support.js';
import { binderRow, binderTitle, bodyOf, codexOf, downloadOf, hook, traceNames, treeOf, waitForSaved } from './support.js';

/**
 * Project details and the round trip (halls.md §2, §5.2, H-5): the hall a project has is one line in its panel, changing it adds a starter's
 * things beside what is already there, removing it forgets the hall and takes nothing away, and every step survives a bundle that leaves this
 * browser and comes back.
 *
 * The rules a hall carries are offered as buttons that write nothing until the writer turns them on, and the instructions box is unticked: a
 * hall does less than it could rather than overwriting a word the writer wrote.
 */

/** The panel, from a project: the toolbar's name opens it. */
async function panel(page: Page, name: string) {
  await page.getByRole('button', { name, exact: true }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Project' });
  await expect(dialog).toBeVisible();
  return dialog;
}

/** A project made with a hall picked on Home, then left in the writing shell. */
async function studyProject(page: Page, name: string): Promise<void> {
  await page.goto('/');
  await page.getByLabel('Project name').fill(name);
  await page.getByRole('radio', { name: /^Study Hall/ }).check();
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('tree', { name: 'Binder' }).or(page.getByTestId('modern-binder-bar')).first()).toBeVisible();
  await waitForSaved(page);
}

/** Everything the writer can lose: every node of the tree (notes and timestamps included), every document's text and every codex entry (every field its record holds), as the hooks report them. */
async function inventoryOf(page: Page) {
  const tree = await treeOf(page);
  const bodies = await Promise.all(tree.map(async (node) => ({ id: node.id, body: await bodyOf(page, node.id) })));
  return { tree, bodies, codex: await codexOf(page) };
}

test('Project details says which hall this project has, and lists what changing it would add', async ({ page }) => {
  await studyProject(page, 'Hall Panel');
  const dialog = await panel(page, 'Hall Panel');

  await expect(dialog.getByRole('heading', { name: 'Hall' })).toBeVisible();
  await expect(dialog).toContainText('Study Hall › Thesis');
  await expect(dialog).toContainText('Nothing is removed. Every page, recipe and word you already have stays where it is.');

  // The list is what the apply would commit: the starter's own titles in the project's language.
  const preview = dialog.locator('.hall-preview');
  await expect(preview).toContainText('Main part');

  // The hall's rule is offered, not written: the card shows the line and a button that writes nothing, so pressing it leaves the log alone.
  await expect(preview).toContainText('ask doc.write');
  const logged = await traceNames(page);
  await preview.getByRole('button', { name: 'Where to turn it on' }).first().click();
  expect(await traceNames(page)).toEqual(logged);

  // The instructions consent is unticked, and it is offered because the project has the hall's own instructions: replacing them has to be
  // asked for, so the box starts empty and the plan skips the hall's text until the writer ticks it.
  await expect(dialog.locator('.hall-consent input')).not.toBeChecked();
  // Ticking it leaves the question on screen, ticked, so the writer can read what they agreed to and untick it again.
  await dialog.locator('.hall-consent input').check();
  await expect(dialog.locator('.hall-consent input')).toBeChecked();
  // Choosing another starter is another hall's text, so the consent is asked again rather than carried over.
  await dialog.getByLabel('Change hall').selectOption('study/essay');
  await expect(dialog.locator('.hall-consent input')).toHaveCount(0);
  await page.keyboard.press('Escape');
});

test('Change hall adds another starter beside the first and removes nothing, and Remove hall takes only the hall away', async ({ page }) => {
  await studyProject(page, 'Change Hall');
  const chapters = await page.locator('.row').count();
  let dialog = await panel(page, 'Change Hall');

  await dialog.getByLabel('Change hall').selectOption('study/essay');
  await expect(dialog.locator('.hall-preview')).toContainText('Sources');
  await dialog.getByRole('button', { name: 'Add from this hall' }).click();
  await expect(dialog).toContainText('Study Hall › Essay');
  expect(await hallOf(page)).toEqual({ id: 'study', version: 1, starter: 'essay' });

  // The thesis's chapters are still there, and the essay's folder joined them.
  await page.keyboard.press('Escape');
  await expect(binderTitle(page, 'Introduction')).toBeVisible();
  await expect(binderRow(page, 'Main part')).toBeVisible();
  await expect(binderRow(page, 'Essay')).toBeVisible();
  expect(await page.locator('.row').count()).toBeGreaterThan(chapters);
  expect((await traceNames(page)).filter((name) => name === 'hall.apply')).toHaveLength(2);

  // Removing takes the hall and the codex labels, and not one row of the binder.
  dialog = await panel(page, 'Change Hall');
  await dialog.getByRole('button', { name: 'Remove hall…' }).click();
  const confirm = dialog.getByRole('alertdialog');
  await expect(confirm).toContainText('Every page, recipe and rule it made stays.');
  await confirm.getByRole('button', { name: 'Remove the hall' }).click();
  await expect.poll(async () => await hallOf(page)).toBeNull();
  await expect(dialog).toContainText('No hall: this project is Blank');
  await page.keyboard.press('Escape');
  await expect(binderRow(page, 'Essay')).toBeVisible();
  await expect(binderRow(page, 'Main part')).toBeVisible();
});

test('a hook an earlier hall wrote is offered for removal one at a time, kept by default, and stays until its Remove is pressed', async ({ page }) => {
  await studyProject(page, 'Hook Origins');
  const TUTOR = 'Review the prose, never write it';
  const dialog = await panel(page, 'Hook Origins');

  // Study wrote this hook, so while Study is the project's hall it is not a hook from a previous hall.
  expect(await hooksOf(page)).toMatchObject([{ name: TUTOR, origin: 'hall:study@1' }]);
  await expect(dialog.getByRole('button', { name: `Remove ${TUTOR}`, exact: true })).toHaveCount(0);

  // Adding Creative beside Study moves the project's hall, so the hook Study wrote is now from a previous hall: offered, still kept.
  await dialog.getByLabel('Change hall').selectOption('creative/novel');
  await dialog.getByRole('button', { name: 'Add from this hall' }).click();
  await expect.poll(async () => (await hallOf(page))?.id).toBe('creative');
  await expect(dialog).toContainText('Hooks a hall you changed away from wrote are kept until you remove them.');
  await expect(dialog.getByRole('button', { name: `Remove ${TUTOR}`, exact: true })).toBeVisible();
  expect(await hooksOf(page)).toMatchObject([{ name: TUTOR, origin: 'hall:study@1' }]);

  // One press removes that one hook, and the offer goes with it.
  await dialog.getByRole('button', { name: `Remove ${TUTOR}`, exact: true }).click();
  await expect.poll(async () => (await hooksOf(page)).length).toBe(0);
  await expect(dialog.getByRole('button', { name: `Remove ${TUTOR}`, exact: true })).toHaveCount(0);
  expect((await traceNames(page)).filter((name) => name === 'hook.delete')).toHaveLength(1);
});

test('a hall project round-trips through a bundle, and the hall and everything in the project are still there when it comes back', async ({ page }) => {
  await studyProject(page, 'Round Trip');
  const before = await hallOf(page);
  // What the project holds before it leaves: every node, every document's text and every codex entry.
  const inventory = await inventoryOf(page);
  expect(inventory.tree.length).toBeGreaterThan(5);
  expect(inventory.tree.some((node) => node.title === 'Start here' && typeof node.createdAt === 'string' && node.notes === '')).toBe(true);
  expect(inventory.bodies.some((doc) => (doc.body ?? '').includes('research question'))).toBe(true);
  expect(inventory.codex.map((entry) => entry.type).sort()).toEqual(['source', 'term']);
  expect(inventory.codex.every((entry) => entry.description.length > 0)).toBe(true);

  // The bundle is what leaves the browser: the download's own bytes come back through the import, under another name.
  const { path } = await downloadOf(page, () => page.getByRole('button', { name: 'Export bundle', exact: true }).click());

  await page.getByRole('button', { name: 'Projects', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Projects in this browser' })).toBeVisible();
  await page.getByTestId('bundle-input').setInputFiles(path);
  // The import opens what it read, with a fresh project id: the round trip is the manifest, not the id. `Round Trip` is one row whatever the
  // copy is called, so the wait is on the shell, not on a count.
  await expect(page.getByRole('tree', { name: 'Binder' }).or(page.getByTestId('modern-binder-bar')).first()).toBeVisible();
  await waitForSaved(page);
  expect(await hallOf(page)).toEqual(before);
  // Nothing the project held is lost: the whole inventory comes back, not only the hall key and two binder rows.
  expect(await inventoryOf(page)).toEqual(inventory);

  await expect(binderTitle(page, 'Main part')).toBeVisible();
});

test('Undo on the Activity row of a hall apply restores the project to the state before that apply', async ({ page }) => {
  await studyProject(page, 'Undo Hall');
  const before = { inventory: await inventoryOf(page), hall: await hallOf(page), labels: await hook(page, 'codexTypeLabels') };

  // A hall apply the writer makes from the project panel: Study Hall › Essay beside the thesis.
  const dialog = await panel(page, 'Undo Hall');
  await dialog.getByLabel('Change hall').selectOption('study/essay');
  await expect(dialog.locator('.hall-preview')).toContainText('Sources');
  await dialog.getByRole('button', { name: 'Add from this hall' }).click();
  await expect(dialog).toContainText('Study Hall › Essay');
  await page.keyboard.press('Escape');
  expect(await hallOf(page)).toEqual({ id: 'study', version: 1, starter: 'essay' });
  expect((await treeOf(page)).length).toBeGreaterThan(before.inventory.tree.length);

  // The writer's Undo is the Activity panel's, on the newest change: the apply is one group, and one Undo takes the whole group back.
  await page.getByRole('tab', { name: 'Activity' }).click();
  const newest = page.getByRole('list', { name: 'Activity' }).getByRole('listitem').first();
  await expect(newest).toHaveAttribute('data-command', 'hall.apply');
  await expect(newest.locator('.activity-title')).toHaveText('Applied a hall');
  await newest.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(async () => await hallOf(page)).toEqual(before.hall);
  await waitForSaved(page);

  expect(await hook(page, 'codexTypeLabels')).toEqual(before.labels);
  expect(await inventoryOf(page)).toEqual(before.inventory);
});
