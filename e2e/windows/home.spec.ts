import { expect, type Locator, type Page } from '@playwright/test';
import { test } from '../test.js';

import { NO_PIN } from '../classic-pin.js';

/**
 * The no-project desktop (window-manager.md §7, W-5, #990): with Windows on and no project open, the projects screen is the Projects
 * window beside the home Agent window, Start opens them and Settings, and the arrangement comes back after a reload. Inside a project the
 * agent has a window of its own, and leaving the project brings the no-project desktop back as it was left.
 */

test.use({ storageState: NO_PIN });

const win = (page: Page, kind: string): Locator => page.getByTestId(`wm-window-${kind}`);
const task = (page: Page, name: string): Locator => page.getByRole('toolbar', { name: 'Windows' }).getByRole('button', { name, exact: true });
const live = (page: Page): Locator => page.getByTestId('wm-live');
const homeDesktop = (page: Page): Locator => page.locator('[data-testid="windowed-desktop"][data-desktop="home"]');

async function noProject(page: Page, windows = true): Promise<void> {
  await page.addInitScript((on) => {
    localStorage.setItem('caotang.interface', 'modern');
    if (on) localStorage.setItem('caotang.modern.windows', 'on');
  }, windows);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
}

/** The desktop says when its debounced layout write has landed (data-layout-save), so a reload never races the save. */
async function layoutSaved(page: Page): Promise<void> {
  await expect(page.getByTestId('windowed-desktop')).toHaveAttribute('data-layout-save', 'saved');
}

test('without a project the desktop holds the Projects window beside the home agent', { tag: '@modern' }, async ({ page }) => {
  await noProject(page);
  await expect(homeDesktop(page)).toBeVisible();
  const projects = win(page, 'projects');
  const agent = win(page, 'agent');
  await expect(projects).toBeVisible();
  await expect(agent).toBeVisible();
  await expect(projects).toHaveAttribute('aria-roledescription', 'window');
  await expect(projects.getByLabel('Project name')).toBeVisible();
  await expect(projects).toHaveAttribute('data-focused', '');
  await expect(agent.getByRole('heading', { name: 'Add a provider' })).toBeVisible();
  // Inline setup starts at its top rather than scrolled into the middle, and must not move focus to the agent when it loads.
  await expect(agent.locator('.agent-body')).toHaveJSProperty('scrollTop', 0);
  await expect(projects).toHaveAttribute('data-focused', '');
  const projectsBox = await projects.boundingBox();
  const agentBox = await agent.boundingBox();
  if (projectsBox === null || agentBox === null) throw new Error('no box');
  expect(projectsBox.x + projectsBox.width).toBeLessThanOrEqual(agentBox.x);
  await expect(task(page, 'Projects')).toHaveAttribute('aria-pressed', 'true');
  await expect(task(page, 'Agent')).toHaveAttribute('data-state', 'open');

  await page.getByTestId('wm-start').click();
  const menu = page.getByRole('menu', { name: 'Start' });
  await expect(menu.getByRole('menuitem')).toHaveText(['Projects', 'Agent', 'Settings']);
  await menu.getByRole('menuitem', { name: 'Settings' }).click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await expect(settings).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(settings).toHaveCount(0);
});

test('the home agent answers without a key and creates a project only after approval', { tag: '@modern' }, async ({ page }) => {
  await noProject(page);
  const agent = win(page, 'agent');
  const intent = agent.getByRole('combobox', { name: 'Intent' });
  await expect(intent).toBeEnabled();
  await expect(agent.getByTestId('home-agent-panel')).toBeVisible();
  await expect(agent.getByRole('heading', { name: 'Add a provider' })).toBeVisible();
  await expect(agent.getByRole('button', { name: 'Goal', exact: true })).toHaveCount(0);

  await intent.fill('How do I create a project?');
  await agent.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(agent).toContainText('The demo searched the bundled guide');
  // The settled turn renders before its asynchronous session write finishes; wait for the row itself before reloading.
  await expect.poll(async () => page.evaluate(async () => {
    const databases = await indexedDB.databases();
    if (!databases.some((database) => database.name === 'caotang-app')) return [0, -1];
    return await new Promise<number[]>((resolve, reject) => {
      const request = indexedDB.open('caotang-app');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('agentSessions') || !db.objectStoreNames.contains('projects')) {
          db.close();
          resolve([0, -1]);
          return;
        }
        const tx = db.transaction(['agentSessions', 'projects'], 'readonly');
        const sessions = tx.objectStore('agentSessions').count();
        const projects = tx.objectStore('projects').count();
        tx.oncomplete = () => {
          db.close();
          resolve([sessions.result, projects.result]);
        };
        tx.onerror = () => reject(tx.error);
      };
    });
  })).toEqual([1, 0]);

  await page.reload();
  await expect(agent).toContainText('The demo searched the bundled guide');
  await expect(intent).toBeEnabled();

  await intent.fill('Create a project called Harbour Book.');
  await agent.getByRole('button', { name: 'Send', exact: true }).click();
  const card = agent.getByTestId('plan-card');
  await expect(card).toBeVisible();
  await expect(card).toBeInViewport();
  await card.getByRole('button', { name: 'Approve', exact: true }).click();

  await expect(win(page, 'binder')).toBeVisible();
  await expect(homeDesktop(page)).toHaveCount(0);

  await page.getByTestId('wm-start').click();
  await page.getByRole('menu', { name: 'Start' }).getByRole('menuitem', { name: 'Projects' }).click();
  await expect(homeDesktop(page)).toBeVisible();
  await expect(win(page, 'projects')).toContainText('Harbour Book');
});

test('closed home windows reopen from the taskbar', { tag: '@modern' }, async ({ page }) => {
  await noProject(page);
  const agent = win(page, 'agent');
  await expect(agent.getByTestId('home-agent-panel')).toBeVisible();
  await win(page, 'projects').getByRole('button', { name: 'Minimise Projects' }).click();
  await expect(win(page, 'projects')).toBeHidden();
  await expect(live(page)).toHaveText('Projects minimised');
  await task(page, 'Projects').click();
  await expect(win(page, 'projects')).toBeVisible();

  await win(page, 'projects').getByRole('button', { name: 'Close Projects' }).click();
  await expect(win(page, 'projects')).toHaveCount(0);
  await expect(task(page, 'Projects')).toHaveAttribute('data-state', 'closed');
  await task(page, 'Projects').click();
  await expect(win(page, 'projects')).toBeVisible();
  await expect(live(page)).toHaveText('Projects opened');

  await win(page, 'agent').getByRole('button', { name: 'Close Agent' }).click();
  await win(page, 'projects').getByRole('button', { name: 'Close Projects' }).click();
  await expect(page.getByText('Every window is closed.')).toBeVisible();
  await page.getByRole('button', { name: 'Open Projects' }).click();
  await expect(win(page, 'projects')).toBeVisible();
});

test('the no-project desktop moves by keyboard and comes back after a reload as it was left', { tag: '@modern' }, async ({ page }) => {
  await noProject(page);
  const projects = win(page, 'projects');
  await projects.getByRole('button', { name: 'Minimise Projects' }).focus();
  await page.keyboard.press('Control+Alt+ArrowLeft');
  await expect(projects).toHaveAttribute('data-state', 'snapped');
  await expect(live(page)).toHaveText('Projects snapped to the start half');
  await task(page, 'Agent').click();
  await win(page, 'agent').getByRole('button', { name: 'Minimise Agent' }).click();
  await expect(win(page, 'agent')).toBeHidden();
  await layoutSaved(page);

  await page.reload();
  await expect(homeDesktop(page)).toBeVisible();
  await expect(win(page, 'projects')).toHaveAttribute('data-state', 'snapped');
  await expect(win(page, 'agent')).toHaveAttribute('data-state', 'minimised');
  await expect(task(page, 'Agent')).toHaveAttribute('data-state', 'minimised');
  await task(page, 'Agent').click();
  await expect(win(page, 'agent')).toBeVisible();
});

test('a project has its own agent window, and leaving it brings the no-project desktop back', { tag: '@modern' }, async ({ page }) => {
  await noProject(page);
  await win(page, 'agent').getByRole('button', { name: 'Minimise Agent' }).click();
  await expect(win(page, 'agent')).toBeHidden();
  await layoutSaved(page);
  await win(page, 'projects').getByLabel('Project name').fill('Harbour Book');
  await win(page, 'projects').getByRole('button', { name: 'Create project' }).click();

  await expect(win(page, 'binder')).toBeVisible();
  await expect(homeDesktop(page)).toHaveCount(0);
  await task(page, 'Agent').click();
  const agent = win(page, 'agent');
  await expect(agent).toBeVisible();
  await expect(agent).toHaveAttribute('id', 'wm-agent-main');
  await expect(agent.getByRole('group', { name: 'Mode' })).toBeVisible();
  await expect(agent.getByTestId('home-agent')).toHaveCount(0);

  await page.getByTestId('wm-start').click();
  await page.getByRole('menu', { name: 'Start' }).getByRole('menuitem', { name: 'Projects' }).click();
  await expect(homeDesktop(page)).toBeVisible();
  await expect(win(page, 'projects').getByText('Harbour Book')).toBeVisible();
  await expect(win(page, 'agent')).toHaveAttribute('data-state', 'minimised');
});

test('with Windows off the projects screen is unchanged', { tag: '@modern' }, async ({ page }) => {
  await noProject(page, false);
  await expect(page.getByLabel('Project name')).toBeVisible();
  await expect(page.getByTestId('home-frame')).toHaveCount(0);
  await expect(page.getByTestId('windowed-desktop')).toHaveCount(0);
});

test('a narrow window keeps the projects screen as it was', { tag: '@modern' }, async ({ page }) => {
  await noProject(page);
  await page.setViewportSize({ width: 800, height: 900 });
  await expect(page.getByLabel('Project name')).toBeVisible();
  await expect(page.getByTestId('home-frame')).toHaveCount(0);
});
