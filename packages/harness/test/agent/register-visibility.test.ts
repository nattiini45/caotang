/**
 * Citation findings in an agent goal (coherence.md §5.4, agent-harness §7.2, #437): the full register stays local, but a finding
 * about a shelf source the turn does not pin or a codex entry inclusion policy keeps out of the prompt is redacted before its
 * message reaches the outgoing goal intent.
 */

import { describe, expect, it } from 'vitest';

import { emptyCoherenceFile, markFindingFixed, runDeterministic } from '@caotang/coherence';
import type { ProjectState } from '@caotang/store';

import type { ContextOverrides } from '@caotang/context';

import { evaluateCheck, iterationIntent, type CheckSpec, type Goal } from '../../src/index.js';
import { coherencePorts, countIn } from '../../src/tools/coherence.js';
import type { PortContext } from '../../src/types.js';
import { makeState } from '../fixtures.js';

const NOW = new Date('2026-10-26T09:00:00.000Z');
const FULL = { mode: 'full' } as const;
const SOURCE_ID = 's_SECRET0001';
const ENTRY_ID = 'c_SECRET0001';

function stateWithPrivateRegister(): ProjectState {
  const state = makeState();
  const at = NOW.toISOString();
  state.sources = {
    version: 1,
    sources: [
      {
        id: SOURCE_ID,
        kind: 'pdf',
        title: 'Private Report',
        origin: { importedAt: at, via: 'file' },
        file: `sources/${SOURCE_ID}.pdf`,
        sha256: 'ABC',
        text: { extractor: 'test', sha256: 'DEF', pages: 1, extractedAt: at },
        addedAt: at,
        updatedAt: at,
        bibliographyKey: 'privkey2020',
      },
    ],
    annotations: [],
  };
  state.manifest.codex?.push({
    id: ENTRY_ID,
    name: 'Hidden Authority',
    aliases: [],
    type: 'authority',
    description: '',
    includePolicy: 'never',
    caseSensitive: false,
    exclude: [],
    attachments: [],
    keywords: [],
    origin: 'manual',
    sources: [],
    citation: { bibliographyKey: 'secretkey2020' },
  });
  return state;
}

function scanFor(state: ProjectState): ReturnType<typeof runDeterministic> {
  return runDeterministic(state, emptyCoherenceFile(), { scope: FULL, checks: ['citation.uncited'], now: NOW, detector: countIn });
}

const SPEC: CheckSpec = { kind: 'coherence.clean', scope: FULL, checks: ['citation.uncited'], minSeverity: 'info' };

function portContext(state: ProjectState, overrides?: ContextOverrides): PortContext {
  return {
    state,
    turnId: 'turn-1',
    dispatch: () => { throw new Error('unused'); },
    dispatchInherited: () => { throw new Error('unused'); },
    dispatchAsync: async () => { throw new Error('unused'); },
    recordEffect: () => {},
    logRow: () => {},
    ...(overrides === undefined ? {} : { contextOverrides: overrides }),
  } as unknown as PortContext;
}

describe('citation register privacy in agent goals', () => {
  it('keeps an unpinned shelf source and a never-included authority out of the goal failures and intent', () => {
    const state = stateWithPrivateRegister();
    const scan = scanFor(state);
    expect(scan.file.findings.filter((finding) => finding.checkId === 'citation.uncited' && finding.status === 'open')).toHaveLength(2);
    state.coherence = scan.file;

    const result = evaluateCheck(SPEC, state, { now: NOW });
    expect(result.pass).toBe(false);
    expect(result.failures).toHaveLength(2);
    for (const failure of result.failures) {
      expect(failure.title).toBe('A withheld part of the project');
      for (const secret of ['Private Report', 'privkey2020', 'Hidden Authority', 'secretkey2020']) {
        expect(failure.detail).not.toContain(secret);
      }
    }

    const goal: Goal = { id: 'goal-1', intent: 'Clean up the continuity findings.', checks: [SPEC], limits: { maxModelCalls: 40 } };
    const intent = iterationIntent(goal, [result], 1);
    for (const secret of ['Private Report', 'privkey2020', 'Hidden Authority', 'secretkey2020']) {
      expect(intent).not.toContain(secret);
    }
    expect(intent).toContain('A withheld part of the project');

    // The writer's own findings inbox keeps both names and keys: only the agent-facing path is redacted.
    const messages = scan.file.findings.map((finding) => finding.message).join(' ');
    expect(messages).toContain('Private Report');
    expect(messages).toContain('privkey2020');
    expect(messages).toContain('Hidden Authority');
    expect(messages).toContain('secretkey2020');
  });

  it('shows a citation failure when the step pins the shelf source, but never one for a never-included authority', () => {
    const state = stateWithPrivateRegister();
    state.coherence = scanFor(state).file;
    const result = evaluateCheck(SPEC, state, {
      now: NOW,
      overrides: {
        include: [
          { kind: 'source', id: SOURCE_ID },
          { kind: 'codex', id: ENTRY_ID },
        ],
      },
    });
    expect(result.pass).toBe(false);
    expect(result.failures).toHaveLength(2);
    const shown = result.failures.filter((failure) => failure.detail.includes('Private Report'));
    expect(shown).toHaveLength(1);
    expect(shown[0]?.detail).toContain('privkey2020');
    expect(JSON.stringify(result)).not.toContain('Hidden Authority');
    expect(JSON.stringify(result)).not.toContain('secretkey2020');
  });

  it('filters private citation groups out of the coherence.scan tool answer, and shows one the step pins', () => {
    const state = stateWithPrivateRegister();
    const port = coherencePorts(() => NOW.getTime())['coherence.scan'];
    if (port === undefined) throw new Error('fixture: no coherence.scan port');

    const unpinned = port({ scope: { mode: 'full' }, checks: ['citation.uncited'] }, portContext(state));
    expect(unpinned.ok).toBe(true);
    const hiddenAnswer = JSON.stringify(unpinned);
    for (const secret of ['Private Report', 'privkey2020', 'Hidden Authority', 'secretkey2020', 's_secret0001', 'c_secret0001']) {
      expect(hiddenAnswer).not.toContain(secret);
    }

    const pinned = port({ scope: { mode: 'full' }, checks: ['citation.uncited'] }, portContext(state, { include: [{ kind: 'source', id: SOURCE_ID }] }));
    expect(pinned.ok).toBe(true);
    const pinnedAnswer = JSON.stringify(pinned);
    expect(pinnedAnswer).toContain('s_secret0001');
    expect(pinnedAnswer).not.toContain('c_secret0001');
    expect(pinnedAnswer).not.toContain('secretkey2020');
  });

  it('does not let a readable document outside the focus scope authorize an attached manual entry', () => {
    const state = stateWithPrivateRegister();
    const docId = state.manifest.tree.find((node) => node.type === 'document')?.id ?? '';
    state.manifest.codex?.push({
      id: 'c_MANUAL0001',
      name: 'Manual Authority',
      aliases: [],
      type: 'authority',
      description: '',
      includePolicy: 'manual',
      caseSensitive: false,
      exclude: [],
      attachments: [docId],
      keywords: [],
      origin: 'manual',
      sources: [],
      citation: { bibliographyKey: 'manualkey2020' },
    });
    state.coherence = scanFor(state).file;
    const unpinned = evaluateCheck(SPEC, state, { now: NOW });
    expect(JSON.stringify(unpinned)).not.toContain('Manual Authority');
    expect(JSON.stringify(unpinned)).not.toContain('manualkey2020');
    const pinned = evaluateCheck(SPEC, state, { now: NOW, overrides: { include: [{ kind: 'codex', id: 'c_MANUAL0001' }] } });
    expect(JSON.stringify(pinned)).toContain('Manual Authority');
    expect(JSON.stringify(pinned)).not.toContain('Hidden Authority');
  });

  it('returns count-only recurrence notes in the coherence.scan answer and keeps the detailed note for the writer', () => {
    const state = stateWithPrivateRegister();
    const first = scanFor(state);
    let fixedFile = first.file;
    for (const finding of fixedFile.findings) fixedFile = markFindingFixed(fixedFile, finding.id, undefined, NOW);

    const writer = runDeterministic(state, fixedFile, { scope: FULL, checks: ['citation.uncited'], now: NOW, detector: countIn });
    expect(writer.run.notes?.join(' ')).toContain('Private Report');
    expect(writer.run.notes?.join(' ')).toContain('Hidden Authority');

    state.coherence = fixedFile;
    const port = coherencePorts(() => NOW.getTime())['coherence.scan'];
    if (port === undefined) throw new Error('fixture: no coherence.scan port');
    const result = port({ scope: { mode: 'full' }, checks: ['citation.uncited'] }, portContext(state));
    expect(result.ok).toBe(true);
    const answer = JSON.stringify(result);
    expect(answer).toContain('recurred after marked fixed: 2 findings');
    for (const secret of ['Private Report', 'privkey2020', 'Hidden Authority', 'secretkey2020']) {
      expect(answer).not.toContain(secret);
    }
  });
});
