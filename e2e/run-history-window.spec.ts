import { expect, type Page } from '@playwright/test';
import { test } from './test.js';
import { createProject } from './support.js';

/**
 * Seeds finished and interrupted runs straight into the runtime store. The windowing question (#588) is about what the
 * history mounts and reads, not about how a run is made, and making twelve real runs through the provider would cost
 * minutes and prove nothing more.
 */
async function seedRuns(page: Page, finished: number): Promise<void> {
  await page.evaluate(async (count) => {
    const RUN_LOG_VERSION = 3;
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('caotang');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const projectId = await new Promise<string>((resolve, reject) => {
      const tx = db.transaction('projects', 'readonly');
      const request = tx.objectStore('projects').getAllKeys();
      request.onsuccess = () => resolve(String(request.result[0]));
      request.onerror = () => reject(request.error);
    });
    const tx = db.transaction(['runs', 'runEvents'], 'readwrite');
    const runs = tx.objectStore('runs');
    const events = tx.objectStore('runEvents');
    const add = (runId: string, index: number, status: string, ended: boolean, at: number): void => {
      runs.add({
        schema: RUN_LOG_VERSION, runId, projectId, kind: 'turn', intent: `Seeded intent ${index}.`,
        createdAt: at, updatedAt: at, status,
        ...(ended ? { outcome: 'applied' } : {}),
      });
      events.add({ runId, seq: 1, t: 'turn.start', turnId: `${runId}.turn-1`, intent: `Seeded intent ${index}.`, v: RUN_LOG_VERSION, wire: 'plan', native: false });
      if (ended) events.add({ runId, seq: 2, t: 'turn.end', turnId: `${runId}.turn-1`, status: 'applied', summary: 'Done.' });
    };
    // The interrupted run is the oldest of all: it sorts beyond the window, and must still be reachable without expanding it.
    // Settled rows carry recent timestamps: anything older than retention's thirty days is pruned on load, as it should be.
    const now = Date.now();
    add('seeded_interrupted', 0, 'interrupted', false, now - (count + 1) * 60_000);
    for (let index = 1; index <= count; index += 1) add(`seeded_${index}`, index, 'finished', true, now - (count + 1 - index) * 60_000);
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, finished);
}

test('a large history mounts only its first window, reads details on demand, and reaches older and interrupted runs (#588)', async ({ page }) => {
  await createProject(page, 'Windowed History Book');
  await seedRuns(page, 12);
  await page.reload();
  await page.getByRole('listitem').filter({ hasText: 'Windowed History Book' }).getByRole('button', { name: 'Open' }).click();
  await expect(page.getByRole('tree', { name: 'Binder' })).toBeVisible();

  await page.getByRole('tab', { name: 'Activity', exact: true }).click();
  await page.locator('summary').filter({ hasText: /^Agent run logs$/ }).click();

  // The first window: ten rows of the thirteen, plus the interrupted run, which is never windowed away.
  await expect(page.getByTestId('run-log-card')).toHaveCount(11);
  await expect(page.getByTestId('run-history-show-older')).toBeVisible();
  await expect(page.getByTestId('run-history-show-older')).toContainText('Show older runs');

  // The interrupted run stays reachable without expanding the window, with its own detail already read.
  const interrupted = page.getByTestId('run-log-card').filter({ hasText: 'An agent run was interrupted' });
  await expect(interrupted).toHaveCount(1);
  await expect(interrupted).not.toContainText('reading the run’s details…');

  // A settled card in the window reads its detail on demand: the loading line gives way to the progress line.
  const settled = page.getByTestId('run-log-card').filter({ hasText: 'Seeded intent 5.' });
  await expect(settled).not.toContainText('reading the run’s details…');
  await expect(settled).toContainText('Seeded intent 5.');

  // Older runs are reachable through the window's control, and then every retained card is mounted.
  await page.getByTestId('run-history-show-older').click();
  await expect(page.getByTestId('run-log-card')).toHaveCount(13);
  await expect(page.getByTestId('run-history-show-older')).toHaveCount(0);
  for (const card of await page.getByTestId('run-log-card').all()) {
    await expect(card).not.toContainText('reading the run’s details…');
  }
});

for (const shell of ['classic', 'modern'] as const) {
  for (const input of ['mouse', 'keyboard'] as const) {
    test(`Show older moves focus to the first newly revealed card and scrolls it into view (${shell}, ${input})`, { tag: shell === 'modern' ? '@modern' : [] }, async ({ page }) => {
      await page.addInitScript((chosen) => localStorage.setItem('caotang.interface', chosen), shell);
      await createProject(page, `Windowed Focus Book ${shell} ${input}`);
      // Twenty-two settled runs: the first press widens the window without exhausting it, so both the focus move and
      // the count the note announces are testable.
      await seedRuns(page, 22);
      await page.reload();
      await page.getByRole('listitem').filter({ hasText: `Windowed Focus Book ${shell} ${input}` }).getByRole('button', { name: 'Open' }).click();
      if (shell === 'modern') await page.locator('#modern-binder-agent').click();
      const activity = page.getByRole('tab', { name: 'Activity', exact: true });
      await expect(activity).toBeVisible();
      await activity.click();
      await page.locator('summary').filter({ hasText: /^Agent run logs$/ }).click();

      // The window's first ten settled rows plus the interrupted run; twelve settled rows stay hidden.
      await expect(page.getByTestId('run-log-card')).toHaveCount(11);
      const control = page.getByTestId('run-history-show-older');
      await expect(control).toBeVisible();
      // The newly revealed rows land above the control: seeded_3 is the first of them in reading order.
      if (input === 'mouse') await control.click();
      else {
        await control.focus();
        await page.keyboard.press('Enter');
      }
      const revealed = page.locator('[data-run-id="seeded_3"]');
      await expect(revealed).toBeFocused();
      await expect(revealed).toBeInViewport();
      await expect(page.getByTestId('run-log-card')).toHaveCount(21);
      await expect(control.locator('xpath=..')).toContainText('2 older runs retained');
    });
  }
}
