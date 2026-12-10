/**
 * §9's word/char counts ([editor-engine.md §9](docs/architecture/editor-engine.md)) and project-format §2's "loader
 * recomputes on open if absent": the body (not the file) is counted, the stamp moves, the rebuild runs once and covers
 * orphans, and an undo restores the count with the body.
 */

import { describe, expect, it } from 'vitest';
import { expectOk, fixedClock } from '@caotang/bus/testing';
import {
  MemoryArtifactFs,
  MemoryIndexedDb,
  countBody,
  WORD_RULE_VERSION,
  openRuntimeStore,
  readProject,
  readProjectState,
  rebuildDerived,
  serializeManifest,
  setBody,
  validateManifest,
  writeProject,
  writeProjectState,
  type ProjectState,
} from '../src/index.js';
import { projectWith, storeHarness } from '../src/testing.js';

const OPENED = new Date('2026-10-07T08:00:00.000Z');
const LATER = new Date('2026-10-07T09:00:00.000Z');
const LANDING = 'n_3W8RN2TQ6C';
const STORM = 'n_5H8QK2M9RT';

/** §9's rule, restated here so a change to it has to break this file too. */
const expectedWords = (body: string): number => {
  const trimmed = body.trim();
  return trimmed.length === 0 ? 0 : trimmed.split(/\s+/).length;
};

function project(now = OPENED): ProjectState {
  return projectWith({
    title: 'Keeper',
    now,
    nodes: [
      { title: 'The Landing', body: 'The ferry was late, as always', id: LANDING },
      { title: 'The Storm', id: STORM },
    ],
  });
}

/** The shipped registry over `state`, with every command and the clock at LATER. */
function harness(state: ProjectState) {
  return storeHarness({ state, clock: fixedClock(LATER.getTime()), createdAt: LATER.getTime() });
}

describe('§9 — the counting rule, in one place', () => {
  it('words is block text split on whitespace; chars is the body-projection length', () => {
    const body = 'one two  three\n\nfour\n';
    expect(countBody(body)).toEqual({ words: 4, chars: 21 });
    expect(countBody(body).chars).toBe(body.length);
  });

  it('counts a blockquote marker as a word, because the projection’s block text carries it', () => {
    // Pinned in docs/decisions.md: a count without the marker is a different rule.
    expect(countBody('> quoted\n').words).toBe(2);
  });

  it('an empty or whitespace-only body is zero words, not one', () => {
    expect(countBody('').words).toBe(0);
    expect(countBody('   \n\n  ').words).toBe(0);
  });

  it('chars counts the body as written, trailing newline included, while words ignores it', () => {
    const withNewline = countBody('one two\n');
    const without = countBody('one two');
    expect(withNewline.words).toBe(without.words);
    expect(withNewline.chars).toBe(without.chars + 1);
  });
});

describe('§9 — a body write records the count', () => {
  it('setBody puts §9’s number in the map and moves computedAt', () => {
    const state = project();
    const body = 'The ferry was late, as always';
    expect(state.manifest.derived.wordCounts[LANDING]).toBe(expectedWords(body));

    setBody(state, LANDING, 'one two three four five six seven', { now: LATER });

    expect(state.manifest.derived.wordCounts[LANDING]).toBe(7);
    expect(state.manifest.derived.computedAt).toBe(LATER.toISOString());
  });

  it('counts the body, not the document file — front matter is not words', () => {
    const state = project();
    const fs = new MemoryArtifactFs();
    const body = 'one two three four';
    setBody(state, LANDING, body, { now: LATER });
    return writeProject(fs, state).then(() =>
      fs.read(`docs/${LANDING}.md`).then((file) => {
        const fileWords = expectedWords(file);
        expect(state.manifest.derived.wordCounts[LANDING]).toBe(expectedWords(body));
        expect(fileWords).toBeGreaterThan(expectedWords(body));
      }),
    );
  });

  it('an unchanged body records nothing and stamps nothing', () => {
    const state = project();
    const before = { ...state.manifest.derived };
    setBody(state, LANDING, 'The ferry was late, as always', { now: LATER });

    expect(state.manifest.derived).toEqual(before);
  });

  it('a new document is counted from the body it is born with, and an empty one is zero', () => {
    const state = project();
    // STORM was created with no body.
    expect(state.manifest.derived.wordCounts[STORM]).toBe(0);
    // Every document is in the map, or the loader's rebuild would add it on the next open.
    for (const node of state.manifest.tree) {
      if (node.type !== 'document') continue;
      expect(Object.hasOwn(state.manifest.derived.wordCounts, node.id)).toBe(true);
    }
  });
});

describe('§2 — the loader rebuilds when the field is absent', () => {
  it('an artifact written with real counts round-trips with them intact', async () => {
    const fs = new MemoryArtifactFs();
    await writeProject(fs, project());
    const loaded = await readProject(fs);

    const body = loaded.state.documents.get(LANDING)!.body;
    expect(loaded.state.manifest.derived.wordCounts).toEqual({
      [LANDING]: expectedWords(body),
      [STORM]: 0,
    });
  });

  it('a manifest carrying no derived block loads, and its next save does not throw', async () => {
    const fs = new MemoryArtifactFs();
    await writeProject(fs, project());
    const raw = JSON.parse(await fs.read('caotang.json')) as Record<string, unknown>;
    delete raw.derived;

    expect(validateManifest(raw, { docFiles: [`${LANDING}.md`, `${STORM}.md`] }).ok).toBe(true);

    await fs.writeAtomic('caotang.json', JSON.stringify(raw, null, 2));
    const loaded = await readProject(fs, { now: LATER });

    expect(loaded.state.manifest.derived.wordCounts).toEqual({ [LANDING]: 6, [STORM]: 0 });
    expect(() => serializeManifest(loaded.state.manifest)).not.toThrow();
    expect(serializeManifest(loaded.state.manifest)).toContain(`"${LANDING}": 6`);
  });

  it('rebuilds an empty map, which is what every pre-slice manifest serializes', async () => {
    const fs = new MemoryArtifactFs();
    const state = project();
    state.manifest.derived.wordCounts = {};
    await writeProject(fs, state);
    expect(await fs.read('caotang.json')).toContain('"wordCounts": {}');

    const loaded = await readProject(fs, { now: LATER });
    expect(loaded.state.manifest.derived.wordCounts).toEqual({ [LANDING]: 6, [STORM]: 0 });
    expect(loaded.state.manifest.derived.computedAt).toBe(LATER.toISOString());
  });

  it('leaves a populated map exactly as it is — §2 says allowed stale, not rebuilt', async () => {
    const fs = new MemoryArtifactFs();
    const state = project();
    state.manifest.derived.wordCounts = { [LANDING]: 999, [STORM]: 999 };
    await writeProject(fs, state);
    await fs.writeAtomic(
      'caotang.json',
      await fs.read('caotang.json').then((text) =>
        text.replace(/"computedAt": "[^"]*"/, '"computedAt": "2001-01-01T00:00:00.000Z"'),
      ),
    );

    const loaded = await readProject(fs, { now: LATER });
    expect(loaded.state.manifest.derived.wordCounts).toEqual({ [LANDING]: 999, [STORM]: 999 });
    expect(loaded.state.manifest.derived.computedAt).toBe('2001-01-01T00:00:00.000Z');
  });

  it('covers an orphan document the manifest never mentioned', async () => {
    // The rebuild runs after §2 step 4 imports the orphans, or it would skip them.
    const fs = new MemoryArtifactFs();
    const state = project();
    await writeProject(fs, state);
    // The artifact on disk carries the empty map; the in-memory state would not.
    await fs.writeAtomic(
      'caotang.json',
      (await fs.read('caotang.json')).replace(/"wordCounts": \{[^}]*\}/, '"wordCounts": {}'),
    );
    await fs.writeAtomic(
      'docs/n_ZZPHAN0001.md',
      [
        '---',
        'id: n_ZZPHAN0001',
        'title: An orphan',
        'status: draft',
        'label: null',
        'keywords: []',
        'synopsis: ""',
        'notes: ""',
        '---',
        '',
        'five six seven eight nine',
        '',
      ].join('\n'),
    );

    const loaded = await readProject(fs, { now: LATER });
    expect(loaded.orphans).toEqual(['n_ZZPHAN0001.md']);
    expect(loaded.state.documents.has('n_ZZPHAN0001')).toBe(true);
    expect(loaded.state.manifest.derived.wordCounts['n_ZZPHAN0001']).toBe(5);
    expect(loaded.state.manifest.derived.wordCounts[LANDING]).toBe(6);
  });

  it('rebuildDerived is the loader’s rule and is safe to call on a live state', () => {
    const state = project();
    state.manifest.derived.wordCounts = {};
    rebuildDerived(state, { now: LATER });
    expect(state.manifest.derived.wordCounts).toEqual({ [LANDING]: 6, [STORM]: 0 });

    // A second call sees a populated map and leaves it, so `computedAt` cannot be re-stamped by asking twice.
    const first = state.manifest.derived.computedAt;
    rebuildDerived(state, { now: new Date('2027-01-01T00:00:00.000Z') });
    expect(state.manifest.derived.computedAt).toBe(first);
  });
});

describe('§5.1 — an undo restores the count, not only the body', () => {
  it('the byte family holds the whole manifest, so a count-only restore is measured red', () => {
    // exit-gate.test.ts's byte-equality check is the instrument; this is the property it stands on.
    const state = project();
    const before = JSON.stringify(state.manifest.derived);
    setBody(state, LANDING, 'a completely different body', { now: LATER });
    expect(JSON.stringify(state.manifest.derived)).not.toBe(before);
  });
});

describe('the runtime-store loader is the second loader', () => {
  it('rehydrating a project whose row predates the producer rebuilds its counts', async () => {
    const db = new MemoryIndexedDb();
    const store = await openRuntimeStore(db);
    const state = project();
    // The pre-slice shape: a valid manifest, an empty cache.
    state.manifest.derived = { wordCounts: {}, computedAt: OPENED.toISOString() };
    await writeProjectState(store, state, { now: OPENED });

    const rehydrated = await readProjectState(store, state.manifest.project.id);
    expect(rehydrated.manifest.derived.wordCounts).toEqual({ [LANDING]: 6, [STORM]: 0 });
    const again = await readProjectState(store, state.manifest.project.id);
    expect(again.manifest.derived.wordCounts).toEqual({ [LANDING]: 6, [STORM]: 0 });
  });

  it('a write to a document with no entry, undone, leaves it with no entry', async () => {
    // The `had` branch in `compensateBody`: without it the undo would add an entry the state never had.
    const bus = harness(project());
    delete bus.state.manifest.derived.wordCounts[LANDING];
    expectOk(bus.send('doc.write', { docId: LANDING, body: 'one two three four five' }));
    expect(bus.state.manifest.derived.wordCounts[LANDING]).toBe(5);

    expect(bus.undoLast().failures).toEqual([]);
    expect(Object.hasOwn(bus.state.manifest.derived.wordCounts, LANDING)).toBe(false);
  });
});

describe('derived.ruleVersion', () => {
  const CJK = '我喜欢在海边的灯塔里写作';

  /** A saved project holding a CJK document whose cache was counted by the whitespace rule. */
  async function stale(ruleVersion?: number): Promise<MemoryArtifactFs> {
    const fs = new MemoryArtifactFs();
    const state = project();
    setBody(state, LANDING, CJK, { now: OPENED });
    await writeProject(fs, state, { now: OPENED });
    const raw = JSON.parse(await fs.read('caotang.json')) as { derived: Record<string, unknown> };
    raw.derived.wordCounts = { [LANDING]: 1, [STORM]: 0 };
    if (ruleVersion === undefined) delete raw.derived.ruleVersion;
    else raw.derived.ruleVersion = ruleVersion;
    await fs.writeAtomic('caotang.json', JSON.stringify(raw, null, 2));
    return fs;
  }

  it('a new project is stamped with the rule in use', () => {
    expect(project().manifest.derived.ruleVersion).toBe(WORD_RULE_VERSION);
  });

  it('recomputes a cache with no ruleVersion, stamps it, and leaves modifiedAt alone', async () => {
    const fs = await stale();
    const loaded = await readProject(fs, { now: LATER });
    expect(loaded.state.manifest.derived.wordCounts[LANDING]).toBe(countBody(CJK).words);
    expect(loaded.state.manifest.derived.wordCounts[LANDING]).toBeGreaterThan(1);
    expect(loaded.state.manifest.derived.ruleVersion).toBe(WORD_RULE_VERSION);
    expect(loaded.state.manifest.derived.computedAt).toBe(LATER.toISOString());
    expect(loaded.state.manifest.project.modifiedAt).toBe(OPENED.toISOString());
  });

  it('recomputes a cache stamped with an older version', async () => {
    const loaded = await readProject(await stale(1), { now: LATER });
    expect(loaded.state.manifest.derived.wordCounts[LANDING]).toBe(countBody(CJK).words);
  });

  it('leaves a current cache alone, so a second open does not restamp it', async () => {
    const fs = await stale(WORD_RULE_VERSION);
    const loaded = await readProject(fs, { now: LATER });
    expect(loaded.state.manifest.derived.wordCounts[LANDING]).toBe(1);
    expect(loaded.state.manifest.derived.computedAt).toBe(OPENED.toISOString());
  });

  it('does not downgrade a cache counted with a newer rule', () => {
    const state = project();
    state.manifest.derived.ruleVersion = 3;
    state.manifest.derived.wordCounts[LANDING] = 99;
    rebuildDerived(state, { now: LATER });
    expect(state.manifest.derived.ruleVersion).toBe(3);
    expect(state.manifest.derived.wordCounts[LANDING]).toBe(99);
  });

  it('without a segmenter an empty cache is rebuilt by the whitespace rule and not stamped as the newer one', () => {
    const real = Intl.Segmenter;
    (Intl as { Segmenter: unknown }).Segmenter = undefined;
    try {
      const state = project();
      state.manifest.derived.wordCounts = {};
      rebuildDerived(state, { now: LATER });
      expect(state.manifest.derived.ruleVersion).toBeUndefined();
      expect(state.manifest.derived.wordCounts[LANDING]).toBe(6);
    } finally {
      (Intl as { Segmenter: unknown }).Segmenter = real;
    }
  });

  it('is written only when above 1, and survives a round trip', () => {
    const state = project();
    expect(serializeManifest(state.manifest)).toContain(`"ruleVersion": ${WORD_RULE_VERSION}`);
    delete state.manifest.derived.ruleVersion;
    expect(serializeManifest(state.manifest)).not.toContain('ruleVersion');
    state.manifest.derived.ruleVersion = 1;
    expect(serializeManifest(state.manifest)).not.toContain('ruleVersion');
  });

  it.each([['2'], [0], [1.5], [-1], [null]])('treats %j as absent with a warning, never a rejection', async (bad) => {
    const fs = new MemoryArtifactFs();
    await writeProject(fs, project());
    const raw = JSON.parse(await fs.read('caotang.json')) as { derived: Record<string, unknown> };
    raw.derived.ruleVersion = bad;
    const report = validateManifest(raw, { docFiles: [`${LANDING}.md`, `${STORM}.md`] });
    expect(report.ok).toBe(true);
    expect(report.warnings.some((w) => w.path === 'derived.ruleVersion')).toBe(true);
    expect((report.manifest?.derived as { ruleVersion?: number }).ruleVersion).toBeUndefined();
  });

  it('is restored by an undo of a body write', () => {
    const bus = harness(project());
    bus.state.manifest.derived.ruleVersion = 3;
    expectOk(bus.send('doc.write', { docId: LANDING, body: 'one two' }));
    expect(bus.undoLast().failures).toEqual([]);
    expect(bus.state.manifest.derived.ruleVersion).toBe(3);

    delete bus.state.manifest.derived.ruleVersion;
    expectOk(bus.send('doc.write', { docId: LANDING, body: 'one two three' }));
    expect(bus.undoLast().failures).toEqual([]);
    expect(bus.state.manifest.derived.ruleVersion).toBeUndefined();
  });
});
