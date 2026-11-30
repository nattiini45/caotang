/**
 * A call that ended while it waited for admission (provider-gateway §4) becomes one metadata-only `model.queued` record
 * (agent-harness §5.2): no request, no message and no response share its call id.
 */

import { describe, expect, it } from 'vitest';
import { parseTrace, traceGateway, createTraceStore, type TraceInput } from '../../src/index.js';

describe('a queued call in the trace', () => {
  it('writes one model.queued record from the gateway event, and the export reads it back', () => {
    const written: TraceInput[] = [];
    const observe = traceGateway({ write: (record) => { written.push(record); } });
    observe({ type: 'queued', id: 4, profileId: 'prv_1', model: 'model-x', role: 'chat', turnId: 't.turn-1', callIndex: 3, outcome: 'abandoned', waitedMs: 120, at: 50 });
    expect(written).toEqual([{
      kind: 'model.queued', at: 50, callId: 4, turnId: 't.turn-1', callIndex: 3, profileId: 'prv_1', 'gen_ai.request.model': 'model-x', role: 'chat', outcome: 'abandoned', waitedMs: 120,
    }]);
    observe({ type: 'response', id: 4, finishReason: 'error', content: '', reasoningText: '', usage: { promptTokens: 0, completionTokens: 0 }, usageSource: 'estimate', attempts: 0, at: 51 });
    expect(written).toHaveLength(1);

    const store = createTraceStore({ sessionId: 'test' });
    for (const record of written) store.write(record);
    const parsed = parseTrace(store.toJsonl());
    if (!parsed.ok) throw new Error(parsed.error);
    expect(parsed.value.filter((record) => record.kind === 'model.queued')).toMatchObject([{ callId: 4, outcome: 'abandoned', waitedMs: 120 }]);
  });
});
