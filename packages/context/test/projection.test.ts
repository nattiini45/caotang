import { describe, expect, it } from 'vitest';

import { addDocument, nodeById, type CodexEntry } from '@caotang/store';

import { assemble } from '../src/assemble.js';
import { deserializeContextConfig, projectContextInput } from '../src/projection.js';
import type { AgentTask, AppSnapshot, ContextConfig } from '../src/types.js';
import { buildApp, entry, FOCUS_ID, IDS, scopeApp, selectionOfFocus, withInstructions } from './fixtures.js';

function workerAssemble(task: AgentTask, app: AppSnapshot, config: ContextConfig = {}) {
  const projected = projectContextInput(task, app, config);
  const cloned = structuredClone(projected);
  return assemble(cloned.task, cloned.app, deserializeContextConfig(cloned.config));
}

/** The projected clone assembles to exactly what the live inputs do. */
function expectParity(task: AgentTask, app: AppSnapshot, config: ContextConfig = {}): void {
  expect(workerAssemble(task, app, config)).toEqual(assemble(task, app, config));
}

/** Makes reading `key` on `target` throw, so a projection that reads it fails. */
function defineTrap(target: object, key: string, label: string): void {
  Object.defineProperty(target, key, { get: () => { throw new Error(`read denied content: ${label}`); }, enumerable: true, configurable: true });
}

const sceneTask = (mode: 'draft' | 'continue' | 'rewrite_selection', extra: Partial<AgentTask> = {}): AgentTask => ({
  tool: 'scene.draft',
  instruction: 'Write the next beat.',
  focus: FOCUS_ID,
  mode,
  ...(mode === 'rewrite_selection' ? { selection: selectionOfFocus() } : {}),
  ...extra,
});

const withheldIn = (app: AppSnapshot, ids: readonly string[]): AppSnapshot => ({ ...app, withheld: new Set(ids) });

/** The fixture app with a dialogue container `n_dlg` holding `body`. */
function withDialogue(app: AppSnapshot, body: string): AppSnapshot {
  addDocument(app.state, { parentId: 'manuscript', title: 'Branch', body, id: 'n_dlg' });
  const node = nodeById(app.state, 'n_dlg');
  if (node !== undefined) node.type = 'dialogue';
  return app;
}

const DIALOGUE_TASK: AgentTask = { tool: 'dialogue.draft', instruction: 'Brief: continue.', focus: 'n_dlg' };

interface ParityCase {
  readonly task: AgentTask;
  readonly app: AppSnapshot;
  readonly config?: ContextConfig;
}

const onFixture = (task: AgentTask, app: () => AppSnapshot = () => buildApp()) => (): ParityCase => ({ task, app: app() });

describe('worker projection parity', () => {
  const cases: readonly (readonly [string, () => ParityCase])[] = [
    ['scene.draft draft', onFixture(sceneTask('draft'))],
    ['scene.draft continue', onFixture(sceneTask('continue'))],
    ['scene.draft rewrite_selection', onFixture(sceneTask('rewrite_selection'))],
    ['scene.draft forward outline', onFixture(sceneTask('continue', { includeForwardOutline: true }))],
    ['scene.draft compact', onFixture(sceneTask('continue', { compact: true }))],
    ['synopsis.fill', onFixture({ tool: 'synopsis.fill', instruction: 'Summarise.', focus: FOCUS_ID })],
    ['meta', onFixture({ tool: 'meta', instruction: 'What is this project about?' })],
    ['meta conversation', onFixture({ tool: 'meta', instruction: 'Hello.', conversation: true })],
    ['continuity.scan whole manuscript', onFixture({ tool: 'continuity.scan', instruction: 'Scan.', scope: undefined })],
    ['delegate no scope', onFixture({ tool: 'delegate', instruction: 'Read along.' })],
    ['continuity.scan with an explicit scope', () => {
      const { app, ids } = scopeApp(6);
      return { app, task: { tool: 'continuity.scan', instruction: 'Scan.', scope: ids.slice(0, 4) } };
    }],
    ['continuity.scan over the document limit with withheld scope entries (the same body window)', () => {
      const { app, ids } = scopeApp(25);
      return { app: withheldIn(app, ids.slice(0, 5)), task: { tool: 'continuity.scan', instruction: 'Scan.', scope: ids } };
    }],
    ['continuity.scan whole manuscript over the limit with withheld documents (the same body window)', () => {
      const { app, ids } = scopeApp(25);
      return { app: withheldIn(app, ids.slice(0, 5)), task: { tool: 'continuity.scan', instruction: 'Scan.', scope: undefined } };
    }],
    ['request pins over the pin limit with a withheld pin (the same excerpt window)', () => {
      const { app, ids } = scopeApp(6);
      const task: AgentTask = {
        tool: 'scene.draft',
        instruction: 'Write.',
        focus: ids[5],
        mode: 'continue',
        overrides: { include: ids.slice(0, 5).map((id) => ({ kind: 'doc' as const, id })) },
      };
      return { app: withheldIn(app, ids.slice(0, 1)), task };
    }],
    ['delegate with a scope', () => {
      const { app, ids } = scopeApp(4);
      return { app, task: { tool: 'delegate', instruction: 'Read.', scope: ids } };
    }],
    ['a shuffled project', onFixture(sceneTask('continue'), () => buildApp({ shuffled: true }))],
    ['request pins and exclusions', () => {
      const app = buildApp();
      const task = sceneTask('continue', {
        overrides: {
          include: [{ kind: 'doc', id: IDS.ch1 }, { kind: 'doc', id: IDS.ch2 }, { kind: 'doc', id: IDS.ch5 }, { kind: 'codex', id: app.state.manifest.codex?.[0]?.id ?? '' }],
          exclude: [{ kind: 'doc', id: IDS.ch2 }],
        },
      });
      return { app, task };
    }],
    ['withheld nodes and their attached-only codex, including the drop report', onFixture(sceneTask('continue'), () => withheldIn(buildApp(), [IDS.ch1, IDS.act2]))],
    ['instructions and the memory index', onFixture(sceneTask('continue'), () => withInstructions(buildApp()))],
    ['a local restore-time formatter through the serialized timestamps', () => {
      const turns = [
        { turnId: 't1', intent: 'Earlier.', restoredAt: 1_700_000_000_000, readPolicy: 'p1' },
        { turnId: 't2', intent: 'Latest.', restoredAt: 1_700_000_060_000, restoredFromStep: 2, readPolicy: 'p1' },
      ];
      const config: ContextConfig = { formatTime: (ms) => `at-${new Date(ms).toISOString().slice(11, 16)}-local` };
      return { app: { ...buildApp(), turns, readPolicy: 'p1' }, task: sceneTask('continue'), config };
    }],
    ['hidden and rewound turns, and a withheld summary', () => {
      const turns = [
        { turnId: 't0', intent: 'Hidden.', hidden: true, readPolicy: 'old' },
        { turnId: 't1', intent: 'Rewound.', rewound: true, readPolicy: 'old' },
        { turnId: 't2', intent: 'Kept.', outcome: 'Did a thing.', readPolicy: 'p1' },
      ];
      const app: AppSnapshot = {
        ...buildApp(),
        turns,
        readPolicy: 'p1',
        sessionSummary: { version: 1, covers: { from: 't2', to: 't2', turns: 1 }, text: 'A summary.', origin: 'auto', external: false, readPolicy: 'old' },
      };
      return { app, task: sceneTask('continue') };
    }],
    ['a dialogue container focus', onFixture(DIALOGUE_TASK, () => withDialogue(buildApp(), '-> start\nMara: The fog is lifting.\n-> END'))],
    ['a forward-outline call, which reads the forward synopses', onFixture(sceneTask('continue', { includeForwardOutline: true }))],
    ['request-excluded documents', onFixture(sceneTask('continue', { overrides: { exclude: [{ kind: 'doc', id: IDS.ch1 }, { kind: 'doc', id: IDS.ch2 }] } }))],
    ['a request-excluded always codex entry', () => {
      const app = buildApp();
      const excludedEntry = entry('Standing Rule', { includePolicy: 'always', description: 'EXCLUDED-ALWAYS-DESCRIPTION' });
      app.state.manifest.codex = [...(app.state.manifest.codex ?? []), excludedEntry];
      return { app, task: sceneTask('continue', { overrides: { exclude: [{ kind: 'codex', id: excludedEntry.id }] } }) };
    }],
    ['a request-excluded detected codex entry', () => {
      const app = buildApp();
      const mentioned = entry('Zeppelin', { includePolicy: 'detected', description: 'ZEPPELIN-DESCRIPTION' });
      app.state.manifest.codex = [...(app.state.manifest.codex ?? []), mentioned];
      return { app, task: sceneTask('continue', { instruction: 'Write about the Zeppelin.', overrides: { exclude: [{ kind: 'codex', id: mentioned.id }] } }) };
    }],
  ];

  it.each(cases)('%s assembles byte-identically from the projected clone', (_name, make) => {
    const { task, app, config } = make();
    expectParity(task, app, config);
  });

  it('a withheld focus is refused the same way', () => {
    const withSet = withheldIn(buildApp(), [FOCUS_ID]);
    const task = sceneTask('continue');
    expect(() => workerAssemble(task, withSet)).toThrow();
    expect(() => assemble(task, withSet)).toThrow();
  });

  it('a dialogue.draft speaker-only candidate carries its description and matches', () => {
    const app = buildApp();
    const speaker = entry('Sable', { includePolicy: 'detected', type: 'character', description: 'SABLE-SPEAKER-DESCRIPTION', exclude: ['Sable'] });
    app.state.manifest.codex = [...(app.state.manifest.codex ?? []), speaker];
    withDialogue(app, '-> start\nSable: The fog is lifting.\n-> END');
    expect(JSON.stringify(projectContextInput(DIALOGUE_TASK, app, {}))).toContain('SABLE-SPEAKER-DESCRIPTION');
    expectParity(DIALOGUE_TASK, app);
  });
});

describe('worker projection reads only eligible content', () => {
  it('never reads a withheld node body/synopsis/notes, a Never description, provenance, topics or declined text', () => {
    const app = buildApp();
    const state = app.state;
    const withheldDoc = nodeById(state, IDS.ch1);
    if (withheldDoc === undefined) throw new Error('fixture missing ch1');

    defineTrap(withheldDoc, 'synopsis', 'withheld synopsis');
    defineTrap(withheldDoc, 'notes', 'withheld notes');
    const ch1Record = state.documents.get(IDS.ch1);
    if (ch1Record !== undefined) defineTrap(ch1Record, 'body', 'withheld body');

    const neverEntry = entry('Never Rule', { includePolicy: 'never', description: 'secret' });
    defineTrap(neverEntry, 'description', 'never description');

    const sourced = entry('Sourced', { description: 'ok' });
    defineTrap(sourced, 'sources', 'provenance');
    state.manifest.codex = [...(state.manifest.codex ?? []), neverEntry, sourced];

    state.agentFiles = {
      instructions: { path: 'CAOTANG.md', text: 'Write well.' },
      index: '- [Note](note.md) (style): a line.',
      memory: [{ slug: 'note', type: 'style', title: 'Note', body: 'topic text', modified: '2026-01-01', origin: 'agent' }],
      declined: new Map([['memory/broken.md', 'declined text']]),
      unreadable: [],
    };
    defineTrap(state.agentFiles.memory[0] as object, 'body', 'memory topic');
    const declinedHolder = state.agentFiles.declined as Map<string, string>;
    const originalGet = declinedHolder.get.bind(declinedHolder);
    declinedHolder.get = (key: string) => { if (key === 'memory/broken.md') throw new Error('read denied content: declined text'); return originalGet(key); };

    expect(() => projectContextInput(sceneTask('continue'), withheldIn(app, [IDS.ch1]), {})).not.toThrow();
  });

  it('does not transfer unused bodies, withheld content, Never descriptions, provenance, topics or declined text', () => {
    const app = buildApp();
    const state = app.state;

    for (const node of state.manifest.tree) if (node.type === 'document') state.manifest.derived.wordCounts[node.id] = 5;
    const neverEntry = entry('Never Rule', { includePolicy: 'never', description: 'NEVER-DESCRIPTION-TEXT' });
    const sourced = entry('Sourced', { description: 'ok', sources: [{ quote: 'PROVENANCE-QUOTE' }] as CodexEntry['sources'] });
    state.manifest.codex = [...(state.manifest.codex ?? []), neverEntry, sourced];
    state.agentFiles = {
      instructions: { path: 'CAOTANG.md', text: 'Write well.' },
      index: '- [Note](note.md) (style): a line.',
      memory: [{ slug: 'note', type: 'style', title: 'Note', body: 'TOPIC-BODY-TEXT', modified: '2026-01-01', origin: 'agent' }],
      declined: new Map([['memory/broken.md', 'DECLINED-TEXT']]),
      unreadable: [],
    };
    const projected = projectContextInput(sceneTask('continue'), withheldIn(app, [IDS.ch1]), {});
    const json = JSON.stringify(projected);

    expect(projected.app.state.documents.has(FOCUS_ID)).toBe(true);
    expect(projected.app.state.documents.has(IDS.notes)).toBe(false);
    expect(projected.app.state.documents.has(IDS.ch1)).toBe(false);
    for (const secret of ['NEVER-DESCRIPTION-TEXT', 'PROVENANCE-QUOTE', 'TOPIC-BODY-TEXT', 'DECLINED-TEXT', 'Fog rolls in at dusk']) expect(json).not.toContain(secret);

    const withheldNode = projected.app.state.manifest.tree.find((node) => node.id === IDS.ch1);
    expect(withheldNode?.synopsis).toBe('');
    expect(withheldNode?.title).toBe('Chapter 1');

    expect(() => structuredClone(projected)).not.toThrow();
  });

  it('carries a missing L1 count as a number, not the body it came from', () => {
    const app = buildApp();
    app.state.manifest.derived.wordCounts = {};
    const task = sceneTask('continue');
    const projected = projectContextInput(task, app, {});
    expect(assemble(projected.task, projected.app, deserializeContextConfig(projected.config))).toEqual(assemble(task, app, {}));

    expect([...projected.app.state.documents.keys()]).toEqual([FOCUS_ID]);
    expect(Object.keys(projected.app.state.manifest.derived.wordCounts).length).toBeGreaterThan(1);
  });
});

describe('worker projection history reads only the recent window', () => {
  const turn = (turnId: string, outcome: string, extra: Record<string, unknown> = {}) => ({ turnId, intent: `Intent ${turnId}.`, outcome, readPolicy: 'p1', ...extra });
  const row = (turnId: string, summary: string, extra: Record<string, unknown> = {}) => ({
    at: 0, command: 'doc.write', issuedBy: 'agent' as const, source: 'native' as const, turnId, affected: [], summary, ...extra,
  });

  /** Each case traps what the projection must not read; it projects without reading it and still assembles byte-identically. */
  const trapped: readonly (readonly [string, () => AppSnapshot])[] = [
    ['does not read an older turn outcome outside the recent window', () => {
      const turns = [turn('t_old', 'OLD-OUTCOME'), turn('t_mid', 'MID-OUTCOME'), turn('t_new', 'NEW-OUTCOME')];
      defineTrap(turns[0] as object, 'outcome', 'older turn outcome');
      return { ...buildApp(), turns, readPolicy: 'p1' };
    }],
    ['a covered summary’s older turns keep their ids but not their outcomes', () => {
      const turns = [turn('t_a', 'A-OUTCOME'), turn('t_b', 'B-OUTCOME'), turn('t_c', 'C-OUTCOME'), turn('t_d', 'D-OUTCOME')];
      defineTrap(turns[0] as object, 'outcome', 'covered turn outcome');
      defineTrap(turns[1] as object, 'outcome', 'covered turn outcome');
      return {
        ...buildApp(),
        turns,
        readPolicy: 'p1',
        sessionSummary: { version: 1, covers: { from: 't_a', to: 't_b', turns: 2 }, text: 'A summary.', origin: 'auto', external: false, readPolicy: 'p1' },
      };
    }],
    ['an invalid summary', () => {
      const turns = [turn('t_a', 'A-OUTCOME'), turn('t_b', 'B-OUTCOME'), turn('t_c', 'C-OUTCOME')];
      const summary = { version: 1 as const, covers: { from: 't_gone', to: 't_gone', turns: 1 }, text: 'A summary.', origin: 'auto' as const, external: false, readPolicy: 'p1' };
      defineTrap(summary, 'text', 'invalid summary text');
      return { ...buildApp(), turns, readPolicy: 'p1', sessionSummary: summary };
    }],
    ['a changed read policy scrubs blocked outcomes', () => {
      const turns = [turn('t_old', 'OLD-BLOCKED', { readPolicy: 'old' }), turn('t_new', 'NEW-BLOCKED', { readPolicy: 'old' })];
      defineTrap(turns[0] as object, 'outcome', 'blocked older outcome');
      defineTrap(turns[1] as object, 'outcome', 'blocked recent outcome');
      const activity = [row('t_new', 'BLOCKED-ROW', { undoGroupId: 'g_new' })];
      defineTrap(activity[0] as object, 'summary', 'blocked row summary');
      return { ...buildApp(), turns, activity, readPolicy: 'p1' };
    }],
    ['a blocked session summary keeps its place', () => {
      const turns = [turn('t_a', 'A-OUTCOME'), turn('t_b', 'B-OUTCOME')];
      const summary = { version: 1 as const, covers: { from: 't_a', to: 't_a', turns: 1 }, text: 'SUMMARY-TEXT', origin: 'auto' as const, external: false, readPolicy: 'old' };
      defineTrap(summary, 'text', 'blocked summary text');
      return { ...buildApp(), turns, readPolicy: 'p1', sessionSummary: summary };
    }],
    ['a long history with a custom keep window', () => {
      const turns = Array.from({ length: 12 }, (_, i) => turn(`t_${i}`, `OUTCOME-${i}`));
      return { ...buildApp(), turns, readPolicy: 'p1', sessionKeepTurns: 3 };
    }],
  ];

  it.each(trapped)('%s, and stays byte-identical', (_name, make) => {
    const app = make();
    const task = sceneTask('continue');
    expect(() => projectContextInput(task, app, {})).not.toThrow();
    expectParity(task, app);
  });

  it('does not transfer older turns’ outcomes or older activity rows', () => {
    const turns = [turn('t_old', 'OLD-OUTCOME-TEXT'), turn('t_mid', 'MID-OUTCOME-TEXT'), turn('t_new', 'NEW-OUTCOME-TEXT')];
    const activity = [row('t_old', 'OLD-ROW-TEXT', { undoGroupId: 'g_old' }), row('t_new', 'NEW-ROW-TEXT', { at: 1, undoGroupId: 'g_new' })];
    const withTurns: AppSnapshot = { ...buildApp(), turns, activity, readPolicy: 'p1' };
    const task = sceneTask('continue');
    const json = JSON.stringify(projectContextInput(task, withTurns, {}));
    expect(json).not.toContain('OLD-OUTCOME-TEXT');
    expect(json).not.toContain('OLD-ROW-TEXT');
    expect(json).toContain('NEW-ROW-TEXT');
    expectParity(task, withTurns);
  });

  it('a current-policy activity row affecting a withheld node is scrubbed without reading its summary', () => {
    const affected = [{ nodeId: IDS.ch1, title: 'Chapter 1' }, { nodeId: IDS.ch2, title: 'Chapter 2' }];
    const scrubbed = row('t1', 'SECRET-ROW-SUMMARY', { affected });
    defineTrap(scrubbed, 'summary', 'withheld-part row summary');
    const withTurns: AppSnapshot = { ...buildApp(), turns: [turn('t1', 'Do something.')], activity: [scrubbed], readPolicy: 'p1', withheld: new Set([IDS.ch1]) };
    const task = sceneTask('continue');
    expect(() => projectContextInput(task, withTurns, {})).not.toThrow();
    expect(JSON.stringify(projectContextInput(task, withTurns, {}))).not.toContain('SECRET-ROW-SUMMARY');
    expectParity(task, withTurns);
  });
});

describe('worker projection reads only eligible node and codex content', () => {
  it('never reads descriptions when the tool has no codex layer or codex pins', () => {
    const app = buildApp();
    for (const candidate of app.state.manifest.codex ?? []) defineTrap(candidate, 'description', 'inactive codex layer');
    expectParity({ tool: 'meta', instruction: 'Hello.' }, app);
  });

  it('preserves the detector fallback for an unknown include policy', () => {
    const app = buildApp();
    const candidate = entry('Lantern Keeper', { includePolicy: 'future-policy' as never, description: 'A distinctive fictional keeper.' });
    app.state.manifest.codex = [...(app.state.manifest.codex ?? []), candidate];
    const task = sceneTask('continue', { instruction: 'Continue with Lantern Keeper.' });
    expectParity(task, app);
    expect(workerAssemble(task, app).parts.some((part) => part.layer === 'L2' && part.text.includes('A distinctive fictional keeper.'))).toBe(true);
  });

  it('does not read forward or research synopses the call does not send, and stays byte-identical', () => {
    const app = buildApp();
    const forward = nodeById(app.state, IDS.ch5);
    const research = nodeById(app.state, IDS.notes);
    if (forward === undefined || research === undefined) throw new Error('fixture missing nodes');
    defineTrap(forward, 'synopsis', 'forward synopsis');
    defineTrap(research, 'synopsis', 'research synopsis');
    const task = sceneTask('continue');
    expect(() => projectContextInput(task, app, {})).not.toThrow();
    expectParity(task, app);
  });

  it('does not read or transfer a request-excluded document’s synopsis', () => {
    const app = buildApp();
    const excluded = nodeById(app.state, IDS.ch1);
    if (excluded === undefined) throw new Error('fixture missing ch1');
    defineTrap(excluded, 'synopsis', 'excluded synopsis');
    const task = sceneTask('continue', { overrides: { exclude: [{ kind: 'doc', id: IDS.ch1 }] } });
    const projected = projectContextInput(task, app, {});
    const node = projected.app.state.manifest.tree.find((n) => n.id === IDS.ch1);
    expect(node?.synopsis).toBe('');
    expect(JSON.stringify(projected)).not.toContain('Elena reaches the harbor town');
  });

  it('task and config envelopes carry only declared fields, byte-identical', () => {
    const app = buildApp();
    const task = sceneTask('rewrite_selection', {
      overrides: { include: [{ kind: 'doc', id: IDS.ch1, futureRefField: 'FUTURE-REF' } as never], exclude: [] },
      params: { target_words: 500 },
    });
    (task.selection as unknown as Record<string, unknown>)['futureSelectionField'] = 'FUTURE-SELECTION';
    defineTrap(task as object, 'futureTaskField', 'future task field');
    const config = {
      layerBudgets: { L2: 100, FUTURE_LAYER: 999999 },
      responseFormat: { jsonSchemaHint: { type: 'object' }, futureFormatField: 'FUTURE-FORMAT' },
    } as unknown as ContextConfig;
    const withInstr: AppSnapshot = { ...app, instructions: { source: 'CAOTANG.md', text: 'Write well.', futureInstrField: 'FUTURE-INSTR' } as never };
    expect(() => projectContextInput(task, withInstr, config)).not.toThrow();
    const projected = projectContextInput(task, withInstr, config);
    const json = JSON.stringify(projected);
    for (const secret of ['FUTURE-REF', 'FUTURE-SELECTION', 'FUTURE-FORMAT', 'FUTURE-INSTR', '999999']) expect(json).not.toContain(secret);
    expect(projected.config.layerBudgets).toEqual({ L2: 100 });
    expect(projected.config.responseFormat).toEqual({ jsonSchemaHint: { type: 'object' } });
    expect(projected.app.instructions).toEqual({ source: 'CAOTANG.md', text: 'Write well.' });
    expectParity(task, withInstr, config);
  });
});
