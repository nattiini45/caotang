import { expect, type Page } from '@playwright/test';
import { test } from './test.js';

import { agent } from './agent-page.js';
import { sampleWith } from './agent-run-support.js';
import { planThenAnswer, type FakeReply } from './endpoint.js';
import { chooseInterfaceLanguage, openSettings, waitForShell } from './support.js';

/**
 * The two axes of a turn's checkpoint in the agent panel (agent-harness §5): the project is restored, the conversation is rewound,
 * or both. Each turn labels a different scene, so the binder shows what the project holds. The endpoint is a fake (endpoint.ts);
 * the panel, the menu, the dialog and the undo are the app's own.
 */

const FIRST = 'Mark The Landing as a draft.';
const SECOND = 'Mark The Storm as final.';
/** A three-step plan, which waits for the writer's approval: the turn stays running until it is answered. */
const THIRD = 'Mark three scenes.';
const LONG_PLAN = {
  steps: [
    { tool: 'meta.set', params: { targets: ['The Landing'], status: 'revised' }, expect: 'The Landing is revised' },
    { tool: 'meta.set', params: { targets: ['The Storm'], status: 'revised' }, expect: 'The Storm is revised' },
    { tool: 'meta.set', params: { targets: ['The Friend'], status: 'revised' }, expect: 'The Friend is revised' },
  ],
};

const planFor = (doc: string, status: string) => ({
  steps: [{ tool: 'meta.set', params: { targets: [doc], status }, expect: `${doc} is ${status}` }],
});

/** The first intent gets its plan, the second gets its own: the fake picks by the request the planner was sent. */
const reply: FakeReply = (request) => {
  if (request.user.includes(`Request: ${THIRD}`)) return planThenAnswer(LONG_PLAN, 'Marked.')(request);
  const plan = request.user.includes(`Request: ${SECOND}`) ? planFor('The Storm', 'final') : planFor('The Landing', 'draft');
  return planThenAnswer(plan, 'Marked.')(request);
};

const sendIntent = (page: Page, intent: string): Promise<void> => agent(page).send(intent);

test.beforeEach(async ({ page }) => {
  await sampleWith(page, reply);
});

/** Both turns, finished: each wrote one status and left a checkpoint. */
async function twoTurns(page: Page): Promise<void> {
  await sendIntent(page, FIRST);
  await expect(page.getByTestId('checkpoint')).toHaveCount(1);
  await sendIntent(page, SECOND);
  await expect(page.getByTestId('checkpoint')).toHaveCount(2);
  await expect(page.getByRole('treeitem', { name: /The Landing/ })).toContainText(/draft/i);
  await expect(page.getByRole('treeitem', { name: /The Storm/ })).toContainText(/final/i);
}

const menuOfTurn = (page: Page, intent: string) => page.locator('.agent-turn', { hasText: intent }).getByTestId('turn-menu');

/** Opens the turn menu of the turn sent as `intent` and chooses the item named `item`. */
async function turnAction(page: Page, intent: string, item: RegExp): Promise<void> {
  await menuOfTurn(page, intent).getByRole('button', { name: /^Turn actions for/ }).click();
  await page.getByRole('button', { name: item }).click();
}

test('rewinding the conversation sets the turn and the later ones aside, refills the Intent box and leaves the project alone', async ({ page }) => {
  await twoTurns(page);

  await turnAction(page, FIRST, /Rewind conversation to before this turn/);

  const rewound = page.getByTestId('agent-rewound');
  await expect(rewound.locator(':scope > summary')).toHaveText('Rewound - not sent to the model (2 turns)');
  // Collapsed: the turns are kept, not shown, until the writer opens the block.
  await expect(rewound.locator('.agent-turn')).toHaveCount(2);
  await expect(rewound.locator('.agent-turn').first()).toBeHidden();
  await rewound.locator(':scope > summary').click();
  await expect(rewound.locator('.agent-turn').first()).toBeVisible();

  await expect(page.getByRole('combobox', { name: 'Intent' })).toHaveValue(FIRST);
  await expect(page.getByRole('status').filter({ hasText: 'Rewound the conversation to before that turn.' })).toBeVisible();
  // Nothing in the project moved, and the checkpoints still stand.
  await expect(page.getByRole('treeitem', { name: /The Landing/ })).toContainText(/draft/i);
  await expect(page.getByRole('treeitem', { name: /The Storm/ })).toContainText(/final/i);
  await expect(rewound.getByRole('button', { name: 'Restore to before this turn' })).toHaveCount(2);
});

test('a draft in the Intent box is kept, and the old instruction is offered as a button', async ({ page }) => {
  await twoTurns(page);
  const intent = page.getByRole('combobox', { name: 'Intent' });
  await intent.fill('My own half-written request');

  await turnAction(page, SECOND, /Rewind conversation to before this turn/);

  await expect(intent).toHaveValue('My own half-written request');
  const offer = page.getByTestId('agent-old-instruction');
  await expect(offer).toContainText(SECOND);
  await offer.getByRole('button', { name: 'Use the old instruction' }).click();
  await expect(intent).toHaveValue(SECOND);
  await expect(offer).toBeHidden();
  // Only the second turn was rewound.
  await expect(page.getByTestId('agent-rewound').locator(':scope > summary')).toHaveText('Rewound - not sent to the model (1 turn)');
});

test('restore both takes the project back and rewinds the conversation after a confirmation', async ({ page }) => {
  await twoTurns(page);

  await turnAction(page, FIRST, /^Restore both/);
  const dialog = page.getByRole('dialog', { name: 'Restore the project and rewind the conversation?' });
  await expect(dialog.locator('p').first()).toHaveText('This restores the project to its state before this turn. Your edits since then are included in the restore. The agent then forgets this turn and the ones after it.');
  await expect(dialog).toContainText('Original result:');
  await expect(dialog).toContainText('The agent then forgets this turn and the ones after it.');
  await expect(dialog).toContainText('Your edits since then are included in the restore');
  await dialog.getByRole('button', { name: 'Restore both', exact: true }).click();

  await expect(page.getByRole('status').filter({ hasText: 'The conversation was rewound too.' })).toBeVisible();
  await expect(page.getByRole('treeitem', { name: /The Landing/ })).not.toContainText(/draft/i);
  await expect(page.getByRole('treeitem', { name: /The Storm/ })).not.toContainText(/final/i);
  await expect(page.getByTestId('agent-rewound').locator(':scope > summary')).toHaveText('Rewound - not sent to the model (2 turns)');
  await expect(page.getByRole('combobox', { name: 'Intent' })).toHaveValue(FIRST);
});

test('restoring the project alone keeps the conversation: the turns stay in the list, outside the rewound block', async ({ page }) => {
  await twoTurns(page);
  const report = page.locator('.agent-turn', { hasText: FIRST }).locator('.agent-report-text');
  const original = await report.innerText();

  await turnAction(page, FIRST, /^Restore project to before this turn/);
  await page.getByRole('dialog', { name: 'Restore to before this turn?' }).getByRole('button', { name: 'Restore', exact: true }).click();

  await expect(page.getByRole('status').filter({ hasText: 'Restored to before that turn. 1 later change was taken back with it.' })).toBeVisible();
  await expect(page.getByRole('treeitem', { name: /The Storm/ })).not.toContainText(/final/i);
  await expect(page.getByTestId('agent-rewound')).toHaveCount(0);
  await expect(report).toContainText('This turn’s project changes were taken back.');
  await expect(report).toContainText(`Original result: ${original}`);
  // The first-run demo turn, and the two of this test.
  await expect(page.locator('.agent-turn')).toHaveCount(3);
});

test('German restore copy separates the original report and names the project changes taken back', async ({ page }) => {
  await twoTurns(page);
  const turn = page.locator('.agent-turn', { hasText: FIRST });
  const original = await turn.locator('.agent-report-text').innerText();
  const settings = await openSettings(page, { via: 'testid', tab: 'appearance' });
  await chooseInterfaceLanguage(page, settings, 'de');
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await settings.getByRole('button', { name: 'Schließen', exact: true }).click();
  await turn.getByTestId('checkpoint').getByRole('button').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('p').first()).toHaveText('Dies stellt das Projekt auf den Stand vor diesem Durchlauf wieder her. Ihre Änderungen seitdem sind in der Wiederherstellung enthalten.');
  await expect(dialog).toContainText(`Ursprüngliches Ergebnis: ${original}`);
  await dialog.getByRole('button', { name: 'Wiederherstellen', exact: true }).click();
  await expect(turn.locator('.agent-report-text')).toContainText('Die Projektänderungen dieses Durchlaufs wurden zurückgenommen.');
  await expect(turn.locator('.agent-report-text')).toContainText(`Ursprüngliches Ergebnis: ${original}`);
});

test('the menu opens from the keyboard, closes with Escape and returns focus to its button', async ({ page }) => {
  await twoTurns(page);
  const toggle = menuOfTurn(page, FIRST).getByRole('button', { name: /^Turn actions for/ });

  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: /^Restore project to before this turn/ })).toBeFocused();

  await page.keyboard.press('Escape');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle).toBeFocused();
});

for (const locale of ['de', 'en-XA']) {
  test(`the narrow ${locale} restore card fits the Agent panel and localizes its recurring controls`, { tag: '@modern' }, async ({ page }) => {
    await page.evaluate(() => localStorage.setItem('caotang.pseudo', '1'));
    await twoTurns(page);
    const settings = await openSettings(page, { via: 'testid', tab: 'appearance' });
    await settings.getByRole('group', { name: 'Interface', exact: true }).getByRole('radio', { name: /^Modern/ }).check();
    await waitForShell(page, 'modern');
    await chooseInterfaceLanguage(page, settings, locale);
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    await settings.getByRole('banner').getByRole('button').click();
    await page.setViewportSize({ width: 390, height: 844 });
    const panel = page.locator('.modern-companion .agent-body');
    const restore = page.locator('.agent-turn', { hasText: FIRST }).getByTestId('checkpoint').getByRole('button');
    await restore.scrollIntoViewIfNeeded();
    expect(await panel.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
    expect(await restore.evaluate((element) => getComputedStyle(element).whiteSpace)).not.toBe('nowrap');
    const bounds = await restore.boundingBox();
    const panelBounds = await panel.boundingBox();
    expect(bounds).not.toBeNull();
    expect(panelBounds).not.toBeNull();
    expect(bounds!.x).toBeGreaterThanOrEqual(panelBounds!.x);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(panelBounds!.x + panelBounds!.width);
    const recurring = page.getByTestId('recurring-tasks');
    await expect(recurring.locator('h3')).toHaveText(locale === 'de' ? 'Wiederkehrende Aufgaben' : /⟦/);
    await expect(recurring.locator(':scope > button')).toHaveText(locale === 'de' ? 'Neue Aufgabe' : /⟦/);
    if (locale === 'de') await expect(page.locator('.agent-turn', { hasText: FIRST }).locator('.checkpoint-label')).toContainText('Durchlauf');
  });
}

test('a rewind that is refused because a turn started since the menu was drawn says so', async ({ page }) => {
  await sendIntent(page, FIRST);
  await expect(page.getByTestId('checkpoint')).toHaveCount(1);
  await sendIntent(page, THIRD);
  await expect(page.getByTestId('plan-card')).toBeVisible();

  await menuOfTurn(page, FIRST).getByRole('button', { name: /^Turn actions for/ }).click();
  const item = page.getByRole('button', { name: /Rewind conversation to before this turn/ });
  await expect(item).toBeDisabled();
  // The item was enabled when the menu was drawn, before the turn started. React ignores a click on a disabled button, so run the
  // handler the earlier render gave it, as that click would have.
  await item.evaluate((button) => {
    const key = Object.keys(button).find((name) => name.startsWith('__reactProps$'));
    const props = key === undefined ? undefined : (button as unknown as Record<string, { onClick?: () => void }>)[key];
    if (props?.onClick === undefined) throw new Error('the item has no click handler');
    props.onClick();
  });

  await expect(page.getByRole('alert').filter({ hasText: 'The conversation could not be rewound: a turn is running.' })).toBeVisible();
  await expect(page.getByTestId('agent-rewound')).toHaveCount(0);
});
