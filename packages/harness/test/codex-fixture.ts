/**
 * The codex fixtures the codex.write tests share: one entry looked up by id with its absence named, and the plan-card
 * diffs of a batch as a preflight shows them (the card the writer approves, before anything runs).
 */

import { makeHarness, type makeState } from './fixtures.js';

export function entryOf(state: ReturnType<typeof makeState>, id: string) {
  const entry = (state.manifest.codex ?? []).find((candidate) => candidate.id === id);
  if (entry === undefined) throw new Error(`no codex entry ${id}`);
  return entry;
}

export function cardOf(entries: unknown[]): { entries: Record<string, unknown>[] } {
  const preview = makeHarness().previewPlan({ steps: [{ tool: 'codex.write', params: { entries }, expect: 'write the entries' }] });
  if (!preview.ok) throw new Error('expected a preflight');
  return preview.value.steps[0]?.preview as { entries: Record<string, unknown>[] };
}
