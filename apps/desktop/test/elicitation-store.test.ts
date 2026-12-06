/**
 * The elicitation store's queue rules (extensibility.md §8.5): one card at a time in arrival order, never auto-answered,
 * an aborted call answers cancel so the server is told the round ended, and a settled question never settles twice.
 */
import { describe, expect, it } from 'vitest';
import type { ElicitationAsk } from '@caotang/mcp-client';
import { ElicitationStore } from '../src/app/elicitation.js';

function ask(name = 'one'): ElicitationAsk {
  return {
    mode: 'form',
    serverKey: 'story-bible',
    serverName: 'Story Bible',
    message: 'Which chapter?',
    schema: { fields: [{ name, type: 'string', required: true }] },
  };
}

describe('ElicitationStore', () => {
  it('opens one card at a time, in arrival order', async () => {
    const store = new ElicitationStore();
    const first = store.ask(ask('first'), new AbortController().signal);
    const second = store.ask(ask('second'), new AbortController().signal);
    expect(store.snapshot()?.schema.kind).toBeUndefined();
    expect(store.snapshot()?.mode).toBe('form');
    if (store.snapshot()?.mode === 'form') {
      expect(store.snapshot()?.schema.fields[0]?.name).toBe('first');
    }
    store.answer({ action: 'accept', content: { first: 'answer' } });
    await expect(first).resolves.toMatchObject({ action: 'accept' });
    if (store.snapshot()?.mode === 'form') {
      expect(store.snapshot()?.schema.fields[0]?.name).toBe('second');
    }
    store.answer({ action: 'decline' });
    await expect(second).resolves.toMatchObject({ action: 'decline' });
    expect(store.snapshot()).toBeUndefined();
  });

  it('answers cancel when the call is aborted, even while queued', async () => {
    const store = new ElicitationStore();
    const held = store.ask(ask('held'), new AbortController().signal);
    const control = new AbortController();
    const queued = store.ask(ask('queued'), control.signal);
    control.abort();
    await expect(queued).resolves.toMatchObject({ action: 'cancel' });
    // The queued question never surfaces: the held one is still the card.
    if (store.snapshot()?.mode === 'form') {
      expect(store.snapshot()?.schema.fields[0]?.name).toBe('held');
    }
    store.answer({ action: 'cancel' });
    await expect(held).resolves.toMatchObject({ action: 'cancel' });
  });

  it('publishes a version bump when a card opens and when it settles', () => {
    const store = new ElicitationStore();
    const versions: number[] = [];
    store.subscribe(() => versions.push(store.getVersion()));
    void store.ask(ask(), new AbortController().signal);
    store.answer({ action: 'decline' });
    expect(versions.length).toBeGreaterThanOrEqual(2);
  });

  it('bumps the serial for every new card, so a queued question never inherits the last form', async () => {
    const store = new ElicitationStore();
    const first = store.ask(ask('first'), new AbortController().signal);
    const second = store.ask(ask('second'), new AbortController().signal);
    const openedFirst = store.getSerial();
    store.answer({ action: 'accept', content: { first: 'typed' } });
    await first;
    expect(store.getSerial()).toBeGreaterThan(openedFirst);
    store.answer({ action: 'decline' });
    await second;
  });

  it('settles a question once: a second answer is inert', async () => {
    const store = new ElicitationStore();
    const pending = store.ask(ask(), new AbortController().signal);
    store.answer({ action: 'decline' });
    store.answer({ action: 'accept', content: {} });
    await expect(pending).resolves.toMatchObject({ action: 'decline' });
    expect(store.snapshot()).toBeUndefined();
  });
});
