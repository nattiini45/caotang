/**
 * Helpers shared by the Playwright suites. Not a spec file: it is imported, never run.
 *
 * The suites read the app through its gestures and through `window.__caotang` (the DEV-only
 * hook in apps/desktop/src/app/test-hook.ts). The hook is read-only, so every assertion
 * about state is an assertion about what the app did, not about what a test poked in.
 */

import { readFileSync } from 'node:fs';

import { expect, type Locator, type Page } from '@playwright/test';

import type { CaotangTestHook } from '../apps/desktop/src/app/test-hook.js';

export async function waitForEditorReady(page: Page): Promise<void> {
  await expect(page.locator('.editor-pane:visible[data-editor-state="ready"]')).toBeVisible();
}

/** Why a spec that opens or saves a project folder skips outside Chromium: Firefox and WebKit have no folder picker, so a writer there uses bundles. */
export const FOLDER_ACCESS_ONLY = 'File System Access is Chromium-only';

/** One row of the activity log, as the hook reports it. */
export interface TraceRow {
  readonly command: string;
  readonly issuedBy: 'user' | 'agent';
  readonly summary: string;
  readonly affected: readonly { readonly nodeId: string; readonly title: string }[];
  readonly undoGroupId: string | null;
}

/*
 * The hook is read through `hook()`, whose `page.evaluate` callback is serialised and run in the browser; the readers below
 * (trace, treeOf, codexOf, …) are its named forms, each with the empty answer a page without the hook gives.
 */

/**
 * The chapter a test makes a media node in, when it asks for one "under the manuscript": the binder offers the media entries on chapters
 * only. It is the manuscript's "Chapter 1", made with the empty manuscript's button when
 * there is none yet.
 */
export async function firstChapter(page: Page): Promise<string> {
  const chapter = binderTitle(page, 'Chapter 1');
  if ((await chapter.count()) === 0) {
    await page.getByRole('button', { name: 'Create Chapter 1' }).click();
    await expect(chapter).toBeVisible();
  }
  return 'Chapter 1';
}

/** Create a project from the projects screen and wait for the writing shell. */
export async function createProject(page: Page, name = 'The Lighthouse Keeper'): Promise<void> {
  await page.goto('/');
  await page.getByLabel('Project name').fill(name);
  await page.getByRole('button', { name: 'Create project' }).click();
  // Classic shows the binder's tree; Modern keeps it in a sidebar that is closed (and inert) until opened, and shows its tab bar.
  await expect(page.getByRole('tree', { name: 'Binder' }).or(page.getByTestId('modern-binder-bar')).first()).toBeVisible();
  await waitForSaved(page);
}

/** The binder row for a title. Rows are `treeitem`s, and the title is the row's text. */
export function binderRow(page: Page, title: string): Locator {
  return page.locator('.row', { has: page.locator('.row-title', { hasText: exactly(title) }) }).first();
}

/**
 * The title of a binder row. A click on a document's title selects it; the row's centre can
 * fall on the status chip, which opens the picker by design, so tests click the title.
 */
export function binderTitle(page: Page, title: string): Locator {
  return binderRow(page, title).locator('.row-title');
}

/** The corkboard card for a title. */
export function card(page: Page, title: string): Locator {
  return page.locator('article.card', { has: page.getByRole('heading', { name: title, exact: true }) });
}

/**
 * A scene made with the binder's New document button and named, so it is open in the editor. With `chapter`, that chapter's title is
 * clicked first and the scene goes into it; without, the scene goes into the selection, and an empty manuscript gets its Chapter 1
 * first (the binder is read as it is, so call this once it is shown). With `text`, the text is typed into the editor and the project
 * is saved.
 */
export async function newScene(page: Page, title: string, opts: { chapter?: string; text?: string } = {}): Promise<void> {
  if (opts.chapter !== undefined) await binderTitle(page, opts.chapter).click();
  else {
    const create = page.getByRole('button', { name: 'Create Chapter 1' });
    if ((await create.count()) > 0) await create.click();
  }
  await page.getByRole('toolbar', { name: 'Binder actions' }).getByRole('button', { name: 'New document' }).click();
  await page.getByRole('textbox', { name: 'Rename Untitled' }).fill(title);
  await page.keyboard.press('Enter');
  if (opts.text !== undefined) {
    await page.getByRole('textbox', { name: 'Document text' }).fill(opts.text);
    await waitForSaved(page);
  }
}

/** A new project named `name` whose Chapter 1 holds one scene, open in the editor; with `text`, typed in and saved. */
export async function projectWithScene(page: Page, name: string, scene = 'The Landing', text?: string): Promise<void> {
  await createProject(page, name);
  await newScene(page, scene, text === undefined ? {} : { text });
}

/**
 * Chooses `item` from a binder row's context menu (`Actions for <title>`), and returns the menu. A plain item is followed by Escape,
 * which leaves the node it made with its default name; a `radio` choice, or `keepOpen`, is not.
 */
export async function binderMenu(page: Page, title: string, item: string, opts: { radio?: boolean; keepOpen?: boolean } = {}): Promise<Locator> {
  await binderTitle(page, title).click({ button: 'right' });
  const menu = page.getByRole('menu', { name: `Actions for ${title}` });
  await menu.getByRole(opts.radio === true ? 'menuitemradio' : 'menuitem', { name: item }).click();
  if (opts.radio !== true && opts.keepOpen !== true) await page.keyboard.press('Escape');
  return menu;
}

/** Makes a media node from the binder menu of `under`; "Manuscript" means its first chapter, since the media entries are on chapters. */
export async function makeUnder(page: Page, under: string, item: string): Promise<void> {
  await binderMenu(page, under === 'Manuscript' ? await firstChapter(page) : under, item);
}

/**
 * Presses Open on the project row naming `name` in the projects list, waiting for the row to load. The list loads after the heading
 * shows, and under a loaded full-suite run that gap is longer than a fixed wait, so the row is waited for by what it shows, not by time.
 */
export async function openProjectRow(page: Page, name?: string, opts: { openLabel?: string } = {}): Promise<void> {
  const row = name === undefined ? page.locator('.project-row') : page.locator('.project-row', { hasText: name });
  await expect(row).toBeVisible({ timeout: 20_000 });
  await row.getByRole('button', { name: opts.openLabel ?? 'Open' }).click();
}

/**
 * Reloads, opens the project from the projects screen (the row naming `name`, when given), and waits for its shell: the binder tree
 * of Classic or the bar of Modern, unless `shell` names the one the spec expects.
 */
export async function reopenProject(page: Page, name?: string, opts: { shell?: 'classic' | 'modern' | 'either' } = {}): Promise<void> {
  await page.reload();
  await openProjectRow(page, name);
  const shell = opts.shell ?? 'either';
  if (shell === 'classic') await expect(page.getByRole('tree', { name: 'Binder' })).toBeVisible();
  else if (shell === 'modern') await expect(page.getByTestId('shell')).toHaveAttribute('data-state', 'modern');
  else await expect(page.getByRole('tree', { name: 'Binder' }).or(page.getByTestId('modern-binder-bar')).first()).toBeVisible({ timeout: 20_000 });
}

/** Leaves the open project for the projects screen, the way the Projects button does. */
export async function leaveProject(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Projects', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Projects in this browser' })).toBeVisible();
}

/**
 * Has the browser answer, before any page script runs, whether it keeps this origin's storage: `persisted()` gives `answer`, and so
 * does `persist()` unless `askable` is false (then a request is the browser's own). Kept, the storage banner stays away; not kept, it
 * shows.
 */
export async function storageKept(page: Page, answer: boolean, askable = true): Promise<void> {
  await page.addInitScript(({ answer, askable }) => {
    const storage = (globalThis as unknown as { navigator: { storage?: object } }).navigator.storage;
    if (storage === undefined) return;
    const proto = Object.getPrototypeOf(storage) as Record<string, unknown>;
    proto['persisted'] = async () => answer;
    if (askable) proto['persist'] = async () => answer;
  }, { answer, askable });
}

/**
 * The sample project, opened by the first-run card's read-only demo. `goto` (default true) loads the projects screen first; `report`
 * also waits for the demo's first answer; `ready` replaces the wait for the Binder tree, for a layout that keeps it in a drawer.
 */
export async function openSample(page: Page, opts: { goto?: boolean; report?: boolean; ready?: (page: Page) => Promise<void> } = {}): Promise<void> {
  if (opts.goto ?? true) await page.goto('/');
  await page.getByRole('button', { name: 'Check for continuity problems', exact: true }).click();
  if (opts.ready === undefined) await expect(page.getByRole('tree', { name: 'Binder' })).toBeVisible();
  else await opts.ready(page);
  if (opts.report === true) await expect(page.locator('.agent-report-text').first()).toBeVisible();
}

export interface OpenSettingsOptions {
  /** Load the projects screen first. */
  readonly goto?: boolean;
  /** The section to show, by its id (`data-section`: providers, agent, appearance, …), which reads the same in every language. */
  readonly tab?: string;
  /** Modern opens Settings from the top ornament's More menu. */
  readonly shell?: 'classic' | 'modern';
  /** The language the button and the menu are named in. */
  readonly lang?: 'en' | 'de';
  /** How Classic's Settings button is reached: by its name (default), by its test id (any language), or focused and pressed with Enter. */
  readonly via?: 'name' | 'testid' | 'keyboard';
}

const SETTINGS_WORDS = { en: { settings: 'Settings', more: 'More' }, de: { settings: 'Einstellungen', more: 'Mehr' } } as const;

/** Opens Settings and returns it, shown, on `tab` when one is named. */
export async function openSettings(page: Page, opts: OpenSettingsOptions = {}): Promise<Locator> {
  const words = SETTINGS_WORDS[opts.lang ?? 'en'];
  if (opts.goto === true) await page.goto('/');
  if (opts.shell === 'modern') {
    await page.getByTestId('modern-top-ornament').getByRole('button', { name: words.more, exact: true }).click();
    await page.getByRole('menuitem', { name: words.settings, exact: true }).click();
  } else if (opts.via === 'keyboard') {
    await page.getByTestId('open-settings').focus();
    await page.keyboard.press('Enter');
  } else if (opts.via === 'testid') {
    await page.getByTestId('open-settings').click();
  } else {
    await page.getByRole('button', { name: words.settings, exact: true }).click();
  }
  const settings = page.getByTestId('settings');
  await expect(settings).toBeVisible();
  if (opts.tab !== undefined) await settings.locator(`[data-section="${opts.tab}"]`).click();
  return settings;
}

/** Closes Settings by its header's one button, which reads Close in any language, and waits for it to go. */
export async function closeSettings(settings: Locator): Promise<void> {
  await settings.locator('.settings-head button').click();
  await expect(settings).toBeHidden();
}

/** Drag one storyboard card to another through stepped mouse input and wait for the board's real drop-target state. */
export async function dragShotCard(page: Page, source: Locator, target: Locator): Promise<void> {
  await dragVisibleElement(page, source, target, /is-drop-target/);
}

async function visibleDragPoint(locator: Locator, purpose: 'source' | 'target', position?: { x: number; y: number }): Promise<{ x: number; y: number }> {
  const point = await locator.evaluate((element, { purpose, position }) => {
    const box = element.getBoundingClientRect();
    const receives = (x: number, y: number) => {
      const hit = document.elementFromPoint(x, y);
      return element.contains(hit) && (purpose !== 'source' || hit?.closest('button, input, textarea, select, a, [contenteditable="true"]') === null);
    };
    if (position !== undefined) {
      const requested = { x: box.x + position.x, y: box.y + position.y };
      return receives(requested.x, requested.y) ? requested : null;
    }
    const preferred = { x: box.x + box.width / 2, y: purpose === 'source' ? Math.min(box.y + 32, box.bottom - 4) : box.y + box.height * 0.75 };
    if (receives(preferred.x, preferred.y)) return preferred;
    for (let y = Math.min(box.bottom, innerHeight) - 4; y > Math.max(box.top, 0); y -= 8) {
      for (let x = Math.max(box.left, 0) + 4; x < Math.min(box.right, innerWidth); x += 8) {
        if (receives(x, y)) return { x, y };
      }
    }
    return null;
  }, { purpose, position });
  if (point === null) throw new Error(`${purpose} element has no visible, unobscured native drag point`);
  return point;
}

export async function dragVisibleElement(page: Page, source: Locator, target: Locator, dropTargetClass?: RegExp, targetPosition?: { x: number; y: number }): Promise<void> {
  await source.scrollIntoViewIfNeeded();
  const start = await visibleDragPoint(source, 'source');
  const started = await source.evaluateHandle((element) => {
    const state = { started: false };
    element.addEventListener('dragstart', () => { state.started = true; }, { once: true });
    return state;
  });
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  try {
    await page.mouse.move(start.x + 10, start.y, { steps: 4 });
    await expect.poll(() => started.evaluate((state) => state.started)).toBe(true);
    await target.evaluate((element) => element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }));
    const end = await visibleDragPoint(target, 'target', targetPosition);
    await page.mouse.move(end.x, end.y, { steps: 12 });
    await page.mouse.move(end.x, end.y);
    if (dropTargetClass !== undefined) await expect(target).toHaveClass(dropTargetClass);
    const receiver = await target.evaluate((element, point) => {
      const hit = document.elementFromPoint(point.x, point.y);
      return { inside: element.contains(hit), point, target: element.getBoundingClientRect().toJSON(), hit: hit?.outerHTML.slice(0, 300) };
    }, end);
    if (!receiver.inside) {
      throw new Error(`target element no longer receives the native drop point: ${JSON.stringify(receiver)}`);
    }
  } finally {
    await page.mouse.up();
    await started.dispose();
  }
}

/** Match a text exactly, so "Chapter 1" does not also match "Chapter 10". */
function exactly(text: string): RegExp {
  return new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
}

/** A pattern for visible text that holds isolated writer values: the isolation marks may sit between any two characters. `exact` anchors it to the whole text. */
export function loose(text: string, exact = false): RegExp {
  const marks = '[\\u2066-\\u2069]*';
  const body = [...text].map((char) => char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join(marks);
  return new RegExp(exact ? `^${marks}${body}${marks}$` : body);
}

/** A region's text with the visible writer-text isolates removed, for a sentence that names several titles. */
export function withoutIsolates(value: string | null): string {
  return (value ?? '').replace(/[\u2066-\u2069]/g, '');
}

/**
 * A writer-typed value as a message renders it for a locator: optionally wrapped in the bidi
 * isolates FSI/PDI (U+2068/U+2069) that visible writer text carries (i18n.md §5.3), and escaped for
 * a RegExp. An exact string assertion no longer matches once the value is isolated.
 */
export function writerText(value: string): string {
  return `\\u2068?${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\u2069?`;
}

/** A saved-profile line ("Saved “name”."), tolerating the isolates around the writer-typed profile name. */
export function savedMessage(name: string): RegExp {
  return new RegExp(`Saved “${writerText(name)}”\\.`);
}

type Hook = CaotangTestHook;
type HookArgs<K extends keyof Hook> = Hook[K] extends (...args: infer A) => unknown ? A : never;
type HookResult<K extends keyof Hook> = Hook[K] extends (...args: never[]) => infer R ? R : never;

/** One method of `window.__caotang`, called in the page: its answer, or `null` when the page has no hook (a production build). */
export async function hook<K extends keyof Hook>(page: Page, method: K, ...args: HookArgs<K>): Promise<HookResult<K> | null> {
  const answer = await page.evaluate(({ method, args }) => {
    const caotang = (globalThis as unknown as { __caotang?: Record<string, (...values: unknown[]) => unknown> }).__caotang;
    return caotang === undefined ? null : caotang[method]?.(...args);
  }, { method, args });
  return (answer ?? null) as HookResult<K> | null;
}

/** Every activity row, in order. */
export async function trace(page: Page): Promise<TraceRow[]> {
  return (await hook(page, 'activity')) ?? [];
}

/** Only the names, in order — the shape the trace assertions compare. */
export async function traceNames(page: Page): Promise<string[]> {
  return (await trace(page)).map((row) => row.command);
}

/** How many activity rows a command has: the number of times it actually ran. */
export async function countOf(page: Page, command: string): Promise<number> {
  return (await traceNames(page)).filter((name) => name === command).length;
}

/** One dispatch the bus turned away, as the hook reports it. */
export interface RejectedRow {
  readonly command: string;
  readonly issuedBy: 'user' | 'agent';
  readonly code: string;
}

/**
 * Every dispatch the bus turned away, in order. A refused command writes no activity row (command-bus
 * §8: one entry per executed command), so `trace` cannot show one: a test that must rule a command out
 * reads this as well.
 */
export async function rejected(page: Page): Promise<RejectedRow[]> {
  return (await hook(page, 'rejected')) ?? [];
}

/**
 * Stop the page's clock a second from now, so the test decides when time passes. The clock must already
 * be installed (`page.clock.install()`, before the page loads); after this, a timer fires only when the
 * test runs the clock forward with `page.clock.runFor`. That is how the debounce is measured exactly.
 */
export async function freezeClock(page: Page): Promise<void> {
  const now = await page.evaluate(() => Date.now());
  await page.clock.pauseAt(now + 1_000);
}

/** The command names with the view events removed: what changed the project. */
export async function projectTrace(page: Page): Promise<string[]> {
  return (await traceNames(page)).filter((name) => !name.startsWith('view.'));
}

/** The open project's id, from the hook. */
export async function projectIdOf(page: Page): Promise<string | null> {
  return hook(page, 'projectId');
}

/**
 * Clicks the interface-language radio for `tag` after the catalogue module is warm. A language
 * switch awaits a lazy `import()` of the catalogue (apps/desktop/src/i18n/language.ts); on a
 * contended runner a cold transform can outlast the plain assertion deadline (#667), so the warm
 * goes through the app's own loader first — a real load of the same module the radio's switch then
 * finds in the browser's module map. A failed warm is ignored: the switch reports it like any
 * failed load. Specs that intercept the catalogue route call the radio's click directly.
 */
export async function chooseInterfaceLanguage(page: Page, scope: Page | Locator, tag: string): Promise<void> {
  const runtimeUrl = `${new URL(page.url()).origin}/src/i18n/runtime.ts`;
  const runtimeProbe = await page.context().request.get(runtimeUrl);
  if (runtimeProbe.ok() && (runtimeProbe.headers()['content-type'] ?? '').includes('javascript')) {
    await page.evaluate(async (t) => {
      try {
        const specifier = '/src/i18n/runtime.ts';
        const runtime = (await import(specifier)) as { loadMessages: (tag: string) => Promise<unknown> };
        await runtime.loadMessages(t);
      } catch {
        /* the switch surfaces a failed catalogue load itself */
      }
    }, tag);
  }
  await scope.locator(`input[name="interface-language"][value="${tag}"]`).click();
}

/** The shell's save indicator reads "saved": every change has reached the browser store. */
export async function waitForSaved(page: Page): Promise<void> {
  await expect(page.getByTestId('save-state')).toHaveAttribute('data-state', 'saved');
}

export async function waitForShell(page: Page, shell: 'classic' | 'modern'): Promise<void> {
  await expect(page.getByTestId('shell')).toHaveAttribute('data-state', shell);
}

/** The Classic shell's Inspector panel. */
export function inspector(page: Page): Locator {
  return page.getByRole('complementary', { name: 'Inspector' });
}

/** The synopsis of a binder node, as the project holds it now. */
export async function synopsisOf(page: Page, title: string): Promise<string> {
  return (await treeOf(page)).find((row) => row.title === title)?.synopsis ?? '';
}

/** The first-run card's button for one demo, by its label. */
export function demoButton(page: Page, label: string): Locator {
  return page.getByRole('button', { name: label, exact: true });
}

/** A page of the same browser context: it shares the browser's storage with the first, as a second tab does. */
export async function secondTab(page: Page): Promise<Page> {
  const other = await page.context().newPage();
  await other.goto('/');
  return other;
}

/**
 * Another writer stores newer text for the scene at the revision the tab holds: the store's own write, as a second writer
 * would make it.
 */
export async function storeNewerText(other: Page, projectId: string | null, sceneId: string): Promise<void> {
  const row = await idbGet<{ projectId: string; id: string; body: string; revision: number }>(other, 'caotang', 'documents', [projectId ?? '', sceneId]);
  if (row === undefined) throw new Error(`the store holds no document ${sceneId}`);
  await idbPut(other, 'caotang', 'documents', { ...row, body: 'Written in another tab.\n', revision: row.revision + 1 });
}

/** Show the raw Ink source in a dialogue container whose edit pane defaults to its line editor. */
export async function showInkSource(page: Page): Promise<void> {
  const mode = page.locator('.dlg-edit-mode').getByRole('radio').nth(1);
  await expect(mode).toBeVisible();
  await mode.click();
}

/** Read a document's body through the hook. */
export async function bodyOf(page: Page, docId: string): Promise<string | null> {
  return hook(page, 'body', docId);
}

/** The body of the node titled `title`, or `''` when there is no such node or it has no body. */
export async function bodyByTitle(page: Page, title: string): Promise<string> {
  const id = (await treeOf(page)).find((node) => node.title === title)?.id;
  return (id === undefined ? null : await bodyOf(page, id)) ?? '';
}

/** The node id for a title, read from the hook's tree. */
export async function idOf(page: Page, title: string): Promise<string> {
  const id = (await treeOf(page)).find((node) => node.title === title)?.id;
  if (id === undefined) throw new Error(`no node titled "${title}"`);
  return id;
}

/** One node of the project's tree, as the hook reports it. */
export interface TreeNode {
  id: string;
  parentId: string | null;
  type: string;
  title: string;
  kind: string | null;
  synopsis: string;
  keywords: string[];
  excludeFromCompile: boolean;
  status: string | null;
  label: string | null;
}

/** The project's tree, as the hook reports it. */
export async function treeOf(page: Page): Promise<TreeNode[]> {
  return ((await hook(page, 'tree')) ?? []) as unknown as TreeNode[];
}

/** Codex entries as the manifest holds them. */
export async function codexOf(page: Page): Promise<HookResult<'codex'>> {
  return (await hook(page, 'codex')) ?? [];
}

/** What a scene's timeline declarations may hold; a spec names the fields it reads with the type parameter. */
export interface SceneMetaRow {
  pov?: string;
  dayOffset?: number;
  durationDays?: number;
  expectedPresent?: string[];
  locations?: string[];
  threads?: { id: string; payoff: string }[];
}

/** Timeline declarations by document id, as the coherence file holds them. */
export async function sceneMetaOf<T = SceneMetaRow>(page: Page): Promise<Record<string, T>> {
  return ((await hook(page, 'sceneMeta')) ?? {}) as Record<string, T>;
}

/** The hall the manifest holds, or `null`. */
export async function hallOf(page: Page): Promise<HookResult<'hall'>> {
  return hook(page, 'hall');
}

/** How many undo groups the session holds. */
export async function undoGroupsOf(page: Page): Promise<number> {
  return (await hook(page, 'undoGroups')) ?? 0;
}

/** The persistence status the save indicator shows, or `null`. */
export async function saveStateOf(page: Page): Promise<string | null> {
  return hook(page, 'saveState');
}

/** The project's own words for codex types. */
export async function codexTypeLabelsOf(page: Page): Promise<Readonly<Record<string, string>>> {
  return (await hook(page, 'codexTypeLabels')) ?? {};
}

/** The picture registry: its records and its placements. */
export async function picturesOf(page: Page): Promise<HookResult<'pictures'>> {
  return (await hook(page, 'pictures')) ?? { records: [], links: [] };
}

/** Whether a title exists anywhere in the project tree. */
export async function hasTitle(page: Page, title: string): Promise<boolean> {
  return (await treeOf(page)).some((node) => node.title === title);
}

/** The range the shown editor has selected, as body offsets in its document, or `null` when nothing is selected. */
export async function selectionOf(page: Page): Promise<{ docId: string; from: number; to: number } | null> {
  return hook(page, 'selection');
}

export type ImeBelt = 'isComposing' | 'keyCode';

/**
 * Compose `text` into a text field and confirm it with Enter, the way an input method does (#188): `compositionstart`, the candidate
 * typed in, the confirming Enter (`isComposing`, or only `keyCode` 229 as Safari reports the last one), then `compositionend`.
 * Resolves to whether a handler cancelled the Enter (`preventDefault`). A field leaves it alone; the agent's Intent box, which is in
 * a form, cancels it so the form is not submitted.
 */
export async function composeAndConfirm(field: Locator, text: string, belt: ImeBelt = 'isComposing'): Promise<boolean> {
  await field.focus();
  return field.evaluate(
    (element, { text, belt }) => {
      const input = element as HTMLInputElement;
      input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
      // React tracks a field's value through the prototype's setter, so the candidate goes in the way the browser puts it in.
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setValue?.call(input, text);
      input.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: text }));
      input.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertCompositionText', isComposing: true }));
      // Each belt alone: Chromium and Firefox say isComposing; Safari's last Enter says only keyCode 229.
      const enter = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true, isComposing: belt === 'isComposing' });
      if (belt === 'keyCode') Object.defineProperty(enter, 'keyCode', { value: 229 });
      input.dispatchEvent(enter);
      input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: text }));
      return enter.defaultPrevented;
    },
    { text, belt },
  );
}

/** The IndexedDB databases the app keeps. */
export type AppDatabase = 'caotang' | 'caotang-app' | 'caotang-assets' | 'caotang-provider-keys';

interface IdbCall {
  readonly db: AppDatabase;
  readonly store: string;
  readonly op: 'get' | 'put' | 'count' | 'keys';
  readonly key?: IDBValidKey | undefined;
  readonly value?: unknown;
}

/**
 * One request against one of the app's object stores, in the page, in a transaction of its own. The database is opened at whatever
 * version it is, so a spec that needs a particular version (an upgrade test) opens it itself. A database the app has not opened yet
 * would be created empty here, so call these once the app has started.
 */
async function idb(page: Page, call: IdbCall): Promise<unknown> {
  // The key travels as `unknown`: IDBValidKey is recursive, which Playwright's argument typing cannot unfold.
  const arg: Omit<IdbCall, 'key'> & { readonly key?: unknown } = call;
  return page.evaluate(async ({ db: name, store, op, key: raw, value }) => {
    const key = raw as IDBValidKey | undefined;
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise<unknown>((resolve, reject) => {
        const transaction = db.transaction(store, op === 'put' ? 'readwrite' : 'readonly');
        const objects = transaction.objectStore(store);
        const request =
          op === 'get' ? objects.get(key as IDBValidKey)
          : op === 'count' ? objects.count(key)
          : op === 'keys' ? objects.getAllKeys()
          : key === undefined ? objects.put(value) : objects.put(value, key);
        transaction.oncomplete = () => resolve(request.result);
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
      });
    } finally {
      db.close();
    }
  }, arg);
}

/** The record stored under `key`, or `undefined`. A store with an in-line key (the app's `kv`) gives back the whole `{ key, value }` row. */
export async function idbGet<T>(page: Page, db: AppDatabase, store: string, key: IDBValidKey): Promise<T | undefined> {
  return (await idb(page, { db, store, op: 'get', key })) as T | undefined;
}

/** Writes `value`; `key` only for a store whose keys are out of line (an in-line store reads the key from the value). */
export async function idbPut(page: Page, db: AppDatabase, store: string, value: unknown, key?: IDBValidKey): Promise<void> {
  await idb(page, { db, store, op: 'put', key, value });
}

/** How many records the store holds, or how many under `key`. */
export async function idbCount(page: Page, db: AppDatabase, store: string, key?: IDBValidKey): Promise<number> {
  return (await idb(page, { db, store, op: 'count', key })) as number;
}

/** Every key in the store, in key order. */
export async function idbKeys(page: Page, db: AppDatabase, store: string): Promise<IDBValidKey[]> {
  return (await idb(page, { db, store, op: 'keys' })) as IDBValidKey[];
}

/** A file the page downloaded: its suggested name, where Playwright saved it, and its bytes. */
export interface Downloaded {
  readonly name: string;
  readonly path: string;
  readonly bytes: Buffer;
  /** The bytes as text: UTF-8 unless another encoding is named (`latin1` for a PDF's operators). */
  text(encoding?: BufferEncoding): string;
}

/** Runs `trigger` while waiting for the download it starts, and reads the file. */
export async function downloadOf(page: Page, trigger: () => Promise<unknown>): Promise<Downloaded> {
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), trigger()]);
  const path = await download.path();
  const bytes = readFileSync(path);
  return { name: download.suggestedFilename(), path, bytes, text: (encoding = 'utf8') => bytes.toString(encoding) };
}

/** Opens the Export dialog from Compile… and returns it, shown. */
export async function openExport(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Compile…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Export' });
  await expect(dialog).toBeVisible();
  return dialog;
}

/**
 * Compiles through the Export dialog: `part` (what to export) and `format` are the radios to check, by their names, and `button` the one
 * that starts it. Resolves to the download, with the dialog it came from.
 */
export async function compile(
  page: Page,
  opts: { format: string | RegExp; part?: string | RegExp; button?: 'Compile' | 'Compile anyway' },
): Promise<Downloaded & { readonly dialog: Locator }> {
  const dialog = await openExport(page);
  if (opts.part !== undefined) await dialog.getByRole('radio', { name: opts.part }).check();
  await dialog.getByRole('radio', { name: opts.format }).check();
  const file = await downloadOf(page, () => dialog.getByRole('button', { name: opts.button ?? 'Compile', exact: true }).click());
  return { ...file, dialog };
}

/**
 * One scripted MCP server a development page answers from `__caotangMcpFixture` (apps/desktop/src/app/mcp.ts, `FixtureServer`): what it
 * lists, what a call returns, a slow call's progress and a mid-call question.
 */
export interface McpFixtureServer {
  readonly tools: readonly unknown[];
  readonly content?: readonly unknown[];
  readonly resources?: readonly unknown[];
  readonly templates?: readonly unknown[];
  readonly prompts?: readonly unknown[];
  readonly resourceText?: string;
  readonly resourcesError?: string;
  readonly slow?: { readonly tool: string; readonly progress?: readonly unknown[]; readonly hold?: boolean };
  readonly elicit?: { readonly tool: string; readonly params: unknown };
}

/** Installs fixture MCP servers, by URL, before the page loads, so nothing reaches a network host. */
export async function mcpFixture(page: Page, servers: Readonly<Record<string, McpFixtureServer>>): Promise<void> {
  await page.addInitScript((fixture) => {
    (globalThis as unknown as { __caotangMcpFixture: unknown }).__caotangMcpFixture = fixture;
  }, servers);
}
