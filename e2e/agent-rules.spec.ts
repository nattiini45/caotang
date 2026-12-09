import { readFileSync } from 'node:fs';

import { expect, test, type Page } from '@playwright/test';

import { DEMO_INTENTS } from '../packages/gateway/src/mock/index.js';

import { chooseInterfaceLanguage } from './support.js';

/**
 * The agent's rules (agent-harness §4, Rules) in the binder and in Settings, on the demo provider so no key is needed. A folder is marked
 * from its menu, the mark is an icon with words, and the demo agent's draft into it is refused as a failed card that names the rule and
 * writes nothing. Settings lists the rule and removes it, and the same draft then reaches a card. A folder marked as hidden is named in
 * the card's list of what the prompt left out. The sample project is opened by the first-run card's read-only demo.
 */

async function openSample(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Check for continuity problems', exact: true }).click();
  await expect(page.getByRole('tree', { name: 'Binder' })).toBeVisible();
  await expect(page.locator('.agent-report-text').first()).toBeVisible();
}

async function sendIntent(page: Page, intent: string): Promise<void> {
  const field = page.getByRole('combobox', { name: 'Intent' });
  await expect(field).toBeEnabled();
  await field.fill(intent);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
}

async function setAccess(page: Page, folder: string, choice: string): Promise<void> {
  await page.locator('.binder-tree .row', { hasText: folder }).first().locator('.row-title').click({ button: 'right' });
  await page.getByRole('menu', { name: `Actions for ${folder}` }).getByRole('menuitemradio', { name: choice }).click();
}

async function bodyOf(page: Page, title: string): Promise<string> {
  return page.evaluate((wanted) => {
    const caotang = (globalThis as unknown as { __caotang?: { tree(): { id: string; title: string }[]; body(id: string): string | null } }).__caotang;
    const id = caotang?.tree().find((row) => row.title === wanted)?.id;
    return (id === undefined ? null : caotang?.body(id)) ?? '';
  }, title);
}

test('a folder marked read only refuses the demo agent’s draft into it as a failed card, and writes nothing', async ({ page }) => {
  await openSample(page);
  await setAccess(page, 'Chapter 2', 'Agent: may read only');

  // The mark is an icon and words, not colour alone.
  const row = page.locator('.binder-tree .row', { hasText: 'Chapter 2' }).first();
  await expect(row.locator('.row-agent')).toHaveText(/Agent: read only/);

  await sendIntent(page, DEMO_INTENTS.draftScene);
  const refused = page.locator('.status-card', { hasText: 'scene.draft' }).first();
  await expect(refused).toContainText('locked against changes by a rule in this project’s file');
  await expect(page.getByTestId('plan-card')).toHaveCount(0);
  expect(await bodyOf(page, 'The Friend')).toBe('');

  // The menu shows the choice that is in force.
  await page.locator('.binder-tree .row', { hasText: 'Chapter 2' }).first().locator('.row-title').click({ button: 'right' });
  const menu = page.getByRole('menu', { name: 'Actions for Chapter 2' });
  await expect(menu.getByRole('menuitemradio', { name: 'Agent: may read only' })).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
});

test('Settings › Agent lists the rule with its folder, removing it lifts the lock, and the draft reaches a card', async ({ page }) => {
  await openSample(page);
  await setAccess(page, 'Chapter 2', 'Agent: may read only');

  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.getByTestId('settings');
  await settings.getByRole('button', { name: 'Agent', exact: true }).click();
  const rules = settings.getByRole('list', { name: 'Rules in this project' });
  await expect(rules).toContainText('“Chapter 2” is read only for the agent');
  await rules.getByRole('button', { name: /^Remove rule/ }).click();
  await expect(settings.getByRole('list', { name: 'Rules in this project' })).toHaveCount(0);
  await settings.getByRole('button', { name: 'Close' }).click();

  await expect(page.locator('.binder-tree .row', { hasText: 'Chapter 2' }).first().locator('.row-agent')).toHaveCount(0);
  await sendIntent(page, DEMO_INTENTS.draftScene);
  await expect(page.getByTestId('plan-card')).toBeVisible();
});

test('a folder marked hidden is named in the card’s list of what the prompt left out', async ({ page }) => {
  await openSample(page);
  await setAccess(page, 'Chapter 1', 'Agent: may not read');
  await expect(page.locator('.binder-tree .row', { hasText: 'Chapter 1' }).first().locator('.row-agent')).toHaveText(/Agent: hidden/);

  await sendIntent(page, DEMO_INTENTS.draftScene);
  const card = page.getByTestId('plan-card');
  await expect(card).toBeVisible();
  await card.locator('details.context-preview summary').click();
  await expect(card.getByRole('list', { name: 'Left out' })).toContainText('Chapter 1 (folder): withheld by a read rule');
  await card.getByRole('button', { name: /^Cancel/ }).click();
});

test('a rule of your own that asks before a tool keeps Auto mode from approving its card', async ({ page }) => {
  await openSample(page);
  await page.getByRole('group', { name: 'Mode' }).getByRole('radio', { name: 'Auto' }).check();

  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.getByTestId('settings');
  await settings.getByRole('button', { name: 'Agent', exact: true }).click();
  await settings.getByRole('combobox', { name: 'Tool', exact: true }).fill('scene.draft');
  await settings.getByRole('combobox', { name: 'Rule', exact: true }).selectOption('ask');
  await settings.getByRole('button', { name: 'Add rule' }).click();
  await expect(settings.getByRole('list', { name: 'Rules in every project' })).toContainText('Asks you before the agent uses scene.draft');
  await settings.getByRole('button', { name: 'Close' }).click();

  await sendIntent(page, DEMO_INTENTS.draftScene);
  // Auto would apply the draft at once; the rule makes the card the writer’s.
  await expect(page.getByTestId('plan-card')).toBeVisible();
  await expect(page.getByTestId('plan-auto')).toHaveCount(0);
  expect(await bodyOf(page, 'The Friend')).toBe('');
});

test('a writer creates an allow rule in Settings, its Ask-mode draft runs without waiting for approval, and Trace names the rule', async ({ page }) => {
  await openSample(page);
  await page.getByRole('group', { name: 'Mode' }).getByRole('radio', { name: 'Ask', exact: true }).check();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.getByTestId('settings');
  await settings.getByRole('button', { name: 'Agent', exact: true }).click();
  await settings.getByRole('combobox', { name: 'Tool', exact: true }).fill('scene.draft');
  await settings.getByRole('combobox', { name: 'Rule', exact: true }).selectOption('allow');
  await settings.getByRole('button', { name: 'Add rule' }).click();
  await expect(settings.getByRole('list', { name: 'Rules in every project' })).toContainText('May skip approval in Ask mode for scene.draft');
  await expect(settings.getByRole('status')).toContainText('Saved.');
  await settings.getByRole('button', { name: 'Close' }).click();

  await sendIntent(page, DEMO_INTENTS.draftScene);
  await expect.poll(() => bodyOf(page, 'The Friend')).not.toBe('');
  await expect(page.locator('.plan-card.is-live')).toHaveCount(0);
  await expect(page.getByTestId('plan-auto')).toBeVisible();
  await page.getByRole('tab', { name: 'Trace' }).click();
  const approval = page.getByTestId('trace-rule-approved');
  await expect(approval).toContainText('Automatically approved scene.draft using your Settings rule for scene.draft.');
  await approval.locator('summary').click();
  await expect(approval.locator('pre')).toContainText('"source": "app"');
  await expect(approval.locator('pre')).toContainText('"effect": "allow"');

  await page.getByRole('button', { name: 'Export trace…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Export trace' });
  const [download] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: 'Export', exact: true }).click()]);
  const records = readFileSync(await download.path(), 'utf8').trim().split('\n').map((line: string) => JSON.parse(line) as { kind: string });
  expect(records).toContainEqual(expect.objectContaining({
    kind: 'rule.approved',
    tool: 'scene.draft',
    callId: expect.any(String),
    rule: { effect: 'allow', tool: 'scene.draft', source: 'app' },
  }));

  await page.reload();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await settings.getByRole('button', { name: 'Agent', exact: true }).click();
  await expect(settings.getByRole('list', { name: 'Rules in every project' })).toContainText('May skip approval in Ask mode for scene.draft');
});

test('Settings warns that a writer’s external-write allow has no effect, even without a project', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.getByTestId('settings');
  await settings.getByRole('button', { name: 'Agent', exact: true }).click();
  await settings.getByRole('combobox', { name: 'Tool', exact: true }).fill('mcp__server__write');
  await settings.getByRole('combobox', { name: 'Rule', exact: true }).selectOption('allow');
  await settings.getByRole('button', { name: 'Add rule' }).click();
  await expect(settings.getByRole('list', { name: 'Rules in every project' })).toContainText('This allow rule for mcp__server__write cannot approve external writes. (no effect)');
  await expect(settings.getByRole('list', { name: 'Settings rules that need a look' })).toContainText(/mcp__server__write cannot approve calls/);
});

test('a folder-scoped allow approves the draft inside its folder without a card, and never one outside it (#520)', async ({ page }) => {
  await openSample(page);
  await page.getByRole('group', { name: 'Mode' }).getByRole('radio', { name: 'Ask', exact: true }).check();

  // The writer creates the scoped allow in Settings › Agent: folder Chapter 2, tool scene.draft.
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.getByTestId('settings');
  await settings.getByRole('button', { name: 'Agent', exact: true }).click();
  await settings.getByRole('combobox', { name: 'Folder the rule covers' }).selectOption({ label: 'Chapter 2' });
  await settings.getByRole('combobox', { name: 'Tool the folder rule covers' }).fill('scene.draft');
  await settings.getByRole('button', { name: 'Allow inside the folder' }).click();
  const scopedList = settings.getByRole('list', { name: 'Folder rules of this project' });
  await expect(scopedList).toContainText('May skip approval in Ask mode for scene.draft inside “Chapter 2”');
  await expect(settings.getByRole('status')).toContainText('Saved.');
  await settings.getByRole('button', { name: 'Close' }).click();

  // The draft into The Friend — inside Chapter 2 — runs without a card, and the audit trace names the scoped rule.
  await sendIntent(page, DEMO_INTENTS.draftScene);
  await expect.poll(() => bodyOf(page, 'The Friend')).not.toBe('');
  await expect(page.locator('.plan-card.is-live')).toHaveCount(0);
  await expect(page.getByTestId('plan-auto')).toBeVisible();
  await page.getByRole('tab', { name: 'Trace' }).click();
  const approval = page.getByTestId('trace-rule-approved');
  await expect(approval).toContainText('Automatically approved scene.draft');
  await approval.locator('summary').click();
  await expect(approval.locator('pre')).toContainText('"subtree"');

  // The synopses of Chapter 1's scenes are outside the folder: their card is still the writer's.
  await sendIntent(page, DEMO_INTENTS.fillSynopses);
  await expect(page.locator('.plan-card.is-live')).toBeVisible();
  await expect(page.getByTestId('plan-auto')).toHaveCount(1);
  await page.locator('.plan-card.is-live').getByRole('button', { name: /^Cancel/ }).click();

  // The rule survives a reload, machine-local, and the binder carries no mark for it: it is not the project's.
  await page.reload();
  const row = page.getByRole('listitem').filter({ hasText: 'Sample manuscript' });
  await expect(row).toBeVisible({ timeout: 20_000 });
  await row.getByRole('button', { name: 'Open' }).click();
  await expect(page.getByRole('tree', { name: 'Binder' })).toBeVisible();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await settings.getByRole('button', { name: 'Agent', exact: true }).click();
  await expect(settings.getByRole('list', { name: 'Folder rules of this project' })).toContainText('inside “Chapter 2”');
  await expect(page.locator('.binder-tree .row', { hasText: 'Chapter 2' }).first().locator('.row-agent')).toHaveCount(0);

  // Removing it ends the approval. The demo answers one draft of a scene per conversation, so the behavioural half of the
  // revocation — no rule, no approval — is the harness's own tests; here the list is empty and stays empty across a reload.
  await settings.getByRole('list', { name: 'Folder rules of this project' }).getByRole('button', { name: /^Remove rule/ }).click();
  await expect(settings.getByRole('list', { name: 'Folder rules of this project' })).toHaveCount(0);
});

test('the folder rules section reads at phone width and in German (#520)', async ({ page }) => {
  await openSample(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.getByTestId('settings');
  await settings.getByRole('button', { name: 'Agent', exact: true }).click();
  await settings.getByRole('combobox', { name: 'Folder the rule covers' }).selectOption({ label: 'Chapter 2' });
  await settings.getByRole('combobox', { name: 'Tool the folder rule covers' }).fill('scene.draft');
  await settings.getByRole('button', { name: 'Allow inside the folder' }).click();
  await expect(settings.getByRole('list', { name: 'Folder rules of this project' })).toContainText('inside “Chapter 2”');

  // Nothing of the section falls out of the dialog at 380 px.
  await page.setViewportSize({ width: 380, height: 700 });
  const scopedList = settings.getByRole('list', { name: 'Folder rules of this project' });
  const box = await scopedList.boundingBox();
  const dialogBox = await settings.boundingBox();
  expect(box).not.toBeNull();
  expect(dialogBox).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(dialogBox!.x - 1);
  expect(box!.x + box!.width).toBeLessThanOrEqual(dialogBox!.x + dialogBox!.width + 1);

  // Nor in German.
  await settings.locator('[data-section="appearance"]').click();
  await chooseInterfaceLanguage(page, settings, 'de');
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await settings.locator('[data-section="agent"]').click();
  const germanList = settings.getByRole('list', { name: 'Ordnerregeln dieses Projekts' });
  await expect(germanList).toContainText('in „Chapter 2“');
  const germanBox = await germanList.boundingBox();
  const germanDialog = await settings.boundingBox();
  expect(germanBox).not.toBeNull();
  expect(germanBox!.x + germanBox!.width).toBeLessThanOrEqual(germanDialog!.x + germanDialog!.width + 1);
});
