import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import type { Page } from '@playwright/test';

/**
 * Accessibility and layout probes shared by the specs: an axe scan, the touch-target probe, the sideways-scroll probe, and a wait for
 * animations. Not a spec file: it is imported.
 */

const AXE = createRequire(import.meta.url).resolve('axe-core');

/** One axe result, with the parts the specs read. */
export interface AxeResult {
  readonly id: string;
  readonly nodes: readonly { readonly target: readonly string[]; readonly any: readonly { readonly data?: { readonly messageKey?: string } | null }[] }[];
}

export interface AxeScan {
  readonly violations: readonly AxeResult[];
  readonly incomplete: readonly AxeResult[];
}

/**
 * Runs axe over `scope` (a selector, or `'document'` for the whole document) with axe's own `options`. axe-core is injected once per
 * page, as a script tag; `inject: 'source'` evaluates its source instead, for a page whose policy refuses an inline script tag and
 * cannot be bypassed. A scope that matches nothing throws.
 */
export async function axeScan(page: Page, scope: string, options: unknown, opts: { inject?: 'tag' | 'source' } = {}): Promise<AxeScan> {
  if (!(await page.evaluate(() => 'axe' in globalThis))) {
    if (opts.inject === 'source') await page.evaluate(readFileSync(AXE, 'utf8'));
    else await page.addScriptTag({ path: AXE });
  }
  const scan = await page.evaluate(
    async ({ scope, options }) => {
      const axe = (globalThis as unknown as { axe: { run: (context: Document | Element, options: unknown) => Promise<AxeScan> } }).axe;
      const root = scope === 'document' ? document : document.querySelector(scope);
      if (root === null) return null;
      const result = await axe.run(root, options);
      return { violations: result.violations, incomplete: result.incomplete };
    },
    { scope, options },
  );
  if (scan === null) throw new Error(`axe has nothing to scan: no element matches ${scope}`);
  return scan;
}

/** Each node of each result as one line, `rule: target`, the shape a failing assertion reads best in. */
export function axeLines(results: readonly AxeResult[]): string[] {
  return results.flatMap((result) => result.nodes.map((node) => `${result.id}: ${node.target.join(' ')}`));
}

/**
 * The visible controls inside `scope` smaller than 44 by 44 CSS px (WCAG 2.5.8 with the touch margin the shell keeps), each as
 * `tag.class "name" WxH`. A control in a sentence (text beside it) keeps its line and is not counted; a checkbox or radio is measured by
 * its label. This is the narrow shell's probe; the Modern gate (modern-gate.spec.ts) keeps its own, which reads more roles.
 */
export async function smallTargets(page: Page, scope = 'body'): Promise<string[]> {
  return page.evaluate((scope) => {
    const found: string[] = [];
    const selector =
      'button, [role=tab], [role=radio], [role=menuitem], [role=menuitemradio], [role=treeitem], select, summary, textarea, input:not([type=hidden]):not([type=file])';
    const controls = new Set(Array.from(document.querySelectorAll(scope)).flatMap((root) => Array.from(root.querySelectorAll<HTMLElement>(selector))));
    for (const element of controls) {
      if (element.closest('[inert]') !== null || element.classList.contains('visually-hidden')) continue;
      const style = getComputedStyle(element);
      if (style.visibility === 'hidden' || style.display === 'none') continue;
      // A link in a sentence has text beside it in its parent, and keeps its line (WCAG 2.5.8, inline).
      const inSentence = [element.previousSibling, element.nextSibling].some((side) => side?.nodeType === Node.TEXT_NODE && (side.textContent ?? '').trim() !== '');
      if (inSentence) continue;
      const label = element instanceof HTMLInputElement && (element.type === 'checkbox' || element.type === 'radio') ? element.closest('label') : null;
      const box = (label ?? element).getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      if (box.right < 0 || box.left > window.innerWidth || box.bottom < 0 || box.top > window.innerHeight) continue;
      if (box.width < 43.5 || box.height < 43.5) {
        const name = element.getAttribute('aria-label') ?? element.textContent ?? '';
        found.push(`${element.tagName.toLowerCase()}.${element.className} "${name.trim().slice(0, 40)}" ${Math.round(box.width)}x${Math.round(box.height)}`);
      }
    }
    return found;
  }, scope);
}

/** How many pixels the page scrolls sideways, as the narrow-layout specs report it. */
export async function sidewaysOverflow(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
}

/** Whether the page fits its window: nothing scrolls sideways (a pixel of rounding allowed). */
export async function fitsWidth(page: Page): Promise<boolean> {
  return page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
}

/**
 * Waits for the page's animations: `finished` (default) awaits the end of every animation running now, a cancelled one included;
 * `idle` polls until no animation is in the running state.
 */
export async function settle(page: Page, mode: 'finished' | 'idle' = 'finished'): Promise<void> {
  if (mode === 'idle') await page.waitForFunction(() => document.getAnimations().every((animation) => animation.playState !== 'running'));
  else await page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined))));
}
