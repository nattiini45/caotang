/**
 * The Trace tab (agent-harness §5.2), beside Activity in the left rail: what each agent turn sent, got back, ran and spent, from the
 * tab's own memory. A turn is a timeline: one row per model call (expandable to the messages it was sent, the reply, the reasoning
 * and the tool calls it asked for), one per tool call with its risk and outcome, and the card decisions between them.
 *
 * Every text on this panel is rendered as text, never as markup: a prompt, a reply or a tool result is whatever the model or the
 * manuscript said. The trace is kept in memory only, so the panel says so, and the only way out is Export trace.
 */
/* lingui-set comment="The trace panel's rows. Interpolated values: millis, startMs and durationMs are times; chars, cutChars, replyCut, paramsCut and resultCut are character counts; inTokens, outTokens, estimated, calls and tokenCount are token and call counts; messagesSent, toolsDeclared, tools, sent and attempts describe what was sent; records is a record count; statusNote is a run's status; callId is a tool call id." */

import { plural, t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';

import { TRACE_REVIEWS, type SourcedRule, type TraceTurn } from '@caotang/harness';

import { downloadBytes } from '../app/download.js';
import type { ProjectSession } from '../app/session.js';
import type { AppServices } from '../app/services.js';
import { barSentence, turnTimeline, type TraceCallRow, type TraceMessageView, type TraceRow, type TraceTimeline, type TraceToolRow } from '../app/trace-model.js';
import { traceFileName } from '../app/trace-store.js';
import { estimate, runReplay } from '../app/replay-run.js';
import { draftRows, estimateLine, headlineOf, stepLine, stopText, targetOf, tokensLine } from '../app/replay-model.js';
import { ReplayDialog } from './ReplayDialog.js';
import { EmptyState, More, formatCount, useReport } from './shared.js';
import { PanelGlyph as Icon } from './panel-glyph.js';

/** The sentence the export dialog carries: what the file holds, and how far its scrubbing goes. */
export function exportWarning(): string {
  return t`The file contains the prompts and the manuscript text that were sent to the model, and keys are scrubbed on a best-effort basis, so read it before you share it.`;
}

/** A native disclosure whose body is built only while it is open, so a closed prompt of 60 KB costs nothing. */
function Disclosure({ summary, children, open = false, className }: { summary: ReactNode; children: ReactNode; open?: boolean; className?: string }): ReactNode {
  const [shown, setShown] = useState(open);
  return (
    <details className={className} open={shown} onToggle={(event) => setShown(event.currentTarget.open)}>
      <summary>{summary}</summary>
      {shown ? children : null}
    </details>
  );
}

/** The waterfall bar of a row: its place in the turn drawn on a track, with the same thing said in words. */
function Bar({ startMs, durationMs, spanMs }: { startMs: number; durationMs: number | undefined; spanMs: number }): ReactNode {
  const left = Math.min(100, Math.max(0, (startMs / spanMs) * 100));
  const width = Math.min(100 - left, Math.max(1.5, ((durationMs ?? spanMs - startMs) / spanMs) * 100));
  return (
    <>
      <span className="trace-track" aria-hidden="true">
        <span className="trace-bar" style={{ insetInlineStart: `${left}%`, width: `${width}%` }} />
      </span>
      <span className="visually-hidden">{barSentence(startMs, durationMs)}</span>
    </>
  );
}

function ms(value: number | undefined): string {
  if (value === undefined) return '…';
  const millis = formatCount(value);
  return t`${millis} ms`;
}

function MessageView({ message }: { message: TraceMessageView }): ReactNode {
  useLingui();
  const chars = message.chars;
  const cutChars = message.cut === undefined ? '' : formatCount(message.cut);
  return (
    <Disclosure
      className="trace-message"
      // The system prompt is the longest and the same on every call, so it starts closed.
      open={message.role !== 'system'}
      summary={
        <>
          <span className="trace-role">{message.role}</span> <span className="trace-faint">{plural(chars, { one: '# character', other: '# characters' })}</span>
        </>
      }
    >
      <pre className="trace-text">{message.text}</pre>
      {message.calls.map((call, index) => (
        <pre key={index} className="trace-text">
          {call}
        </pre>
      ))}
      {message.cut === undefined ? null : <p className="trace-faint">{t`${cutChars} characters of this message were cut to keep the record small.`}</p>}
    </Disclosure>
  );
}

function CallRow({ row, spanMs }: { row: TraceCallRow; spanMs: number }): ReactNode {
  useLingui();
  const inTokens = formatCount(row.promptTokens ?? 0);
  const outTokens = formatCount(row.completionTokens ?? 0);
  const estimated = row.usageSource === 'estimate' ? t` (estimated)` : '';
  const tokens = row.promptTokens === undefined ? null : t`${inTokens} in, ${outTokens} out${estimated}`;
  const messagesSent = plural({ count: row.messages.length }, { one: '# message', other: '# messages' });
  const toolsDeclared = plural({ count: row.tools.length }, { one: '# tool declared', other: '# tools declared' });
  const tools = row.tools.length === 0 ? '' : t`, ${toolsDeclared}`;
  const sent = t`Sent: ${messagesSent}${tools}`;
  const attempts = row.tries.map((entry) => `${entry.attempt + 1} ${entry.outcome}${entry.status === undefined ? '' : ` (${entry.status})`}`).join(', ');
  const replyCut = formatCount(row.cut ?? 0);
  return (
    <li className="trace-row is-call" data-testid="trace-call">
      <Disclosure
        summary={
          <>
            <span className="trace-title">
              Model call{row.callIndex === undefined ? '' : ` ${row.callIndex}`}
              {row.agentPath === undefined ? '' : ` · ${row.agentPath}`}
            </span>
            <span className="trace-facts">
              {row.model}
              {row.role === undefined ? '' : ` · ${row.role}`} · {ms(row.durationMs)}
              {row.firstTokenMs === undefined ? '' : ` · first token ${ms(row.firstTokenMs)}`}
              {tokens === null ? '' : ` · ${tokens}`}
              {row.finishReason === undefined ? '' : ` · ${row.finishReason}`}
              {row.attempts !== undefined && row.attempts > 1 ? ` · ${row.attempts} attempts` : ''}
            </span>
            <Bar startMs={row.startMs} durationMs={row.durationMs} spanMs={spanMs} />
          </>
        }
      >
        <div className="trace-detail">
          {row.note === undefined ? null : <p className="trace-faint">{row.note}</p>}
          <h4>{sent}</h4>
          {row.messages.map((message) => (
            <MessageView key={message.id} message={message} />
          ))}
          {row.tries.length > 1 ? (
            <p className="trace-faint">
              <Trans>Attempts: {attempts}</Trans>
            </p>
          ) : null}
          <h4><Trans>Reply</Trans></h4>
          {row.error === undefined ? null : <div className="trace-error" data-panel-state="error"><Icon name="error" label={t`Model call failed`} /><p>{row.error}</p><p><Trans>Open the agent to check the request before trying again.</Trans></p></div>}
          {row.reply === undefined ? <p className="trace-faint"><Trans>No reply recorded yet.</Trans></p> : <pre className="trace-text">{row.reply === '' ? t`(no text)` : row.reply}</pre>}
          {row.replyCalls.map((call, index) => (
            <pre key={index} className="trace-text">
              {t`asked for ${call}`}
            </pre>
          ))}
          {row.reasoning === undefined ? null : (
            <Disclosure className="trace-message" summary={t`Reasoning`}>
              <pre className="trace-text">{row.reasoning}</pre>
            </Disclosure>
          )}
          {row.cut === undefined ? null : <p className="trace-faint">{t`${replyCut} characters of this reply were cut to keep the record small.`}</p>}
        </div>
      </Disclosure>
    </li>
  );
}

function ToolRowView({ row, spanMs }: { row: TraceToolRow; spanMs: number }): ReactNode {
  useLingui();
  const paramsCut = formatCount(row.paramsCut ?? 0);
  const resultCut = formatCount(row.cut ?? 0);
  return (
    <li className="trace-row is-tool" data-testid="trace-tool">
      <Disclosure
        summary={
          <>
            <span className="trace-title">{row.tool}</span>
            <span className="trace-facts">
              <span className={`badge is-risk-${row.risk}`}>{row.risk}</span> {row.outcome ?? t`running`}
              {row.code === undefined ? '' : ` (${row.code})`} · {ms(row.durationMs)}
              {row.agentPath === undefined ? '' : ` · ${row.agentPath}`}
            </span>
            <Bar startMs={row.startMs} durationMs={row.durationMs} spanMs={spanMs} />
          </>
        }
      >
        <div className="trace-detail">
          <h4><Trans>Parameters</Trans></h4>
          <pre className="trace-text">{row.params}</pre>
          {row.paramsCut === undefined ? null : <p className="trace-faint">{t`${paramsCut} characters of these parameters were cut to keep the record small.`}</p>}
          <h4><Trans>Result handed back to the model</Trans></h4>
          {row.result === undefined ? <p className="trace-faint"><Trans>None recorded.</Trans></p> : <pre className="trace-text">{row.result}</pre>}
          {row.cut === undefined ? null : <p className="trace-faint">{t`${resultCut} characters of this result were cut to keep the record small.`}</p>}
        </div>
      </Disclosure>
    </li>
  );
}

function Rows({ rows, spanMs }: { rows: readonly TraceRow[]; spanMs: number }): ReactNode {
  return (
    <ol className="trace-rows">
      {rows.map((row) =>
        row.kind === 'call' ? (
          <CallRow key={row.key} row={row} spanMs={spanMs} />
        ) : row.kind === 'tool' ? (
          <ToolRowView key={row.key} row={row} spanMs={spanMs} />
        ) : row.kind === 'rule.approved' ? (
          <li key={row.key} className="trace-row" data-testid="trace-rule-approved">
            <Disclosure summary={<span className="trace-note-row">{row.text}</span>}>
              <div className="trace-detail">
                <p><Trans comment="callId is the tool call identifier from the audit log.">Tool call: {{ callId: row.callId }}</Trans></p>
                <pre className="trace-text">{row.rule}</pre>
              </div>
            </Disclosure>
          </li>
        ) : (
          <li key={row.key} className={`trace-row is-${row.kind}`}>
            <span className="trace-note-row">{row.text}</span>
          </li>
        ),
      )}
    </ol>
  );
}

const turnName = (turn: TraceTurn): string => (turn.turnId === TRACE_REVIEWS ? t`Reviews` : turn.intent === '' ? turn.turnId : turn.intent);

/** A turn of the trace: its head always, and its timeline while it is open (only one turn is built at a time). */
function TurnBlock({ turn, timeline, onToggle, onReplay }: { turn: TraceTurn; timeline: TraceTimeline | null; onToggle: () => void; onReplay?: (button: HTMLButtonElement) => void }): ReactNode {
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

/** What the export dialog was asked to export: the selected turn, or everything the tab holds. */
type Scope = 'turn' | 'all';

function ExportDialog({
  open,
  turnLabel,
  onCancel,
  onExport,
}: {
  open: boolean;
  /** The turn "this turn" means, or `null` when none is selected. */
  turnLabel: string | null;
  onCancel: () => void;
  onExport: (scope: Scope, omitText: boolean) => void;
}): ReactNode {
  useLingui();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [scope, setScope] = useState<Scope>('turn');
  const [omit, setOmit] = useState(false);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  const chosen: Scope = turnLabel === null ? 'all' : scope;
  return (
    <dialog
      ref={ref}
      className="confirm"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
    >
      <form method="dialog" className="confirm-body" onSubmit={(event) => event.preventDefault()}>
        <h2 id={titleId}><Trans>Export trace</Trans></h2>
        <div className="confirm-text">
          <p>{exportWarning()}</p>
        </div>
        <fieldset className="trace-scope">
          <legend><Trans>What to export</Trans></legend>
          <label className="check">
            <input type="radio" name="trace-scope" checked={chosen === 'turn'} disabled={turnLabel === null} onChange={() => setScope('turn')} />
            {turnLabel === null ? t`This turn` : t`This turn: ${turnLabel}`}
          </label>
          <label className="check">
            <input type="radio" name="trace-scope" checked={chosen === 'all'} onChange={() => setScope('all')} />
            <Trans>All turns in this tab</Trans>
          </label>
        </fieldset>
        <label className="check">
          <input type="checkbox" checked={omit} onChange={(event) => setOmit(event.target.checked)} />
          <Trans>Leave out manuscript text</Trans>
        </label>
        <p className="trace-faint">
          <Trans>With this on, every prompt, reply, parameter and result is replaced by its length. Timing, tool names, outcomes and token counts stay.</Trans>
        </p>
        <div className="confirm-actions">
          <button type="button" className="button" autoFocus onClick={onCancel}>
            <Trans>Cancel</Trans>
          </button>
          <button type="button" className="button is-primary" onClick={() => onExport(chosen, omit)}>
            <Trans>Export</Trans>
          </button>
        </div>
      </form>
    </dialog>
  );
}

export function TracePanel({ services, session, projectName }: { services: AppServices; session: ProjectSession; projectName: string }): ReactNode {
  useLingui();
  const { trace } = services.providers;
  const version = useSyncExternalStore(trace.subscribe, trace.snapshot);
  const settings = useSyncExternalStore(services.settings.subscribe, services.settings.current);
  const report = useReport();
  const kept = settings.agent.keepTraces;
  // `undefined` is the writer's silence: the newest turn is open. `null` is every turn closed.
  const [opened, setOpened] = useState<string | null | undefined>(undefined);
  const [exporting, setExporting] = useState(false);
  // The turn the Replay… dialog is open on (null when it is closed), and what the app's services hold for it.
  const [replaying, setReplaying] = useState<TraceTurn | null>(null);
  /**
   * The Replay… button that opened the dialog, so focus goes back to that turn's own button. A ref on the button itself is
   * shared by every turn (each render hands the last one the ref), which points back at the wrong turn's button.
   */
  const replayButton = useRef<HTMLButtonElement | null>(null);

  const turns = trace.store.turns();
  // Newest first, with the reviews group (always last in the store) at the bottom.
  const ordered = useMemo(() => {
    const own = turns.filter((turn) => turn.turnId !== TRACE_REVIEWS).reverse();
    return [...own, ...turns.filter((turn) => turn.turnId === TRACE_REVIEWS)];
    // `version` changes when the store does; `turns` is read from the store above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version]);
  const current = opened === undefined ? (ordered[0]?.turnId ?? null) : ordered.some((turn) => turn.turnId === opened) ? opened : null;

  const timeline = useMemo(
    () => (current === null ? null : turnTimeline(trace.store, current)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [version, current],
  );

  const doExport = (scope: Scope, omitText: boolean): void => {
    trace.setProject(projectName);
    const turnId = scope === 'turn' ? (current ?? undefined) : undefined;
    const text = trace.export({ ...(turnId === undefined ? {} : { turnId }), omitText });
    const name = traceFileName(projectName, turnId);
    downloadBytes(new TextEncoder().encode(text), name, 'application/x-ndjson');
    setExporting(false);
    report({ text: t`Exported the trace as ${name}.`, tone: 'info' });
  };

  const currentTurn = ordered.find((turn) => turn.turnId === current);
  const turnLabel = currentTurn === undefined ? null : turnName(currentTurn);

  // The profiles a replay may be sent to, and the project's rules, read when the dialog asks: a change in Settings applies to the next
  // replay without the dialog being rebuilt.
  // Read on every render, which the trace's own subscription drives: a profile saved in Settings is offered the next time this redraws.
  const profiles = services.providers.profiles.list();
  const rules = (): { rules: readonly SourcedRule[] } => ({ rules: session.rulesNow() });
  const hasSnapshot = replaying !== null && trace.snapshots.has(replaying.turnId);
  const hasCall = replaying !== null && trace.store.records(replaying.turnId).some((record) => record.kind === 'model.request');
  // A replay is held to the writer's own model-call limit, as any turn is, and the estimate is bounded by the same number (§8.1).
  const maxModelCalls = settings.agent.budget.maxModelCalls;

  return (
    <div className="trace" data-testid="trace-panel">
      <div className="trace-toolbar">
        <label className="check">
          <input type="checkbox" role="switch" className="k-switch" checked={kept} data-testid="trace-keep" onChange={(event) => void services.settings.update({ agent: { keepTraces: event.target.checked } })} />
          <Trans>Keep agent traces for this tab</Trans>
        </label>
        <div className="trace-actions">
          <button type="button" className="button is-quiet" disabled={ordered.length === 0} onClick={() => setExporting(true)}>
            <Trans>Export trace…</Trans>
          </button>
          <button type="button" className="button is-quiet" disabled={ordered.length === 0} onClick={() => trace.clear()}>
            <Trans>Clear trace</Trans>
          </button>
        </div>
      </div>
      <More summary={t`Kept in this tab only`} className="trace-help">
        <p className="trace-faint">
          <Trans>The trace holds the prompts and manuscript text sent to the model. It stays in this tab’s memory: a reload or closing the tab loses it, and nothing is saved or sent anywhere unless you export it.</Trans>
        </p>
      </More>

      {!kept ? (
        <EmptyState title={t`Traces are off`} state="off" glyph={<Icon name="trace" label={t`Recording is off`} />}>
          <Trans>Turn on “Keep agent traces for this tab” to see what each turn sent and got back. Nothing is recorded while it is off.</Trans>
        </EmptyState>
      ) : ordered.length === 0 ? (
        <EmptyState title={t`No turns traced yet`} glyph={<Icon name="trace" label={t`No recorded turns`} />}>
          <Trans>Each agent turn appears here with its prompts, replies, tool calls and timings. Next step: send the agent a request.</Trans>
        </EmptyState>
      ) : (
        <ol className="trace-turns" aria-label={t`Traced turns`}>
          {ordered.map((turn) => (
            <TurnBlock
              key={turn.turnId}
              turn={turn}
              timeline={turn.turnId === current ? timeline : null}
              onToggle={() => setOpened(turn.turnId === current ? null : turn.turnId)}
              // The reviews group holds the calls made outside a turn, which is not a turn to replay (§8.1).
              {...(turn.turnId === TRACE_REVIEWS
                ? {}
                : {
                    onReplay: (button: HTMLButtonElement) => {
                      replayButton.current = button;
                      setReplaying(turn);
                    },
                  })}
            />
          ))}
        </ol>
      )}

      <ExportDialog open={exporting} turnLabel={turnLabel} onCancel={() => setExporting(false)} onExport={doExport} />
      <ReplayDialog
        turn={replaying === null ? null : { turnId: replaying.turnId, intent: turnName(replaying) }}
        profiles={profiles}
        hasSnapshot={hasSnapshot}
        hasCall={hasCall}
        onEstimate={(mode, destination) =>
          estimateLine(
            estimate({
              store: trace.store,
              turnId: replaying?.turnId ?? '',
              mode,
              ...(destination === undefined ? {} : { target: targetOf(destination) }),
              gateway: services.providers.gateway,
              ...(maxModelCalls === undefined ? {} : { maxModelCalls }),
            }),
          )
        }
        onRun={async (mode, destination) => {
          const turnId = replaying?.turnId ?? '';
          const result = await runReplay({
            store: trace.store,
            turnId,
            mode,
            ...(destination === undefined ? {} : { target: targetOf(destination) }),
            ...(trace.snapshots.of(turnId) === undefined ? {} : { snapshot: trace.snapshots.of(turnId) }),
            current: session.state,
            gateway: services.providers.gateway,
            rules,
            ...(maxModelCalls === undefined ? {} : { maxModelCalls }),
            clock: () => services.providers.now(),
          });
          return {
            mode: result.mode,
            headline: headlineOf(result),
            steps: result.steps.filter((step) => step.changedParams.length > 0 || step.original === undefined || step.replay === undefined).map(stepLine),
            drafts: draftRows(result.drafts),
            tokens: tokensLine(result.usage),
            ...(result.stoppedAt === undefined ? {} : { stopped: stopText(result.stoppedAt) }),
          };
        }}
        onClose={() => setReplaying(null)}
        finalFocus={() => replayButton.current}
      />
    </div>
  );
}
