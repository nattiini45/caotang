import type { CDPSession, Locator, Page } from '@playwright/test';
import { expect, test } from '@playwright/test';

import {
  COMPOSITION_SCRIPTS,
  IME_SURFACES,
  TOTAL_COMPOSITIONS,
  WORD_TABLE_SIZES,
  scriptsFor,
  type CompositionScript,
  type ImeLanguage,
  type ImeSurface,
} from './ime-composition-corpus.js';
import { importAndSave, previewOf } from './import-flow.js';
import { chooseFile } from './import-support.js';
import { binderTitle, bodyOf, createProject, idOf, newScene, waitForSaved } from './support.js';

/**
 * Input-method composition in the live editor, driven through Chromium's DevTools protocol (#397).
 *
 * Each of the 500 scripted compositions (e2e/ime-composition-corpus.ts) is a real browser composition: Input.imeSetComposition
 * shows the preedit, Input.insertText commits the candidate, and the app's own ProseMirror editor receives the events, updates the
 * document and saves the scene through its autosave. The suite checks after every commit that no character was lost, doubled or
 * left behind as stray preedit (Latin letters for pinyin and kana, compatibility jamo for Hangul), and measures commit to paint
 * as the compositionend event to the end of the frame that paints the commit (requestAnimationFrame then a 0 ms timer, the
 * after-paint mark; p95 at most 33 ms, two frames at 60 Hz).
 *
 * The surfaces come from the upstream cases the issue names: heading and list (ueberdosis/tiptap#7271), stored marks, and a table
 * cell (ProseMirror/prosemirror-tables#334). Caotang's editor has no table nodes (editor-engine §3.3 and D2: a GFM table degrades
 * to one paragraph per row), so the table case is covered where Caotang can hold one: the degraded row paragraph of a Markdown
 * table imported through the binder, composed in like any other block. Nested blocks the editor does have are covered too: a list
 * item and a blockquote paragraph.
 *
 * Run all 500 with:
 *   pnpm exec playwright test --project=chromium e2e/ime-composition.spec.ts
 * It is Chromium-only (CDP): playwright.config.ts lists it in chromiumOnlySpecs, so Firefox and WebKit skip it.
 */

const MAX_P95_MS = 33;

interface Target {
  readonly selector: string;
  readonly prefix: string | null;
}

interface CommitSample {
  readonly eventAt: number;
  readonly paintAt: number;
  readonly delta: number;
  readonly blockText: string | null;
  readonly strongText: string;
  readonly emText: string;
}

interface DriveOptions {
  readonly target: Target;
  readonly lead: string;
  readonly expectBold: boolean;
  readonly expectItalic: boolean;
}

interface Driven {
  readonly commits: string;
  readonly blockText: string;
  readonly deltas: readonly number[];
}

/** One composition: preedit updates, then the commit, timed from its compositionend to the next animation frame. */
function armCommit(page: Page, target: Target): Promise<void> {
  return page.evaluate(({ selector, prefix }) => {
    const root = document.querySelector('[role="textbox"][aria-label="Document text"]');
    if (!(root instanceof HTMLElement)) throw new Error('the editor surface is not mounted');
    const blockOf = (): Element | null => {
      const candidates = Array.from(root.querySelectorAll(selector));
      return prefix === null ? (candidates[0] ?? null) : (candidates.find((node) => (node.textContent ?? '').startsWith(prefix)) ?? null);
    };
    (window as unknown as { __imeCommit?: Promise<CommitSample> }).__imeCommit = new Promise((resolve) => {
      root.addEventListener('compositionend', () => {
        const eventAt = performance.now();
        // requestAnimationFrame then a 0 ms timer is the after-paint mark: the timer runs once the frame that painted the
        // commit has finished its rendering steps, so the delta is the whole commit-to-paint span and not just to the
        // start of the frame (the animation frame timestamp can even precede the event by a few milliseconds).
        requestAnimationFrame(() => {
          setTimeout(() => {
            const paintAt = performance.now();
            const block = blockOf();
            resolve({
              eventAt,
              paintAt,
              delta: Math.max(0, paintAt - eventAt),
              blockText: block === null ? null : (block.textContent ?? ''),
              strongText: block === null ? '' : Array.from(block.querySelectorAll('strong')).map((el) => el.textContent ?? '').join(''),
              emText: block === null ? '' : Array.from(block.querySelectorAll('em')).map((el) => el.textContent ?? '').join(''),
            });
          }, 0);
        });
      }, { once: true });
    });
  }, { selector: target.selector, prefix: target.prefix });
}

function settle(page: Page): Promise<CommitSample> {
  return page.evaluate(async () => {
    return (await (window as unknown as { __imeCommit: Promise<CommitSample> }).__imeCommit);
  });
}

function readBlockText(page: Page, target: Target): Promise<string | null> {
  return page.evaluate(({ selector, prefix }) => {
    const root = document.querySelector('[role="textbox"][aria-label="Document text"]');
    if (!(root instanceof HTMLElement)) return null;
    const candidates = Array.from(root.querySelectorAll(selector));
    const block = prefix === null ? (candidates[0] ?? null) : (candidates.find((node) => (node.textContent ?? '').startsWith(prefix)) ?? null);
    return block === null ? null : (block.textContent ?? '');
  }, { selector: target.selector, prefix: target.prefix });
}

function percentile(values: readonly number[], fraction: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.max(0, Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1));
  return sorted[index] ?? 0;
}

function reportPerformance(surface: ImeSurface, count: number, deltas: readonly number[]): void {
  const p50 = percentile(deltas, 0.5);
  const p95 = percentile(deltas, 0.95);
  const max = Math.max(...deltas);
  test.info().annotations.push({
    type: 'ime-commit-to-paint',
    description:
      surface + ': ' + count + ' compositions; p50 ' + p50.toFixed(1) + ' ms, p95 ' + p95.toFixed(1) + ' ms, max ' + max.toFixed(1) + ' ms',
  });
  expect(p95, 'commit-to-paint p95 on ' + surface + ' is at most ' + MAX_P95_MS + ' ms').toBeLessThanOrEqual(MAX_P95_MS);
}

/** Drives every script through the editor one at a time, checking the block after each commit. */
async function drive(page: Page, cdp: CDPSession, scripts: readonly CompositionScript[], options: DriveOptions): Promise<Driven> {
  const deltas: number[] = [];
  let commits = '';
  let lastText = '';
  for (const [index, script] of scripts.entries()) {
    for (const step of script.preedit) {
      await cdp.send('Input.imeSetComposition', { text: step, selectionStart: step.length, selectionEnd: step.length });
    }
    if (index === 0) {
      const shown = await readBlockText(page, options.target);
      expect(shown, 'script ' + script.id + ': the preedit reaches the block before the commit').toBe(
        options.lead + commits + (script.preedit[script.preedit.length - 1] ?? ''),
      );
    }
    await armCommit(page, options.target);
    await cdp.send('Input.insertText', { text: script.commit });
    const sample = await settle(page);
    const text = sample.blockText ?? '';
    const expected = options.lead + commits + script.commit;
    expect(text, 'script ' + script.id + ' (' + script.language + ', ' + script.surface + ', commit ' + script.commit + ')').toBe(expected);
    const suffix = text.slice(options.lead.length);
    if (script.language === 'hangul') {
      expect(/[\u3130-\u318F]/.test(suffix), 'script ' + script.id + ': no compatibility jamo left behind').toBe(false);
    } else {
      expect(/[A-Za-z]/.test(suffix), 'script ' + script.id + ': no stray preedit letters left behind').toBe(false);
      expect(/[0-9]/.test(suffix), 'script ' + script.id + ': no stray preedit digit left behind').toBe(false);
    }
    if (options.expectBold) {
      expect(sample.strongText, 'script ' + script.id + ': the stored bold mark holds every committed character').toBe(expected);
    }
    if (options.expectItalic) {
      expect(sample.emText, 'script ' + script.id + ': the stored italic mark holds every committed character').toBe(expected);
    }
    commits += script.commit;
    lastText = text;
    deltas.push(sample.delta);
  }
  return { commits, blockText: lastText, deltas };
}

async function openBlankScene(page: Page, project: string): Promise<{ surface: Locator; docId: string }> {
  await createProject(page, project);
  await newScene(page, 'Composition');
  await expect(page.locator('.caotang-editor')).toHaveAttribute('data-state', 'ready');
  const surface = page.getByRole('textbox', { name: 'Document text' });
  await expect(surface).toBeVisible();
  const docId = await idOf(page, 'Composition');
  return { surface, docId };
}

/** Focuses the surface and makes the block the writer sees: markdown shortcut and lead text, or a stored mark in an empty paragraph. */
async function focusForSurface(page: Page, surface: Locator, markdownPrefix: string, lead: string, storedMark: 'b' | 'i' | null): Promise<void> {
  await surface.click();
  if (storedMark !== null) {
    await page.keyboard.press(storedMark === 'b' ? 'Control+b' : 'Control+i');
    return;
  }
  if (markdownPrefix !== '') {
    await page.keyboard.type(markdownPrefix);
    await page.keyboard.type(' ');
  }
  if (lead !== '') await page.keyboard.type(lead);
}

interface SurfacePlan {
  readonly title: string;
  readonly selector: string;
  readonly markdownPrefix: string;
  readonly lead: string;
  readonly storedMark: 'b' | 'i' | null;
  readonly expectBold: boolean;
  readonly expectItalic: boolean;
  /** The saved Markdown the whole scene must hold, given its block's text. */
  readonly body: (blockText: string) => string;
}

const PLANS: Record<Exclude<ImeSurface, 'table-row'>, SurfacePlan> = {
  paragraph: {
    title: 'a paragraph',
    selector: 'p',
    markdownPrefix: '',
    lead: 'Before.',
    storedMark: null,
    expectBold: false,
    expectItalic: false,
    body: (text) => text + '\n',
  },
  'heading-1': {
    title: 'a level-1 heading',
    selector: 'h1',
    markdownPrefix: '#',
    lead: 'Chapter',
    storedMark: null,
    expectBold: false,
    expectItalic: false,
    body: (text) => '# ' + text + '\n',
  },
  'heading-2': {
    title: 'a level-2 heading',
    selector: 'h2',
    markdownPrefix: '##',
    lead: 'Section',
    storedMark: null,
    expectBold: false,
    expectItalic: false,
    body: (text) => '## ' + text + '\n',
  },
  'bullet-list': {
    title: 'a bullet list item',
    selector: 'ul > li',
    markdownPrefix: '-',
    lead: 'Note',
    storedMark: null,
    expectBold: false,
    expectItalic: false,
    body: (text) => '- ' + text + '\n',
  },
  'ordered-list': {
    title: 'a numbered list item',
    selector: 'ol > li',
    markdownPrefix: '1.',
    lead: 'Step',
    storedMark: null,
    expectBold: false,
    expectItalic: false,
    body: (text) => '1. ' + text + '\n',
  },
  blockquote: {
    title: 'a blockquote paragraph',
    selector: 'blockquote',
    markdownPrefix: '>',
    lead: 'Quote',
    storedMark: null,
    expectBold: false,
    expectItalic: false,
    body: (text) => '> ' + text + '\n',
  },
  'stored-bold': {
    title: 'a stored bold mark',
    selector: 'p',
    markdownPrefix: '',
    lead: '',
    storedMark: 'b',
    expectBold: true,
    expectItalic: false,
    body: (text) => '**' + text + '**\n',
  },
  'stored-italic': {
    title: 'a stored italic mark',
    selector: 'p',
    markdownPrefix: '',
    lead: '',
    storedMark: 'i',
    expectBold: false,
    expectItalic: true,
    body: (text) => '_' + text + '_\n',
  },
};

test('the scripted corpus is 500 pinyin, kana and Hangul compositions across the nine editor surfaces', () => {
  expect(COMPOSITION_SCRIPTS).toHaveLength(TOTAL_COMPOSITIONS);
  expect(new Set(COMPOSITION_SCRIPTS.map((script) => script.id)).size).toBe(TOTAL_COMPOSITIONS);
  const counts: Record<ImeLanguage, number> = { pinyin: 0, kana: 0, hangul: 0 };
  for (const script of COMPOSITION_SCRIPTS) counts[script.language] += 1;
  expect(counts).toEqual({ pinyin: 167, kana: 167, hangul: 166 });
  for (const surface of IME_SURFACES) expect(scriptsFor(surface).length, surface).toBeGreaterThanOrEqual(54);
  for (const language of ['pinyin', 'kana', 'hangul'] as const) {
    const words = new Set(COMPOSITION_SCRIPTS.filter((script) => script.language === language).map((script) => script.commit));
    expect(words.size, language + ' commits every word in its table').toBe(WORD_TABLE_SIZES[language]);
  }
  for (const script of COMPOSITION_SCRIPTS) {
    expect(script.commit, 'script ' + script.id).not.toBe('');
    expect(script.preedit.length, 'script ' + script.id).toBeGreaterThanOrEqual(1);
    expect(script.preedit[script.preedit.length - 1], 'script ' + script.id).not.toBe(script.commit);
    if (script.language === 'hangul') {
      expect(/^[\uAC00-\uD7A3]+$/.test(script.commit), 'script ' + script.id + ': Hangul syllables').toBe(true);
      expect(script.preedit.every((step) => /^[\u3130-\u318F\uAC00-\uD7A3]+$/.test(step)), 'script ' + script.id + ': jamo and syllables').toBe(true);
    } else {
      expect(/^[a-z]+$/.test(script.preedit.join('')), 'script ' + script.id + ': ASCII preedit').toBe(true);
      expect(/[A-Za-z]/.test(script.commit), 'script ' + script.id + ': no Latin in the commit').toBe(false);
    }
  }
});

for (const surface of IME_SURFACES) {
  if (surface === 'table-row') continue;
  const plan = PLANS[surface];
  const scripts = scriptsFor(surface);
  test(plan.title + ': ' + scripts.length + ' scripted compositions keep every character and paint within ' + MAX_P95_MS + ' ms', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'Composition is driven through CDP, which Chromium alone offers.');
    test.setTimeout(180_000);
    expect(scripts.length).toBeGreaterThan(0);
    const opened = await openBlankScene(page, 'IME ' + surface);
    await focusForSurface(page, opened.surface, plan.markdownPrefix, plan.lead, plan.storedMark);
    await expect(opened.surface.locator(plan.selector).first()).toHaveText(plan.lead);
    const target: Target = { selector: plan.selector, prefix: null };
    const cdp = await page.context().newCDPSession(page);
    const driven = await drive(page, cdp, scripts, { target, lead: plan.lead, expectBold: plan.expectBold, expectItalic: plan.expectItalic });
    reportPerformance(surface, scripts.length, driven.deltas);
    await waitForSaved(page);
    expect(await bodyOf(page, opened.docId), 'the saved Markdown holds every committed character').toBe(plan.body(driven.blockText));
  });
}

const TABLE_LEAD = 'north — tide';
const TABLE_FILE = [
  '# Table Chapter',
  '',
  '## Table Row Scene',
  '',
  'Intro.',
  '',
  '| Name | Note |',
  '| --- | --- |',
  '| north | tide |',
  '| south | wind |',
  '',
].join('\n');

test('a degraded table row: ' + scriptsFor('table-row').length + ' scripted compositions keep every character and paint within ' + MAX_P95_MS + ' ms', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Composition is driven through CDP, which Chromium alone offers.');
  test.setTimeout(180_000);
  const scripts = scriptsFor('table-row');
  expect(scripts.length).toBeGreaterThan(0);
  await createProject(page, 'IME Table Row');
  await chooseFile(page, 'Markdown file or zip', { name: 'table.md', mimeType: 'text/markdown', buffer: Buffer.from(TABLE_FILE) });
  const dialog = await previewOf(page, 'table.md');
  const tree = await importAndSave(page, dialog);
  const scene = tree.find((node) => node.type === 'document' && node.title === 'Table Row Scene') ?? tree.find((node) => node.type === 'document');
  if (scene === undefined) throw new Error('the table Markdown import made no document');
  await binderTitle(page, scene.title).first().click();
  await expect(page.locator('.caotang-editor')).toHaveAttribute('data-state', 'ready');
  const surface = page.getByRole('textbox', { name: 'Document text' });
  const row = surface.locator('p', { hasText: TABLE_LEAD });
  await expect(row).toBeVisible();
  await row.click();
  await page.keyboard.press('End');
  const target: Target = { selector: 'p', prefix: TABLE_LEAD };
  const cdp = await page.context().newCDPSession(page);
  const driven = await drive(page, cdp, scripts, { target, lead: TABLE_LEAD, expectBold: false, expectItalic: false });
  reportPerformance('table-row', scripts.length, driven.deltas);
  await waitForSaved(page);
  const body = (await bodyOf(page, scene.id)) ?? '';
  const rowLine = body.split('\n').find((line) => line.startsWith(TABLE_LEAD));
  expect(rowLine, 'the degraded table row in the saved Markdown holds every committed character').toBe(TABLE_LEAD + driven.commits);
  expect(body, 'the rest of the degraded table is untouched').toContain('south — wind');
  expect(body, 'the imported scene is the one composed in').toContain('Intro.');
  // The whole scene: a commit that also landed beside the row, a lost header or an added row shows here.
  expect(body, 'only the degraded row changed').toBe(['## Table Row Scene', '', 'Intro.', '', 'Name — Note', '', TABLE_LEAD + driven.commits, '', 'south — wind', ''].join('\n'));
});
