/** compaction — compacting older conversation turns into the session summary. Linked onto the loop context by `loop.ts`. */

import { memoryReadable, type SessionSummary } from '@caotang/context';
import { estimateTokens, type ChatMessage } from '@caotang/gateway';
import { canonicalJson, isRecord } from '../../util.js';
import { type CompactionActivity } from '../events.js';
import { complete, type Completion } from '../drafting.js';
import { compactionSystem, COMPACTION_SECTIONS } from '../protocol.js';
import { envelopeJson } from '../../envelope-json.js';
import { spotlight } from '../untrusted.js';
import type { Turn } from './types.js';
import { checkStop, BudgetExceeded } from './stop.js';
import type { LoopContext } from './context.js';
export interface CompactionApi {
  compactConversation(turn: Turn, origin: SessionSummary['origin'], focus?: string): Promise<void>;
}

export function createCompaction(ctx: LoopContext): CompactionApi {
  const { compaction, emit, gateway, harness, modelCall, now, options, recentTurns, syncRun } = ctx;

  async function compactConversation(turn: Turn, origin: SessionSummary['origin'], focus?: string): Promise<void> {
    const readable = turn.priorTurns.filter((entry) => entry.hidden !== true && entry.rewound !== true);
    const previous = ctx.sessionSummary;
    const priorCount = previous?.covers.turns ?? 0;
    const older = readable.slice(priorCount, Math.max(priorCount, readable.length - compaction.keepTurns));
    if (older.length === 0 && previous === undefined) return;
    const readPolicy = harness.readPolicy();
    if ((previous !== undefined && !memoryReadable(previous, readPolicy)) || older.some((entry) => !memoryReadable(entry, readPolicy))) throw new BudgetExceeded({
      code: 'needs_input', reason: 'The read boundary changed, so earlier outcomes cannot be sent for compaction. No summary request was sent.',
      options: ['Start a new session', 'Review the read rules in Settings'],
    });
    const fields = Object.entries(COMPACTION_SECTIONS);
    const external = previous?.external === true || older.some((entry) => entry.external === true);
    const messages: ChatMessage[] = [
      { role: 'system', content: compactionSystem(compaction.summaryTokens) },
      { role: 'user', content: `${focus === undefined ? '' : `Writer's focus for this compaction: ${focus}\n\n`}${spotlight(envelopeJson({ previousSummary: previous?.text ?? null, turns: older.map(({ readPolicy: _policy, ...entry }) => entry) }), { kind: 'session-summary', external }, turn.nonce)}` },
    ];
    const before = gateway.ledger.turnTotals(turn.id);
    const beforeRows = gateway.ledger.turnRowsOf(turn.id).map((row) => ({ ...row }));
    const beforeCalls = turn.modelCalls;
    const covers = { from: previous?.covers.from ?? older[0]!.turnId, to: older.at(-1)?.turnId ?? previous!.covers.to, turns: priorCount + older.length };
    let status: CompactionActivity['status'] = 'failed';
    try {
      await syncRun(turn, 1);
      let reply: Completion;
      try {
        reply = await complete({ ...modelCall(turn, { role: 'background', plan: 'compaction', delta: () => undefined, step: 'summarize' }), maxOutputTokens: compaction.summaryTokens }, messages, {
          jsonSchemaHint: { type: 'object', properties: Object.fromEntries(fields.map(([key]) => [key, { type: 'string' }])), required: fields.map(([key]) => key), additionalProperties: false },
        });
      } finally { await syncRun(turn, 0); }
      checkStop(turn);
      const current = recentTurns().filter((entry) => entry.hidden !== true && entry.rewound !== true).slice(0, covers.turns);
      if (ctx.sessionSummary !== previous || harness.readPolicy() !== readPolicy || canonicalJson(current) !== canonicalJson(readable.slice(0, covers.turns))) throw new BudgetExceeded({
        code: 'needs_input', reason: 'The conversation changed while compaction was running. That summary was not installed.', options: ['Review the conversation, then Compact again'],
      });
      let parsed: unknown;
      try { parsed = JSON.parse(reply.text); } catch { parsed = undefined; }
      if (reply.cut || !isRecord(parsed) || fields.some(([key]) => typeof parsed[key] !== 'string')) {
        throw new BudgetExceeded({ code: 'needs_input', reason: 'The compaction reply did not contain four complete summary sections. The earlier summary was kept.', options: ['Try Compact again', 'Choose another Background model'] });
      }
      const text = fields.map(([key, heading]) => `## ${heading}\n${parsed[key] as string}`).join('\n\n');
      if (estimateTokens(text) > compaction.summaryTokens) throw new BudgetExceeded({ code: 'needs_input', reason: `The summary exceeded its ${compaction.summaryTokens}-token estimate. The earlier summary was kept.`, options: ['Try Compact with a narrower focus', 'Raise the summary budget'] });
      ctx.sessionSummary = {
        version: 1, covers, text, origin, external, ...(focus === undefined ? {} : { focus }), ...(readPolicy === undefined ? {} : { readPolicy }),
      };
      status = 'replied';
      const after = gateway.ledger.turnTotals(turn.id);
      emit({ type: 'session.compacted', turnId: turn.id, summary: ctx.sessionSummary, tokens: { promptTokens: after.promptTokens - before.promptTokens, completionTokens: after.completionTokens - before.completionTokens } });
    } finally {
      if (turn.modelCalls > beforeCalls) {
        const usage = gateway.ledger.turnRowsOf(turn.id).flatMap((after) => {
          const prior = beforeRows.find((row) => row.profileId === after.profileId && row.model === after.model && row.role === after.role && row.agentPath === after.agentPath);
          if (after.requests === (prior?.requests ?? 0)) return [];
          const row = { ...after };
          for (const key of ['promptTokens', 'completionTokens', 'requests', 'cachedPromptTokens', 'cacheWritePromptTokens', 'reasoningTokens', 'estimatedRequests', 'unpricedRequests', 'providerCostRequests'] as const) row[key] -= prior?.[key] ?? 0;
          if (row.costUsd !== undefined) row.costUsd -= prior?.costUsd ?? 0;
          return [row];
        });
        const activity: CompactionActivity = { at: now(), origin, role: options.role ?? 'chat', status: turn.signal?.aborted === true ? 'cancelled' : status, covers, usage };
        turn.compactions.push(activity);
        emit({ type: 'session.compaction', turnId: turn.id, activity });
      }
    }
  }

  return { compactConversation };
}
