/**
 * The default placeholder sweep the Professional hall ships (hooks.md §2, coherence.md §5.1): every Professional starter
 * carries the same `export.before` hook the coherence package declares, it passes the bus's own hook reader, and it
 * blocks an export whose selected documents still hold a placeholder — the refusal the compile dialog offers Compile
 * anyway beside.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import { readHook, type ProjectHook } from '@caotang/bus';
import { PLACEHOLDER_SWEEP_HOOK } from '@caotang/coherence';
import { blockOf, createHookRunner, exportHookNodes } from '@caotang/harness';
import { addDocument, createEmptyManifest, createProjectState } from '@caotang/store';

const HOOK_ID = 'h_0123456789';
const NOW = new Date('2026-12-25T09:00:00.000Z');

interface HallStarter {
  readonly id: string;
  readonly hooks?: readonly unknown[];
}
interface Hall {
  readonly starters: readonly HallStarter[];
}

const hall = JSON.parse(readFileSync(fileURLToPath(new URL('../public/halls/professional.json', import.meta.url)), 'utf8')) as Hall;

function stateWith(body: string) {
  const state = createProjectState(createEmptyManifest('The filing', NOW));
  addDocument(state, { id: 'n_FILING0001', parentId: 'manuscript', title: 'Summary', body, now: NOW });
  return state;
}

describe('the Professional hall placeholder sweep', () => {
  it('gives every Professional starter the same default export hook, which the bus’s hook reader accepts', () => {
    expect(hall.starters.length).toBeGreaterThan(0);
    for (const starter of hall.starters) {
      expect(starter.hooks, starter.id).toContainEqual(PLACEHOLDER_SWEEP_HOOK);
      const stored = (starter.hooks ?? []).find((hook) => (hook as { name?: string }).name === PLACEHOLDER_SWEEP_HOOK.name);
      expect(readHook(stored, false).ok, starter.id).toBe(true);
    }
    expect(PLACEHOLDER_SWEEP_HOOK.event).toBe('export.before');
    expect(PLACEHOLDER_SWEEP_HOOK.onBlock).toBe('block');
  });

  it('blocks an export of a document that still holds a placeholder, and passes one that does not', () => {
    const hook = { ...PLACEHOLDER_SWEEP_HOOK, id: HOOK_ID } as ProjectHook;
    const unfinished = stateWith('Signed by [Party to confirm] on this day.');
    const runs = createHookRunner([hook], { state: unfinished }).run({
      event: 'export.before',
      issuedBy: 'user',
      tool: 'export.compile',
      params: {},
      affected: exportHookNodes(unfinished, {}),
    });
    const blocked = blockOf(runs);
    expect(blocked?.decision.action).toBe('block');
    expect(blocked?.decision.action === 'block' ? blocked.decision.reason : '').toContain('draft.placeholders');

    const finished = stateWith('Signed by the claimant on this day.');
    const passed = createHookRunner([hook], { state: finished }).run({
      event: 'export.before',
      issuedBy: 'user',
      tool: 'export.compile',
      params: {},
      affected: exportHookNodes(finished, {}),
    });
    expect(blockOf(passed)).toBeUndefined();
  });
});
