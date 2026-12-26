/**
 * `hall.apply` through the shipped bus (halls.md §5.1): Study › Thesis onto an empty project, planned by `planHallApply` from the shipped
 * definition and applied as one command; one undo restores the project to its bytes; applying twice changes nothing.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { expectOk, refusalOf, type TestBus } from '@caotang/bus/testing';
import { serializeManifest, type ProjectState } from '@caotang/store';
import { projectWith, storeHarness } from '@caotang/store/testing';

import { parseHallDefinition, planHallApply, type HallDefinition } from '../src/index.js';

const NOW = new Date('2026-12-04T09:00:00.000Z');
const clock = { now: () => NOW.getTime() };
const PUBLIC = fileURLToPath(new URL('../../../apps/desktop/public/halls/', import.meta.url));

function hall(id: string): HallDefinition {
  const r = parseHallDefinition(JSON.parse(readFileSync(`${PUBLIC}${id}.json`, 'utf8')));
  if (!r.ok) throw new Error(r.refusal.message);
  return r.value;
}

function bus(language: string): TestBus<ProjectState> {
  const state = projectWith({ title: 'Field Notes', now: NOW, identity: { uuid: () => '3f2a9c1e-8b4d-4a5e-9c7f-2d1e0a9b8c7d', locale: language } });
  return storeHarness({ clock, state, createdAt: NOW.getTime() });
}

function apply(b: TestBus<ProjectState>, params: object, issuedBy: 'user' | 'agent' = 'user') {
  return b.send('hall.apply', params as Record<string, unknown>, { issuedBy });
}

function thesisPlan(language: string, hasInstructions = false, replaceInstructions = false) {
  const r = planHallApply(hall('study'), 'thesis', { language, hasInstructions }, { replaceInstructions });
  if (!r.ok) throw new Error(r.message);
  return r.plan;
}

const bytes = (state: ProjectState) => ({ manifest: serializeManifest(state.manifest), instructions: state.agentFiles.instructions?.text, docs: state.documents.size });

describe('hall.apply', () => {
  it('writes Study › Thesis onto an empty German project as one command', () => {
    const b = bus('de-DE');
    const plan = thesisPlan('de');
    expect(plan.fellBack).toBe(false);
    expect(plan.offeredRules).toEqual([{ effect: 'ask', tool: 'doc.write', note: "Ask before the agent changes the manuscript's text." }]);
    expectOk(apply(b, plan.params));
    const m = b.state.manifest;
    expect(m.hall).toEqual({ id: 'study', version: 1, starter: 'thesis' });
    expect(m.codexTypeLabels).toEqual({ subplot: 'Argument', character: 'Person' });
    const titles = (parentId: string) => m.tree.filter((n) => n.parentId === parentId).map((n) => n.title);
    expect(titles('manuscript')).toEqual(['Einleitung', 'Hauptteil', 'Fazit']);
    expect(titles('research')).toEqual(['Quellen und Bibliografie', 'Hier anfangen']);
    // The project's own draft and revised terms keep their names and colours; only the new id is added (halls.md §4.4).
    expect(m.vocabulary.statuses.map((t) => [t.id, t.name])).toEqual([['draft', 'Draft'], ['revised', 'Revised'], ['final', 'Final'], ['submitted', 'Abgegeben']]);
    expect(m.recipes?.map((x) => x.name)).toContain('Abgabe Universität');
    expect(m.filters?.map((x) => x.name)).toEqual(['Unfertige Kapitel']);
    expect(m.goals?.map((g) => [g.nodeId, g.target])).toEqual([['manuscript', 8000]]);
    expect(m.codex?.map((c) => c.type)).toEqual(['source', 'term']);
    expect(b.state.agentFiles.instructions?.text).toContain('wissenschaftliche Abschlussarbeit');
    expect(m.agent?.rules).toBeUndefined();
    expect(b.undo.groups()).toHaveLength(1);
  });

  it('is undone by one restore, back to the bytes it started from', () => {
    const b = bus('en-US');
    const before = bytes(b.state);
    expectOk(apply(b, thesisPlan('en').params));
    expect(bytes(b.state)).not.toEqual(before);
    b.undoLast();
    expect(bytes(b.state)).toEqual(before);
  });

  it('removes the hall with hall.clear, and one undo puts it back', () => {
    const b = bus('en-US');
    expectOk(apply(b, thesisPlan('en').params));
    const withHall = bytes(b.state);
    const tree = structuredClone(b.state.manifest.tree);
    expectOk(b.send('hall.clear', {}, { issuedBy: 'user' }));
    // The two keys go, and nothing else does: the skeleton the hall made is the writer's now.
    expect(b.state.manifest.hall).toBeUndefined();
    expect(b.state.manifest.codexTypeLabels).toBeUndefined();
    expect(b.state.manifest.tree).toEqual(tree);
    expect(b.state.manifest.codex?.map((entry) => entry.name)).toHaveLength(2);
    b.undoLast();
    expect(bytes(b.state)).toEqual(withHall);
  });

  it('refuses hall.clear to the agent, and does nothing for a project with no hall', () => {
    const b = bus('en-US');
    const before = bytes(b.state);
    const refused = b.send('hall.clear', {}, { issuedBy: 'agent' });
    expect(refused.ok).toBe(false);
    expect(bytes(b.state)).toEqual(before);
    // A project with no hall has nothing to forget, and the refusal says so as a change that changes nothing rather than as a removal: no
    // activity row about a hall that was never there, and no undo entry behind it (command-bus §8).
    expect(refusalOf(b.send('hall.clear', {}, { issuedBy: 'user' })).details?.changesNothing).toBe(true);
    expect(bytes(b.state)).toEqual(before);
    expect(b.undo.groups()).toHaveLength(0);
  });

  it('changes nothing the second time', () => {
    const b = bus('en-US');
    const params = thesisPlan('en').params;
    expectOk(apply(b, params));
    const after = bytes(b.state);
    expectOk(apply(b, params));
    expect(bytes(b.state)).toEqual(after);
  });

  it('never replaces instructions the writer has without consent', () => {
    expect(thesisPlan('en', true).instructionsSkipped).toBe(true);
    expect(thesisPlan('en', true).params.instructions).toBeUndefined();
    expect(thesisPlan('en', true, true).params.instructions).toContain('academic thesis');
  });

  it('falls back to English for a language the hall does not carry, and says so', () => {
    const plan = thesisPlan('fr');
    expect(plan.fellBack).toBe(true);
    expect(plan.params.nodes?.[0]?.title).toBe('Introduction');
  });

  it('names the page the writer reads first, and only when the starter has one', () => {
    const thesis = thesisPlan('en');
    expect(thesis.startHereTitle).toBe('Start here');
    // It is the last node of the plan, placed in research, so the caller finds the node the command reported by its index.
    const last = thesis.params.nodes?.at(-1);
    expect([last?.type, last?.title, last?.place]).toEqual(['document', 'Start here', 'research']);
    expect(last?.body).toContain('Write your research question');
    const essay = planHallApply(hall('study'), 'essay', { language: 'en', hasInstructions: false });
    if (!essay.ok) throw new Error(essay.message);
    expect(essay.plan.startHereTitle).toBeUndefined();
  });

  it('writes Study’s tutor as one enabled hook that refuses drafting, and no rule', () => {
    const b = bus('en-US');
    expectOk(apply(b, thesisPlan('en').params));
    const hooks = b.state.manifest.agent?.hooks ?? [];
    expect(hooks).toHaveLength(1);
    expect([hooks[0]?.name, hooks[0]?.event, hooks[0]?.enabled, hooks[0]?.handler.check.kind, hooks[0]?.origin]).toEqual(['Review the prose, never write it', 'tool.before', true, 'deny', 'hall:study@1']);
    // A hook ships enabled and a rule is only ever offered (halls.md §10, H3): the hall writes no rule, so the writer's settings stay theirs.
    expect(b.state.manifest.agent?.rules).toBeUndefined();
  });

  it('stamps the hall and version it applies on each hook it writes, and refuses an origin passed in the plan', () => {
    const b = bus('en-US');
    const plan = thesisPlan('en');
    expectOk(apply(b, { ...plan.params, hall: { ...plan.params.hall, version: 3 } }));
    expect(b.state.manifest.agent?.hooks?.[0]?.origin).toBe('hall:study@3');

    const c = bus('en-US');
    const hook = { name: 'Mine', event: 'tool.before', enabled: true, origin: 'hall:creative@1', handler: { kind: 'check', check: { kind: 'deny', reason: 'No.' } } };
    const refused = apply(c, { hall: { id: 'study', version: 1 }, hooks: [hook] });
    expect(refusalOf(refused).target).toBe('hooks[0].origin');
    expect(c.state.manifest.agent).toBeUndefined();
  });

  it('writes a starter’s skill folders as unreviewed skills, and one undo takes them away again', () => {
    const b = bus('en-US');
    const files = [{ path: 'SKILL.md', text: '---\nname: cite-well\ndescription: How to cite in this project.\n---\n\nCite a source for every claim.\n' }];
    const params = { hall: { id: 'study', version: 1 }, skills: [{ name: 'cite-well', files }] };
    expectOk(apply(b, params));
    // The folder holds the text as bytes, which is what the review card and the pin read.
    const held = b.state.skills.get('cite-well');
    expect(held?.map((file) => file.path)).toEqual(['SKILL.md']);
    expect(new TextDecoder().decode(held?.[0]?.bytes)).toContain('Cite a source for every claim.');
    // Nothing is turned off and nothing is reviewed here: the review is the writer's, in the Skills panel (extensibility.md §10).
    expect(b.state.manifest.disabledSkills).toBeUndefined();

    b.undoLast();
    expect(b.state.skills.has('cite-well')).toBe(false);
    // What the undo took out is on the next save's removal list, so the folder does not outlive the undo.
    expect([...b.state.removedSkillFiles]).toContain('.agents/skills/cite-well/SKILL.md');
  });

  it('leaves a skill the project already has, and refuses a folder the project would refuse', () => {
    const b = bus('en-US');
    const held = [{ path: 'SKILL.md', text: 'the writer\u2019s own\n' }];
    b.state.skills.set('cite-well', [{ path: 'SKILL.md', bytes: new TextEncoder().encode(held[0]?.text ?? '') }]);
    expectOk(apply(b, { hall: { id: 'study', version: 1 }, skills: [{ name: 'cite-well', files: held }] }));
    expect(new TextDecoder().decode(b.state.skills.get('cite-well')?.[0]?.bytes)).toContain('the writer’s own');

    const refused = apply(b, { hall: { id: 'study', version: 1 }, skills: [{ name: 'no-skill-md', files: [{ path: 'references/x.md', text: 'x' }] }] });
    expect(refusalOf(refused).target).toBe('skills[0]');
  });

  it('is refused to the agent', () => {
    const b = bus('en-US');
    const before = bytes(b.state);
    const r = apply(b, thesisPlan('en').params, 'agent');
    expect(r.ok).toBe(false);
    expect(bytes(b.state)).toEqual(before);
  });

  it('refuses a part the command it stands for would refuse, writing nothing', () => {
    const b = bus('en-US');
    const before = bytes(b.state);
    const r = apply(b, { hall: { id: 'study', version: 1 }, recipes: [{ name: 'x', format: 'pages', includeRootIds: ['manuscript'] }] });
    expect(refusalOf(r).target).toBe('recipes[0]');
    expect(bytes(b.state)).toEqual(before);
  });

  for (const id of ['creative', 'study', 'professional']) {
    it(`applies every ${id} starter in English and German`, () => {
      for (const starter of hall(id).starters) {
        for (const language of ['en', 'de']) {
          const b = bus(language);
          const r = planHallApply(hall(id), starter.id, { language, hasInstructions: false });
          if (!r.ok) throw new Error(r.message);
          const done = apply(b, r.plan.params);
          if (!done.ok) throw new Error(`${id} › ${starter.id} (${language}): ${done.error.message}`);
        }
      }
    });
  }
});
