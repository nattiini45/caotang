/**
 * The hall briefing ([halls.md §7.4](../../docs/architecture/halls.md)): what a hall asks of an agent, rendered from the project's live state so
 * the text can never claim a hook that is not there, and absent for a hall-less project so its requests do not change.
 */

import { describe, expect, it } from 'vitest';

import { createEmptyManifest, createProjectState } from '@caotang/store';

import { HALL_BRIEF_MAX, describeHall } from '../src/describe.js';

const NOW = new Date('2026-12-04T09:00:00.000Z');

function project() {
  return createProjectState(createEmptyManifest('A Thesis', NOW, { uuid: () => '3f2a9c1e-8b4d-4a5e-9c7f-2d1e0a9b8c7d', locale: 'en' }));
}

const STUDY_NAME = { id: 'study', name: 'Study Hall', starter: 'thesis' };

describe('the hall briefing', () => {
  it('says nothing at all for a project with no hall', () => {
    expect(describeHall(project(), undefined)).toBeUndefined();
  });

  it('names the hall, says it gates nothing, and says where it is stored', () => {
    const brief = describeHall(project(), STUDY_NAME);
    expect(brief?.text).toContain('Study Hall › thesis');
    expect(brief?.text).toContain('It is not a mode and it gates nothing');
    expect(brief?.text).toContain("`caotang.json` holds the hall's id");
    // Nothing it asks is invented: a fresh project has one saved recipe and no hook, and the briefing says only that.
    expect(brief?.text).toContain('A saved export recipe, “Manuscript” (docx)');
    expect(brief?.text).not.toContain('A hook');
  });

  it('reads the hooks, recipes and labels from the project, not from the definition', () => {
    const state = project();
    state.manifest.agent = {
      hooks: [{
        id: 'h_GATE000001',
        name: 'Review the prose, never write it',
        event: 'tool.before',
        matcher: { tools: ['scene.draft', 'scene.apply'] },
        handler: { kind: 'check', check: { kind: 'deny', reason: 'This project explains; it does not draft.' } },
        onBlock: 'block',
        enabled: true,
      }],
    };
    state.manifest.recipes = [{ id: 'x', name: 'University submission', format: 'docx', includeRootIds: ['manuscript'], createdAt: '', updatedAt: '' } as never];
    state.manifest.codexTypeLabels = { subplot: 'Argument' };
    const text = describeHall(state, STUDY_NAME)?.text ?? '';
    expect(text).toContain('A hook refuses scene.draft, scene.apply: This project explains; it does not draft.');
    expect(text).toContain('A saved export recipe, “University submission” (docx)');
    expect(text).toContain('shown to the writer as “Argument”');
    // The definition's own hook list is never read: what the writer deleted is gone from the briefing, whatever the hall ships.
    state.manifest.agent = { hooks: [] };
    expect(describeHall(state, STUDY_NAME)?.text).not.toContain('A hook');
  });

  it('says a hook the writer switched off is switched off, rather than hiding it', () => {
    const state = project();
    state.manifest.agent = {
      hooks: [{
        id: 'h_GATE000002',
        name: 'Tutor',
        event: 'tool.before',
        handler: { kind: 'check', check: { kind: 'deny', reason: 'No drafting.' } },
        onBlock: 'block',
        enabled: false,
      }],
    };
    expect(describeHall(state, STUDY_NAME)?.text).toContain('A hook that is switched off refuses every tool call: No drafting.');
  });

  it('says a hook that only warns, and a hook on another event, do what they actually do rather than refusing tools', () => {
    // `onBlock` is `warn` unless the writer set `block` (hooks.md §2), and only `tool.before` can refuse: a briefing that told the model
    // either of these refuses a call would be describing a block the harness will never deliver.
    const state = project();
    state.manifest.agent = {
      hooks: [
        {
          id: 'h_GATE000003',
          name: 'Warn about drafting',
          event: 'tool.before',
          matcher: { tools: ['scene.draft'] },
          handler: { kind: 'check', check: { kind: 'deny', reason: 'This project explains.' } },
          enabled: true,
        },
        {
          id: 'h_GATE000004',
          name: 'Check the export',
          event: 'export.before',
          handler: { kind: 'check', check: { kind: 'deny', reason: 'Export only what the writer approved.' } },
          onBlock: 'block',
          enabled: true,
        },
      ],
    };
    const text = describeHall(state, STUDY_NAME)?.text ?? '';
    expect(text).toContain('A hook warns about scene.draft: This project explains.');
    expect(text).toContain('A hook refuses every export: Export only what the writer approved.');
    expect(text).not.toContain('refuses scene.draft');
  });

  it('stays within its cap and lists what it left out', () => {
    const state = project();
    state.manifest.recipes = Array.from({ length: 20 }, (_, at) => ({ id: `r${at}`, name: `${'A very long recipe name '.repeat(6)}${at}`, format: 'docx', includeRootIds: ['manuscript'], createdAt: '', updatedAt: '' }) as never);
    const brief = describeHall(state, STUDY_NAME);
    expect((brief?.text.length ?? 0)).toBeLessThanOrEqual(HALL_BRIEF_MAX);
    expect(brief?.listed.length ?? 0).toBeGreaterThan(0);
    expect(brief?.text).not.toContain(brief?.listed[0] ?? '\u0000');
  });

  it('keeps the storage paragraph and names every line it cut, however many it has to cut', () => {
    // A project that is far over the cap: instructions, hooks, recipes and labels all compete for the 4,000 characters.
    const state = project();
    state.agentFiles = { ...state.agentFiles, instructions: { path: 'CAOTANG.md', text: 'Write plainly.' } } as never;
    state.manifest.agent = {
      hooks: Array.from({ length: 12 }, (_, at) => ({
        id: `h_GATE0000${at}`,
        name: `Hook ${at}`,
        event: 'tool.before' as const,
        handler: { kind: 'check' as const, check: { kind: 'deny' as const, reason: `Reason number ${at}, written out at a real length so the line costs characters.` } },
        onBlock: 'block' as const,
        enabled: true,
      })),
    };
    state.manifest.recipes = Array.from({ length: 12 }, (_, at) => ({ id: `r${at}`, name: `${'A very long recipe name '.repeat(6)}${at}`, format: 'docx', includeRootIds: ['manuscript'], createdAt: '', updatedAt: '' }) as never);
    state.manifest.codexTypeLabels = Object.fromEntries(Array.from({ length: 8 }, (_, at) => [`type${at}`, 'A fairly long writer’s word '.repeat(4)]));
    const brief = describeHall(state, STUDY_NAME);
    const text = brief?.text ?? '';
    expect(text.length).toBeLessThanOrEqual(HALL_BRIEF_MAX);
    // The whole point: the closing paragraph survives every cut, and nothing disappears without being named.
    expect(text).toContain("`caotang.json` holds the hall's id");
    const all = [
      '- The writer wrote standing instructions for you; they arrive with every request.',
      ...(state.manifest.agent?.hooks ?? []).map((hook) => `- A hook refuses every tool call: ${(hook.handler as { check: { reason: string } }).check.reason}`),
      ...(state.manifest.recipes ?? []).map((recipe) => `- A saved export recipe, “${recipe.name}” (${recipe.format}), is the one to compile with unless the writer says otherwise.`),
      ...Object.entries(state.manifest.codexTypeLabels ?? {}).map(([type, label]) => `- A codex entry of type “${type}” is shown to the writer as “${label}”.`),
    ];
    const shown = all.filter((line) => text.includes(line));
    expect(shown.length).toBeGreaterThan(0);
    expect([...shown, ...(brief?.listed ?? [])].sort()).toEqual([...all].sort());
  });
});
