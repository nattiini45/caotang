/**
 * The Project details card's list ([halls.md §5.2](docs/architecture/halls.md)): it reads the plan the apply will commit, so what it promises
 * and what the command does cannot drift. Pure: the plan's names are already the project's language.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { parseHallDefinition, planHallApply, previewOf, type HallDefinition } from '../src/index.js';

const PUBLIC = fileURLToPath(new URL('../../../apps/desktop/public/halls/', import.meta.url));

function hall(id: string): HallDefinition {
  const r = parseHallDefinition(JSON.parse(readFileSync(`${PUBLIC}${id}.json`, 'utf8')));
  if (!r.ok) throw new Error(r.refusal.message);
  return r.value;
}

function planOf(id: string, starter: string, language = 'en', hasInstructions = false) {
  const r = planHallApply(hall(id), starter, { language, hasInstructions });
  if (!r.ok) throw new Error(r.message);
  return r.plan;
}

describe('the card’s preview of a hall', () => {
  it('lists Study › Thesis’s skeleton, its words for two codex types, its recipe and the page it opens, in the plan’s order', () => {
    const preview = previewOf(planOf('study', 'thesis'));
    const names = preview.adds.map((item) => item.name);
    expect(names.slice(0, 3)).toEqual(['Introduction', 'Research question', 'Thesis statement']);
    expect(names).toContain('University submission');
    expect(names).toContain('Start here');
    expect(names).toContain('CAOTANG.md');
    expect(preview.relabels).toEqual([{ type: 'subplot', label: 'Argument' }, { type: 'character', label: 'Person' }]);
    expect(preview.offeredRules).toHaveLength(1);
    expect(preview.nothingToAdd).toBe(false);
  });

  it('does not promise a label the project already sets, since the apply keeps the writer’s word', () => {
    const preview = previewOf(planOf('study', 'thesis'), { character: 'Figure' });
    expect(preview.relabels).toEqual([{ type: 'subplot', label: 'Argument' }]);
  });

  it('gives the binder in the project’s language', () => {
    const preview = previewOf(planOf('study', 'thesis', 'de'));
    expect(preview.adds.slice(0, 3).map((item) => item.name)).toEqual(['Einleitung', 'Forschungsfrage', 'Thesenpapier']);
  });

  it('asks about the instructions when the project has its own, and keeps asking once the consent is given', () => {
    expect(previewOf(planOf('study', 'thesis', 'en', true)).asksAboutInstructions).toBe(true);
    const consented = planHallApply(hall('study'), 'thesis', { language: 'en', hasInstructions: true }, { replaceInstructions: true });
    if (!consented.ok) throw new Error(consented.message);
    // The box is still offered with the consent given: a question that erases itself on its own answer cannot be taken back.
    expect(previewOf(consented.plan).asksAboutInstructions).toBe(true);
    expect(consented.plan.params.instructions).toBeDefined();
    expect(previewOf(planOf('study', 'thesis', 'en', false)).asksAboutInstructions).toBe(false);
  });

  it('asks about the instructions for a starter that carries none', () => {
    expect(previewOf(planOf('study', 'essay', 'en', true)).asksAboutInstructions).toBe(false);
  });

  it('says there is nothing to add for a plan that carries nothing', () => {
    const plan = planOf('study', 'thesis');
    const empty = { ...plan, params: { hall: plan.params.hall }, offeredRules: [] };
    expect(previewOf(empty)).toEqual({ adds: [], relabels: [], offeredRules: [], asksAboutInstructions: false, nothingToAdd: true });
  });
});
