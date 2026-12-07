/**
 * The review view's model (issue #75, agent-harness §8): every document or record a plan card
 * would change, as one flat list of `(before, after)` pairs the word-level diff renders. Pure —
 * nothing here touches the DOM — so the dialog, the keyboard navigation and the leave-out edits
 * are all tested against this module.
 *
 * An item's key is `${origin}` for a one-target step and `${origin}:${row}` for one target of a
 * multi-target step (a synopsis batch's documents), because **Leave out** maps onto the plan-edit
 * protocol: a whole step becomes `{ op: 'drop' }`, one row of a multi-target step becomes a `set`
 * on the step's target array with that target removed.
 */

import type { PlanCardView, PlanEdit, PlanStepView } from '@caotang/harness';

export type ReviewKind = 'scene' | 'synopsis' | 'codex' | 'dialogue' | 'binder';

export interface ReviewItem {
  /** `${stepOrigin}` for a one-target step, `${stepOrigin}:${rowIndex}` for one target of a multi-target step. */
  readonly key: string;
  readonly stepIndex: number;
  readonly kind: ReviewKind;
  readonly title: string;
  readonly badge: 'new' | 'continues' | 'rewrites' | 'replaces' | 'moves';
  readonly before: string;
  readonly after: string;
  readonly stale: boolean;
}

export interface ReviewState {
  /** Reviewing is per card revision; an edit resets it. */
  readonly cardRevision: number;
  readonly reviewed: ReadonlySet<string>;
  readonly leftOut: ReadonlySet<string>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const CONTINUE_SEPARATOR = '\n\n';

/** The after-text a scene draft preview implies: the draft, the join, or the replaced range. */
const sceneAfter = (preview: Record<string, unknown>): string => {
  const mode = typeof preview['mode'] === 'string' ? preview['mode'] : 'draft';
  const text = typeof preview['text'] === 'string' ? preview['text'] : '';
  const before = typeof preview['before'] === 'string' ? preview['before'] : '';
  if (mode === 'continue') {
    const separator = before === '' || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : CONTINUE_SEPARATOR;
    return `${before}${separator}${text}`;
  }
  if (mode === 'rewrite_selection' && isRecord(preview['range'])) {
    const range = preview['range'] as { from?: unknown; to?: unknown };
    if (typeof range.from === 'number' && typeof range.to === 'number') {
      return `${before.slice(0, range.from)}${text}${before.slice(range.to)}`;
    }
  }
  return text;
};

const sceneItem = (step: PlanStepView): ReviewItem | undefined => {
  if (!isRecord(step.preview)) return undefined;
  const preview = step.preview;
  const mode = typeof preview['mode'] === 'string' ? preview['mode'] : 'draft';
  return {
    key: `${step.origin}`,
    stepIndex: step.index,
    kind: 'scene',
    title: typeof preview['doc'] === 'string' ? preview['doc'] : '',
    badge: mode === 'continue' ? 'continues' : mode === 'rewrite_selection' ? 'rewrites' : 'new',
    before: typeof preview['before'] === 'string' ? preview['before'] : '',
    after: sceneAfter(preview),
    stale: step.stale,
  };
};

const synopsisItems = (step: PlanStepView): ReviewItem[] => {
  if (!isRecord(step.preview) || !Array.isArray(step.preview['rows'])) return [];
  const rows: ReviewItem[] = [];
  let rowIndex = 0;
  for (const row of step.preview['rows'] as readonly unknown[]) {
    if (!isRecord(row)) continue;
    rows.push({
      key: `${step.origin}:${rowIndex}`,
      stepIndex: step.index,
      kind: 'synopsis',
      title: typeof row['doc'] === 'string' ? row['doc'] : '',
      badge: row['action'] === 'create' ? 'new' : 'replaces',
      before: typeof row['previous'] === 'string' ? row['previous'] : '',
      after: typeof row['synopsis'] === 'string' ? row['synopsis'] : '',
      stale: step.stale,
    });
    rowIndex += 1;
  }
  return rows;
};

const dialogueItem = (step: PlanStepView): ReviewItem | undefined => {
  if (!isRecord(step.preview) || typeof step.preview['ink'] !== 'string') return undefined;
  const before = typeof step.preview['before'] === 'string' ? step.preview['before'] : '';
  const ink = step.preview['ink'];
  return {
    key: `${step.origin}`,
    stepIndex: step.index,
    kind: 'dialogue',
    title: typeof step.preview['container'] === 'string' ? step.preview['container'] : '',
    badge: before.trim() === '' ? 'new' : 'continues',
    before,
    after: before.trim() === '' ? ink : `${before.replace(/\n*$/, '\n\n')}${ink}`,
    stale: step.stale,
  };
};

/** Every document or record the card would change, in step order. */
export function reviewItemsOf(card: PlanCardView): ReviewItem[] {
  const items: ReviewItem[] = [];
  for (const step of card.steps) {
    if (step.status === 'done') continue;
    if (step.tool === 'scene.draft') {
      const item = sceneItem(step);
      if (item !== undefined) items.push(item);
    } else if (step.tool === 'synopsis.fill') {
      items.push(...synopsisItems(step));
    } else if (step.tool === 'dialogue.draft') {
      const item = dialogueItem(step);
      if (item !== undefined) items.push(item);
    }
  }
  return items;
}

/** Whether the card shows **Review changes** at all: two or more targets, or any rewrite selection. */
export function reviewOffered(card: PlanCardView): boolean {
  const items = reviewItemsOf(card);
  if (items.length >= 2) return true;
  return card.steps.some(
    (step) => step.tool === 'scene.draft' && step.status !== 'done' && step.params['mode'] === 'rewrite_selection',
  );
}

/**
 * The plan edits that leave out the chosen items, in the existing `PlanEdit` vocabulary. A whole
 * step drops; one row of a multi-target step rewrites its target array without that row. Items of
 * one step collapse into one edit, and a step whose every row is left out drops instead.
 */
export function editsForLeftOut(card: PlanCardView, leftOut: ReadonlySet<string>): PlanEdit[] {
  const edits: PlanEdit[] = [];
  for (const step of card.steps) {
    if (step.status === 'done') continue;
    const wholeKey = `${step.origin}`;
    if (leftOut.has(wholeKey)) {
      edits.push({ op: 'drop', index: step.index });
      continue;
    }
    if (step.tool !== 'synopsis.fill') continue;
    const refs = Array.isArray(step.params['docs']) ? [...(step.params['docs'] as readonly string[])] : [];
    const rows = synopsisItems(step);
    const removedRows = rows.filter((row) => leftOut.has(row.key)).length;
    if (removedRows === 0) continue;
    if (removedRows >= rows.length) {
      edits.push({ op: 'drop', index: step.index });
      continue;
    }
    const kept = refs.filter((_, index) => !leftOut.has(`${step.origin}:${index}`));
    edits.push({ op: 'set', index: step.index, path: ['params', 'docs'], value: kept });
  }
  return edits;
}
