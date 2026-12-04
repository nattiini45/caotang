import { describe, expect, it } from 'vitest';

import { TabTrace } from '../src/app/trace-store.js';

const gateway = { setObserver: () => undefined };
const machine = (turnId: string) => ({ kind: 'machine', turnId, machine: 'agent.controller', from: 'running', event: 'finish', to: 'idle', at: 2 }) as const;

describe('the tab trace keeps only turns that started while it was on (#1032)', () => {
  it('drops the late records of a turn that started while recording was off', () => {
    const trace = new TabTrace(gateway);
    trace.keep(true);
    trace.keep(false);
    // The turn starts now, unseen; its last controller row arrives after the switch comes back on.
    trace.keep(true);
    trace.sink()?.write(machine('s.turn-2'));
    expect(trace.store.turns()).toEqual([]);
  });

  it('keeps every record of a turn whose start it recorded, and records outside a turn', () => {
    const trace = new TabTrace(gateway);
    trace.keep(true);
    const sink = trace.sink();
    sink?.write({ kind: 'turn.start', turnId: 's.turn-1', intent: 'Check continuity.', at: 1 });
    sink?.write(machine('s.turn-1'));
    expect(trace.store.turns().map((turn) => [turn.turnId, turn.records])).toEqual([['s.turn-1', 2]]);
  });

  it('forgets a recorded start when recording is switched off, so the turn does not resume after it comes back on', () => {
    const trace = new TabTrace(gateway);
    trace.keep(true);
    trace.sink()?.write({ kind: 'turn.start', turnId: 's.turn-1', intent: 'Check continuity.', at: 1 });
    trace.keep(false);
    trace.keep(true);
    trace.sink()?.write(machine('s.turn-1'));
    expect(trace.store.turns()).toEqual([]);
  });
});
