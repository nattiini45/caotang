/**
 * The Trace tab (agent-harness §5.2), beside Activity in the left rail: what each agent turn sent, got back, ran and spent, from the
 * tab's own memory. A turn is a timeline: one row per model call (expandable to the messages it was sent, the reply, the reasoning
 * and the tool calls it asked for), one per tool call with its risk and outcome, and the card decisions between them.
 *
 * This file composes the tab: the keep switch and actions, the empty states, the ordered turns and the dialogs. The rows live in
 * `trace/rows.tsx`, a turn in `trace/turn-block.tsx`, and the export dialog with its warning in `trace/export-dialog.tsx`.
 *
 * Every text on this panel is rendered as text, never as markup: a prompt, a reply or a tool result is whatever the model or the
 * manuscript said. The trace is kept in memory only, so the panel says so, and the only way out is Export trace.
 */
/* lingui-set comment="The trace panel's rows. Interpolated values: millis, startMs and durationMs are times; chars, cutChars, replyCut, paramsCut and resultCut are character counts; inTokens, outTokens, estimated, calls and tokenCount are token and call counts; messagesSent, toolsDeclared, tools, sent and attempts describe what was sent; records is a record count; statusNote is a run's status; callId is a tool call id." */

import { t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';

import { TRACE_REVIEWS, type SourcedRule, type TraceTurn } from '@caotang/harness';

import { fileNotSaved } from '../app/bundle-save.js';
import { saveDownloadedFile } from '../app/native-save.js';
import type { ProjectSession } from '../app/session.js';
import type { AppServices } from '../app/services.js';
import { turnTimeline } from '../app/trace-model.js';
import { traceFileName } from '../app/trace-store.js';
import { estimate, runReplay } from '../app/replay-run.js';
import { draftRows, estimateLine, headlineOf, stepLine, stopText, targetOf, tokensLine } from '../app/replay-model.js';
import { ReplayDialog } from './ReplayDialog.js';
import { EmptyState, More, useReport } from './shared.js';
import { PanelGlyph as Icon } from './panel-glyph.js';
import { TraceExportDialog, type TraceExportScope } from './trace/export-dialog.js';
import { TurnBlock, turnName } from './trace/turn-block.js';

export { exportWarning } from './trace/export-dialog.js';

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

  const doExport = (scope: TraceExportScope, omitText: boolean): void => {
    trace.setProject(projectName);
    const turnId = scope === 'turn' ? (current ?? undefined) : undefined;
    const text = trace.export({ ...(turnId === undefined ? {} : { turnId }), omitText });
    const name = traceFileName(projectName, turnId);
    void (async () => {
      try {
        // A host with no download asks for its own Save dialog (mobile.md §6.2), so the sentence waits for the answer.
        const notSaved = fileNotSaved(await saveDownloadedFile(new TextEncoder().encode(text), name, 'application/x-ndjson'));
        report(notSaved ?? { text: t`Exported the trace as ${name}.`, tone: 'info' });
      } catch {
        // A save that fails outright must not leave the dialog open with its button dead.
        const notSaved = fileNotSaved('unavailable');
        if (notSaved !== null) report(notSaved);
      } finally {
        setExporting(false);
      }
    })();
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

      <TraceExportDialog open={exporting} turnLabel={turnLabel} onCancel={() => setExporting(false)} onExport={doExport} />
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
