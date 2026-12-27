/**
 * What every shell spec does with the application: launch it on a profile of its own, answer its folder picker, and end it.
 *
 * Dialogs. A session with words still being written warns before the window unloads (`Workspace`'s `beforeunload` guard), and
 * Playwright's own handling of that dialog races the window going away: it calls `Page.handleJavaScriptDialog` for a dialog that is
 * already gone, fails the test with "No dialog is showing", and can leave the worker teardown waiting. Dismissing from a listener of
 * the spec's own makes the teardown deterministic without changing anything a test asserts — the warning is the app's, not a check.
 *
 * Ending (#788). A spec that is finished with the app is not a writer being asked whether to keep their words, but
 * `electron.close()` goes through the window's unload, where the app's `beforeunload` guard asks exactly that question whenever the
 * session has not finished saving or a background task is still being drafted. Chromium raises the warning, the answer races
 * Playwright's own teardown of the page, and a warning answered with "stay" cancels the unload: the window stays up, the application
 * never quits, and the test spends its whole budget waiting for a close that cannot finish. Asking the main process to exit ends the
 * app without an unload at all. An app that is already gone is nothing to end, and one that will not go reports why within a bound
 * of its own rather than as a test timeout.
 */

import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { _electron, expect } from '@playwright/test';
import type { Dialog, ElectronApplication, Page } from '@playwright/test';

import type {} from '../src/folder-contract.cjs';

const executablePath = createRequire(import.meta.url)('electron') as string;
// No trailing separator: on Windows a trailing backslash escapes the closing quote when Playwright builds the launch
// command line, so the app path would swallow the next argument and Electron would never open the window.
const shell = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]+$/, '');

/** How long the app is given to say whether it is still there. An answer is immediate, so this is only ever a stalled app. */
const PROBE_MS = 2_000;
/** How long it is given to go once the exit is asked for. An exit is immediate too, so this is only ever an app that will not go. */
const EXIT_MS = 8_000;

/** Dismisses the dialogs of every window the application has, and of every one it opens later. */
export function dismissDialogs(electron: ElectronApplication): void {
  const watch = (page: Page): void => {
    page.on('dialog', (dialog: Dialog) => void dialog.dismiss().catch(() => undefined));
  };
  for (const page of electron.windows()) watch(page);
  electron.on('window', watch);
}

/** The sandboxed shell on its own profile folder, with any further arguments, its dialogs dismissed. */
export async function launch(profile: string, extra: readonly string[] = []): Promise<ElectronApplication> {
  await mkdir(profile, { recursive: true });
  // English UI for the smoke assertions: the host's display language is not part of what the shell tests check.
  const electron = await _electron.launch({ executablePath, args: ['--lang=en-US', shell, `--user-data-dir=${profile}`, ...extra], chromiumSandbox: true });
  dismissDialogs(electron);
  return electron;
}

/** Answers the shell's next folder pickers with `path`. */
export async function choose(electron: ElectronApplication, path: string): Promise<void> {
  await electron.evaluate(({ dialog }, selected) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] });
  }, path);
}

/** The studio's first window, once its projects list is on screen. */
export async function studio(electron: ElectronApplication): Promise<Page> {
  const page = await electron.firstWindow();
  await expect(page.getByRole('textbox', { name: 'Project name' })).toBeVisible();
  return page;
}

/** Creates the project `name` in `folder` (made if missing) through the folder picker, and returns the window it opened in. */
export async function createProject(electron: ElectronApplication, folder: string, name: string): Promise<Page> {
  await mkdir(folder, { recursive: true });
  await choose(electron, folder);
  const page = await electron.firstWindow();
  await page.getByRole('textbox', { name: 'Project name' }).fill(name);
  await page.getByRole('button', { name: 'Create project', exact: true }).click();
  await expect(page.getByText(name, { exact: true })).toBeVisible();
  return page;
}

/** The grant id of the first folder the page's recent-folder list names. */
export async function recentFolderId(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const folders = await window.caotangDesktop?.folders.recentFolders();
    if (folders === undefined || !folders.ok || !folders.value[0]) throw new Error('No recent project folder');
    return folders.value[0].id;
  });
}

/**
 * Whether the app still answers. A closed one refuses everything Playwright asks of it — including anything that would tell us it is
 * closed — so the answer is found by asking it something harmless; an app that does not answer at all is left to the exit below, which
 * reports it.
 */
export async function applicationAnswers(electron: ElectronApplication): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stalled = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(true), PROBE_MS); });
  const probe = Promise.resolve().then(() => electron.evaluate(() => true)).then(() => true, () => false);
  try {
    return await Promise.race([probe, stalled]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Ends the application now, and resolves once it has gone. */
export async function closeShell(electron: ElectronApplication): Promise<void> {
  // Heard from before the probe, so an app that goes while it is being asked about is still seen going.
  const closed = electron.waitForEvent('close').then(() => true, () => true);
  // A spec reaches its `finally` after whatever it was doing, and an app that ended on its own — the shell's own `fail()` exits that
  // way — has been gone for a while by then. There is nothing to end, and the failure that ended it is the one worth reporting.
  if (!await applicationAnswers(electron)) return;
  /** What the exit request came to, or `null` while it has not answered: an app that exits answers by closing the connection. */
  let request: string | null = null;
  // Asked for and not awaited: the app goes before the reply can come back, so a reply is not something to wait for.
  void electron.evaluate(({ app }) => { app.exit(0); }).catch((reason: unknown) => {
    request = `the exit request failed: ${reason instanceof Error ? reason.message : String(reason)}`;
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), EXIT_MS); });
  try {
    if (!await Promise.race([closed, deadline])) {
      throw new Error(`The application did not exit within ${EXIT_MS} ms: ${request ?? 'the exit request never answered'}.`);
    }
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Launches the shell, runs `run` with it, and ends it whichever way `run` went. */
export async function withShell<T>(profile: string, run: (electron: ElectronApplication) => Promise<T>, extra: readonly string[] = []): Promise<T> {
  const electron = await launch(profile, extra);
  try {
    return await run(electron);
  } finally {
    await closeShell(electron);
  }
}
