/**
 * One turn of the Trace tab: its head always, and its timeline while it is open (only one turn is built
 * at a time). `turnName` is the turn's label, shared with the Trace tab's export dialog. Composed by
 * `components/TracePanel.tsx`.
 */
/* lingui-set comment="The trace panel's rows. Interpolated values: millis, startMs and durationMs are times; chars, cutChars, replyCut, paramsCut and resultCut are character counts; inTokens, outTokens, estimated, calls and tokenCount are token and call counts; messagesSent, toolsDeclared, tools, sent and attempts describe what was sent; records is a record count; statusNote is a run's status; callId is a tool call id." */

import { plural, t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { useId, type ReactNode } from 'react';

import { TRACE_REVIEWS, type TraceTurn } from '@caotang/harness';

import type { TraceTimeline } from '../../app/trace-model.js';
import { Rows } from './rows.js';

export const turnName = (turn: TraceTurn): string => (turn.turnId === TRACE_REVIEWS ? t`Reviews` : turn.intent === '' ? turn.turnId : turn.intent);

/** A turn of the trace: its head always, and its timeline while it is open (only one turn is built at a time). */
export function TurnBlock({ turn, timeline, onToggle, onReplay }: { turn: TraceTurn; timeline: TraceTimeline | null; onToggle: () => void; onReplay?: (button: HTMLButtonElement) => void }): ReactNode {
  useLingui();
  const bodyId = useId();
  const open = timeline !== null;
  const records = turn.records;
  const calls = timeline === null ? 0 : plural({ calls: timeline.calls }, { one: '# model call', other: '# model calls' });
  const tokenCount = timeline === null ? 0 : plural({ tokens: timeline.promptTokens + timeline.completionTokens }, { one: '# token', other: '# tokens' });
  const statusNote = timeline?.status === undefined ? '' : ` · ${timeline.status}`;
  return (
    <li className="trace-turn" data-testid="trace-turn">
      <button type="button" className="trace-turn-head" aria-expanded={open} aria-controls={bodyId} onClick={onToggle}>
        <span className="trace-title">{turnName(turn)}</span>
        <span className="trace-facts">
          {turn.turnId === TRACE_REVIEWS ? t`calls made outside a turn · ` : ''}
          {timeline === null
            ? plural(records, { one: '# record', other: '# records' })
            : t`${calls} · ${tokenCount}${statusNote}`}
        </span>
      </button>
      <div id={bodyId} hidden={!open}>
        {timeline === null ? null : <Rows rows={timeline.rows} spanMs={timeline.spanMs} />}
        {onReplay === undefined ? null : (
          <div className="trace-turn-actions">
            <button type="button" className="button is-quiet" onClick={(event) => onReplay(event.currentTarget)} data-testid="trace-replay">
              <Trans>Replay…</Trans>
            </button>
          </div>
        )}
      </div>
    </li>
  );
}
