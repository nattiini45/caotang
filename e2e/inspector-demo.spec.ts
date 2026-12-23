import { expect, test } from '@playwright/test';

import { DEMO_CHOICES } from '../apps/desktop/src/app/demo.js';

import { agent } from './agent-page.js';
import { fakeEndpoint, planThenAnswer, useFakeEndpoint } from './endpoint.js';
import { binderTitle, createProject, openSample, projectTrace, projectWithScene, reopenProject } from './support.js';

/**
 * The inspector (ui-modules §4.3, §4.1). With nothing selected it offers the three demo intents, and each starts an agent turn with
 * its intent. A document's notes that carry an agent divider open as a read view, with the divider drawn as a separator, and the
 * textarea is one button away.
 */

/** A note for The Landing, the one step of a plan, written as the agent writes it. */
const NOTE_PLAN = {
  steps: [{ tool: 'notes.append', params: { doc: 'The Landing', text: 'Check the ferry timetable.' }, expect: 'A note is added to The Landing' }],
};

test('with nothing selected, each demo intent in the inspector starts an agent turn with that intent', async ({ page }) => {
  test.setTimeout(90_000);
  for (const [index, choice] of DEMO_CHOICES.entries()) {
    // Each run opens a project of its own. A new project has an empty inspector again, and its agent has no turn running: the agent
    // refuses a request while another turn runs, so runs in one project would test the refusal, not the demo intents.
    await createProject(page, `Inspector Demo ${index + 1}`);
    const panel = page.getByRole('complementary', { name: 'Inspector' });
    await expect(panel.getByRole('heading', { name: 'Select a document' })).toBeVisible();

    for (const demo of DEMO_CHOICES) {
      await expect(panel.getByRole('button', { name: demo.label, exact: true })).toBeVisible();
    }

    await panel.getByRole('button', { name: choice.label, exact: true }).click();
    await expect(page.getByTestId('agent-panel')).toHaveClass(/is-open/);
    await expect(page.locator('.agent-intent-text', { hasText: choice.intent })).toBeVisible();
  }
});

test('notes with an agent divider open as a read view, where the divider is a separator, and Edit notes returns the textarea', async ({
  page,
}) => {
  await fakeEndpoint(page, planThenAnswer(NOTE_PLAN, 'The note is in.'));
  await useFakeEndpoint(page);
  await openSample(page, { goto: false });

  await agent(page).send('Add a note to The Landing.');
  // A note is written by an auto-approved step, so the turn applies without a plan card, and it carries a checkpoint.
  await expect(page.getByTestId('checkpoint')).toBeVisible();
  expect(await projectTrace(page)).toContain('notes.append');

  await binderTitle(page, 'The Landing').click();
  const notes = page.getByTestId('notes-read');
  await expect(notes).toBeVisible();
  await expect(notes.getByRole('separator', { name: /^Agent note, / })).toBeVisible();
  await expect(notes).toContainText('Check the ferry timetable.');
  await expect(notes).not.toContainText('— agent');

  await notes.getByRole('button', { name: 'Edit notes', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Notes', exact: true })).toHaveValue(/Check the ferry timetable\./);
});

const MISSING_DEMOS = [
  { title: 'the demo draft in a project with no scene called The Friend says no draft was made, and the scene keeps its text', project: 'No Friend Here', scene: 'The Landing', text: 'The ferry was late.', intent: 'Draft the opening scene', report: 'No draft was made, so nothing changed.', named: 'Drafted the opening scene', keepsScene: true },
  { title: 'the demo synopses in a project with no scenes called The Landing or The Storm say none were written, and claim no fill', project: 'No Landing Here', scene: 'Other scene', text: 'The quay was empty.', intent: 'Fill in the synopses', report: 'No synopses were written, so nothing changed.', named: 'Filled the synopses', keepsScene: false },
] as const;

for (const row of MISSING_DEMOS) {
  test(row.title, async ({ page }) => {
    test.setTimeout(90_000);
    await projectWithScene(page, row.project, row.scene, row.text);

    // A reload leaves nothing selected, so the inspector offers the demo intents again.
    await reopenProject(page, row.project);
    await page.getByRole('complementary', { name: 'Inspector' }).getByRole('button', { name: row.intent, exact: true }).click();

    // The turn's report says what happened: the draft was refused before any card, and nothing was drafted.
    await expect(page.locator('.agent-report-text')).toContainText(row.report);
    await expect(page.getByText(row.named)).toHaveCount(0);
    await expect(page.getByTestId('checkpoint')).toHaveCount(0);

    if (row.keepsScene) {
      await binderTitle(page, row.scene).click();
      await expect(page.getByRole('textbox', { name: 'Document text' })).toHaveText(row.text);
    }
  });
}
