/**
 * The hall definition reader — halls.md §4.2. One case per refusal, and the three shipped definitions read cleanly.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { HALL_CAPS, localize, parseHallDefinition, parseHallIndex, starterOf, type HallDefinition } from '../src/index.js';

const PUBLIC = fileURLToPath(new URL('../../../apps/desktop/public/halls/', import.meta.url));
const read = (file: string): unknown => JSON.parse(readFileSync(PUBLIC + file, 'utf8'));

const title = { en: { name: 'Test Hall', blurb: 'For tests.' } };

function minimal(): Record<string, unknown> {
  return {
    hallVersion: 1,
    id: 'test',
    version: 1,
    titles: title,
    starters: [{ id: 'one', titles: title, skeleton: [{ type: 'folder', title: { en: 'Part' }, children: [{ type: 'document', title: { en: 'Scene' } }] }] }],
  };
}

function refusal(raw: unknown): { path: string; message: string } {
  const r = parseHallDefinition(raw);
  if (r.ok) throw new Error('expected a refusal');
  return r.refusal;
}

function starterWith(extra: Record<string, unknown>): Record<string, unknown> {
  const hall = minimal();
  hall['starters'] = [{ id: 'one', titles: title, ...extra }];
  return hall;
}

describe('the shipped halls', () => {
  const index = parseHallIndex(read('index.json'));

  it('index.json reads and lists creative, study and professional', () => {
    expect(index.ok).toBe(true);
    if (!index.ok) return;
    expect(index.value.map((h) => h.id)).toEqual(['creative', 'study', 'professional']);
  });

  for (const id of ['creative', 'study', 'professional']) {
    it(`${id}.json reads, and matches its index row`, () => {
      const r = parseHallDefinition(read(`${id}.json`));
      if (!r.ok) throw new Error(`${r.refusal.path}: ${r.refusal.message}`);
      expect(r.value.id).toBe(id);
      if (!index.ok) throw new Error('index refused');
      const row = index.value.find((h) => h.id === id);
      expect(row?.version).toBe(r.value.version);
      expect(row?.assetUrl).toBe(`${id}.json`);
      expect(row?.titles).toEqual(r.value.titles);
      expect(row?.starters).toEqual(r.value.starters.map((s) => ({ id: s.id, titles: s.titles })));
    });
  }

  it('every shipped string has English and German', () => {
    const walk = (v: unknown, path: string): void => {
      if (typeof v !== 'object' || v === null) return;
      const o = v as Record<string, unknown>;
      if (typeof o['en'] === 'string' || (typeof o['en'] === 'object' && o['en'] !== null && 'name' in (o['en'] as object))) {
        expect(o['de'], path).toBeDefined();
      }
      for (const [k, child] of Object.entries(o)) walk(child, `${path}.${k}`);
    };
    for (const id of ['creative', 'study', 'professional']) walk(read(`${id}.json`), id);
  });
});

describe('parseHallDefinition', () => {
  it('reads a minimal hall', () => {
    expect(parseHallDefinition(minimal()).ok).toBe(true);
  });

  it('refuses a newer hallVersion by name, never reading it as 1', () => {
    const hall = { ...minimal(), hallVersion: 2, somethingNew: true };
    expect(refusal(hall)).toEqual({ path: 'hallVersion', message: 'this hall needs a newer Caotang: it is hall format 2, and this build reads 1' });
  });

  it('refuses an unknown field anywhere, naming it', () => {
    expect(refusal({ ...minimal(), theme: 'dark' }).path).toBe('hall.theme');
    expect(refusal(starterWith({ provider: 'x' })).path).toBe('starters[0].provider');
    const hall = starterWith({ skeleton: [{ type: 'folder', title: { en: 'A' }, colour: 'red' }] });
    expect(refusal(hall).path).toBe('starters[0].skeleton[0].colour');
  });

  it('refuses a bad id', () => {
    expect(refusal({ ...minimal(), id: 'Study Hall' }).path).toBe('id');
  });

  it('refuses a string with no English', () => {
    expect(refusal({ ...minimal(), titles: { de: { name: 'x', blurb: 'y' } } }).path).toBe('titles.en');
  });

  it('refuses a document directly under the manuscript', () => {
    const r = refusal(starterWith({ skeleton: [{ type: 'document', title: { en: 'Loose' } }] }));
    expect(r.path).toBe('starters[0].skeleton[0]');
    expect(r.message).toContain('cannot sit directly under the manuscript');
  });

  it('accepts a top-level document placed in research, and refuses place below the top', () => {
    expect(parseHallDefinition(starterWith({ skeleton: [{ type: 'document', place: 'research', title: { en: 'Notes' } }] })).ok).toBe(true);
    const nested = starterWith({ skeleton: [{ type: 'folder', title: { en: 'A' }, children: [{ type: 'document', place: 'research', title: { en: 'B' } }] }] });
    expect(refusal(nested).path).toBe('starters[0].skeleton[0].children[0].place');
  });

  it('refuses a skeleton nested past the depth cap', () => {
    let node: Record<string, unknown> = { type: 'document', title: { en: 'Leaf' } };
    for (let i = 0; i < HALL_CAPS.skeletonDepth; i += 1) node = { type: 'folder', title: { en: `Level ${i}` }, children: [node] };
    expect(refusal(starterWith({ skeleton: [node] })).message).toContain('nests deeper');
  });

  it('refuses a codex type the store does not have, and a label for one', () => {
    expect(refusal(starterWith({ codex: [{ type: 'spaceship', title: { en: 'x' } }] })).path).toBe('starters[0].codex[0].type');
    expect(refusal(starterWith({ codexTypeLabels: { spaceship: 'Vessel' } })).path).toBe('starters[0].codexTypeLabels.spaceship');
  });

  it('refuses a label longer than the vocabulary cap', () => {
    expect(refusal(starterWith({ codexTypeLabels: { subplot: 'x'.repeat(41) } })).path).toBe('starters[0].codexTypeLabels.subplot');
  });

  it('refuses an allow rule: a hall can only tighten', () => {
    expect(refusal(starterWith({ rules: [{ effect: 'allow', tool: '*' }] })).path).toBe('starters[0].rules[0].effect');
  });

  it('reads hooks with the bus reader, refusing what hook.save would refuse', () => {
    const hook = { name: 'No suddenly', event: 'tool.before', handler: { kind: 'check', check: { kind: 'pattern', patterns: [{ match: 'suddenly', message: 'Cut it.' }] } }, enabled: true };
    expect(parseHallDefinition(starterWith({ hooks: [hook] })).ok).toBe(true);
    expect(refusal(starterWith({ hooks: [{ ...hook, handler: { kind: 'shell', command: 'rm' } }] })).path).toBe('starters[0].hooks[0]');
    expect(refusal(starterWith({ hooks: [{ ...hook, id: 'h_0123456789' }] })).path).toBe('starters[0].hooks[0].id');
    // Provenance is the apply's to stamp: a definition cannot claim to be another hall or version.
    expect(refusal(starterWith({ hooks: [{ ...hook, origin: 'hall:study@1' }] })).path).toBe('starters[0].hooks[0].origin');
  });

  it('refuses more hooks than a project may hold', () => {
    const hook = { name: 'x', event: 'tool.before', handler: { kind: 'check', check: { kind: 'words', max: 10 } }, enabled: true };
    expect(refusal(starterWith({ hooks: Array.from({ length: HALL_CAPS.hooks + 1 }, () => hook) })).path).toBe('starters[0].hooks');
  });

  it('refuses instructions over the CAOTANG.md cap', () => {
    expect(refusal(starterWith({ instructions: { en: 'x'.repeat(HALL_CAPS.instructions + 1) } })).path).toBe('starters[0].instructions.en');
  });

  it('refuses an unknown filter criterion, compile format, view or new kind', () => {
    expect(refusal(starterWith({ filters: [{ name: { en: 'x' }, criteria: { mood: 'sad' } }] })).path).toBe('starters[0].filters[0].criteria.mood');
    expect(refusal(starterWith({ recipes: [{ name: { en: 'x' }, format: 'pages', includeRootIds: ['manuscript'] }] })).path).toBe('starters[0].recipes[0].format');
    expect(refusal({ ...minimal(), prominence: { views: ['write', 'mail'] } }).path).toBe('prominence.views[1]');
    expect(refusal({ ...minimal(), prominence: { newKinds: ['scene', 'scene'] } }).path).toBe('prominence.newKinds');
  });

  it('refuses a bad colour, a duplicate status id and a goal of zero', () => {
    expect(refusal(starterWith({ statuses: [{ id: 'draft', name: { en: 'Draft' }, color: 'grey' }] })).path).toBe('starters[0].statuses[0].color');
    const twice = [{ id: 'draft', name: { en: 'A' }, color: '#000000' }, { id: 'draft', name: { en: 'B' }, color: '#000000' }];
    expect(refusal(starterWith({ statuses: twice })).path).toBe('starters[0].statuses');
    expect(refusal(starterWith({ goal: { metric: 'words', comparator: 'at-least', target: 0 } })).path).toBe('starters[0].goal.target');
  });

  it('refuses a hall with no starter, or one starter id twice', () => {
    expect(refusal({ ...minimal(), starters: [] }).path).toBe('starters');
    expect(refusal({ ...minimal(), starters: [{ id: 'one', titles: title }, { id: 'one', titles: title }] }).path).toBe('starters');
  });
});

describe('localize and starterOf', () => {
  it('uses the project language by its primary subtag, and falls back to English once, saying so', () => {
    expect(localize({ en: 'Chapter', de: 'Kapitel' }, 'de-AT')).toEqual({ text: 'Kapitel', language: 'de', fellBack: false });
    expect(localize({ en: 'Chapter', de: 'Kapitel' }, 'fr')).toEqual({ text: 'Chapter', language: 'en', fellBack: true });
    expect(localize({ en: 'Chapter' }, 'en-GB')).toEqual({ text: 'Chapter', language: 'en', fellBack: false });
  });

  it('picks the first starter when none is named', () => {
    const r = parseHallDefinition(read('study.json'));
    if (!r.ok) throw new Error('study refused');
    const hall: HallDefinition = r.value;
    expect(starterOf(hall)?.id).toBe('thesis');
    expect(starterOf(hall, 'essay')?.id).toBe('essay');
    expect(starterOf(hall, 'missing')).toBeUndefined();
  });
});

describe('parseHallIndex', () => {
  it('refuses a newer index by name and an asset that is not a sibling file', () => {
    const r = parseHallIndex({ hallVersion: 2, halls: [] });
    expect(r.ok ? null : r.refusal.path).toBe('hallVersion');
    const bad = parseHallIndex({ hallVersion: 1, halls: [{ id: 'x1', version: 1, titles: title, starters: [], assetUrl: 'https://example.com/x.json' }] });
    expect(bad.ok ? null : bad.refusal.path).toBe('halls[0].assetUrl');
  });
});
