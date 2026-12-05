import { describe, expect, it } from 'vitest';
import { addDocument, createEmptyManifest, createProjectState } from '@caotang/store';

import { createAgentSessionTable } from '../src/agent-sessions.js';
import { OPENED } from './support.js';

describe('the agent session table limits', () => {
  it('expires a handle after thirty idle minutes and names the expiry', () => {
    let at = 1_000;
    const state = createProjectState(createEmptyManifest('Idle', OPENED));
    const table = createAgentSessionTable(
      {
        state,
        harness: {} as never,
        window: { within: (_source: unknown, run: () => unknown) => run() } as never,
        assertWritable: () => undefined,
        save: async () => undefined,
        now: () => at,
      },
      () => ({}) as never,
    );
    const opened = table.open('expire');
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    at += 30 * 60 * 1000 + 1;
    const status = table.status(opened.value.session);
    expect(status.ok).toBe(false);
    if (status.ok) return;
    expect(status.error.message).toContain('idle for more than 30 minutes');
  });
  it('opens a 270-document overlay inside the interactive budget', () => {
    const at = 1_000;
    const state = createProjectState(createEmptyManifest('Large', OPENED));
    const body = 'the quick brown fox jumps over the lazy dog '.repeat(250);
    for (let index = 0; index < 270; index += 1) {
      addDocument(state, { parentId: 'manuscript', title: `Scene ${index}`, body, now: OPENED, id: `n_PERF${String(index).padStart(5, '0')}` });
    }
    const table = createAgentSessionTable(
      {
        state,
        harness: {} as never,
        window: { within: (_source: unknown, run: () => unknown) => run() } as never,
        assertWritable: () => undefined,
        save: async () => undefined,
        now: () => at,
      },
      () => ({}) as never,
    );
    const started = performance.now();
    const opened = table.open('measure');
    const elapsed = performance.now() - started;
    expect(opened.ok).toBe(true);
    expect(elapsed).toBeLessThan(500);
  });

});
