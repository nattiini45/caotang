/**
 * One turn of the agent panel (agent-harness §8): its head with mode, phase and actions, its intent,
 * streaming text, thinking, status cards, review, plan or confirm card, ask-back, findings, checkpoint
 * and report. The review component is loaded lazily when a turn has suggestions pending. Composed by
 * `components/AgentPanel.tsx`, which passes its handlers through the turn list.
 */
/* lingui-set comment="Agent panel copy. Interpolated values: message and restored are restore outcome sentences, step is a step or tool name, name is a context label or tool name, id is a context ref id." */

import { lazy, Suspense, useState, type ReactNode } from 'react';
import { plural, t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { isolate } from '@caotang/i18n';
import type { Decision } from '@caotang/harness';
import { readSourceFile, type ProjectState } from '@caotang/store';
import { joined as joinedProjectionLines, sourceProjectionArtifactPath, validProjection } from '@caotang/sources';
import { isSettled, phaseLabel, savesAsMacro, type TurnView } from '../../app/agent-model.js';
import type { AgentSnapshot } from '../../app/agent.js';
import type { ProjectSession } from '../../app/session.js';
import { PlanCard, planHeading, type TranscriptionRouteChoice } from '../PlanCard.js';
import { SaveAsMacro } from '../SaveAsMacro.js';
import { TurnMenu } from '../TurnMenu.js';
import { SaveCommand } from '../SaveCommand.js';
import { TaskChecklist } from '../TaskChecklist.js';
import { CitationEvidencePicker } from '../CitationEvidencePicker.js';
import type { ReportCitation } from '../cited-answer.js';
import { useCitationStatuses, type CitationDisplay } from '../citation-status.js';
import { occurrencesInProjection, type EvidenceOccurrence } from '../citation-evidence.js';
import { UserText } from '../../i18n/UserText.js';
import { MODE_LABELS } from './mode-labels.js';
import { AskBackCard, type WindowRecovery } from './ask-back.js';
import { StatusCards } from './status-cards.js';
import { CheckpointRow, FindingsList, HeldPlan, ReportLine } from './turn-summary.js';
import { SaveAnswerRecord } from './save-answer-record.js';

/** Fetched when a turn has suggestions pending, which only an editor in review mode makes. */
const TurnReview = lazy(() => import('../TurnReview.js').then((module) => ({ default: module.TurnReview })));

/**
 * The turns in panel order, as runs: consecutive rewound turns share one collapsed block, and the others stand alone. The order is
 * the order the turns happened in, so a turn the writer sent after a rewind comes after the rewound block.
 */
export function runsOf(turns: readonly TurnView[]): readonly { readonly rewound: boolean; readonly turns: readonly TurnView[] }[] {
  const runs: { rewound: boolean; turns: TurnView[] }[] = [];
  for (const turn of turns) {
    const last = runs[runs.length - 1];
    if (turn.rewound && last?.rewound === true) last.turns.push(turn);
    else runs.push({ rewound: turn.rewound, turns: [turn] });
  }
  return runs;
}

/** An intent short enough to name a button for a screen reader. */
function clipIntent(intent: string): string {
  return intent.length <= 60 ? intent : `${intent.slice(0, 59)}…`;
}

export function TurnBlock({
  turn,
  snapshot,
  project,
  session,
  transcriptionRoutes,
  pictureNames,
  stands,
  canRewind,
  onFork,
  restorable,
  onDecide,
  onReviewedInDialog,
  onRestore,
  onRestoreStep,
  onRewind,
  onRunHeld,
  onResolveReview,
  windowRecovery,
  onOpenCitation,
  onOpenRecord,
}: {
  turn: TurnView;
  snapshot: AgentSnapshot;
  /** The open project, which a plan card reads its previews against. */
  project: ProjectState;
  /** The open project, which "Save as macro…" saves into. */
  session: ProjectSession;
  transcriptionRoutes: readonly TranscriptionRouteChoice[];
  /** The project's pictures by asset id, as their file names (a codex step names its visual references by these). */
  pictureNames: ReadonlyMap<string, string>;
  /** The turn's checkpoint is still on the undo stack, so it can be restored. */
  stands: boolean;
  /** The conversation can be rewound to before this turn: nothing runs and the turn is still sent to the model. */
  canRewind: boolean;
  onFork: () => void;
  /** The steps of the turn a restore to before that step would take something back, by status-card id. */
  restorable: ReadonlySet<string>;
  onDecide: (decision: Decision) => void;
  /** The review view showed a step's diff; the draft counts as previewed (issue #75). */
  onReviewedInDialog: (stepIndex: number) => void;
  onRestore: (turnId: string, summary: string, both: boolean) => void;
  onRestoreStep: (turnId: string, summary: string, stepId: string) => void;
  onRewind: (turnId: string) => void;
  /** Switches to Ask and runs the writes Plan only refused in the turn. */
  onRunHeld: (turnId: string) => void;
  /** Keeps or puts back the suggestions this turn's edits still have marked in the editor (editor-engine §15). */
  onResolveReview: (turnId: string, mode: 'accept' | 'reject') => void;
  windowRecovery: WindowRecovery;
  /** Opens a citation's passage in its reader (sources-and-evidence.md §5.2); the workspace wires the navigation. */
  onOpenCitation?: (citation: ReportCitation) => void;
  /** Opens a saved answer's record in the Sources view (sources-and-evidence.md §6.3). */
  onOpenRecord?: (recordId: string) => void;
}): ReactNode {
  useLingui();
  const live = snapshot.pending !== null && snapshot.pending.turnId === turn.turnId;
  const settled = isSettled(turn);
  // §5.2's chips read the shelf only for their titles: a citation of a source no longer shelved still renders, named by its id.
  const citationTitleOf = (sourceId: string): string => session.state.sources?.sources.find((source) => source.id === sourceId)?.title ?? sourceId;
  const shelfHasSources = (session.state.sources?.sources.length ?? 0) > 0;
  // §5.2's unverified states derive against the projection the shelf holds now: the report's records are immutable,
  // so a re-extraction or a machine without the file shows here, never in the record.
  const reportCitations: readonly ReportCitation[] = turn.report?.status === 'replied' ? (turn.report.citations ?? []) : [];
  const citationStatuses = useCitationStatuses(session, session.state.sources?.sources ?? [], reportCitations, session.state.sources?.annotations ?? []);
  const citationStatusOf = (citation: ReportCitation): CitationDisplay | undefined => citationStatuses.get(citation);
  // §5.3's picker: an ambiguous chip opens it rather than the reader. The choice is written as a citation
  // annotation — project data, so the derivation above settles the chip on the next render.
  const [evidenceCitation, setEvidenceCitation] = useState<ReportCitation | null>(null);
  const [evidenceHits, setEvidenceHits] = useState<readonly (EvidenceOccurrence & { readonly prefix: string; readonly suffix: string })[] | null>(null);
  const openEvidence = async (citation: ReportCitation): Promise<void> => {
    const source = session.state.sources?.sources.find((candidate) => candidate.id === citation.sourceId);
    if (source === undefined) return;
    const bytes = await readSourceFile(session.runtimeStore(), session.projectId, sourceProjectionArtifactPath(source));
    if (bytes === undefined) return;
    try {
      const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
      if (!validProjection(parsed)) return;
      const pages = new Map((parsed.pages ?? []).map((page, index) => [index + 1, page.lines] as const));
      // prefix/suffix come from the page's joined text; compute them here once so the choice write needs no second read.
      const enriched = occurrencesInProjection(parsed, citation.quote).map((hit) => {
        const lines = pages.get(hit.page) ?? [];
        const text = joinedProjectionLines(lines);
        return { ...hit, prefix: text.slice(Math.max(0, hit.from - 32), hit.from), suffix: text.slice(hit.to, hit.to + 32) };
      });
      setEvidenceHits(enriched);
      setEvidenceCitation(citation);
    } catch {
      // A projection that cannot be read leaves the chip's ordinary navigation untouched.
    }
  };
  const openCitationWithEvidence = (citation: ReportCitation): void => {
    const display = citationStatuses.get(citation);
    // The evidence picker lists page occurrences only; an ambiguous block citation keeps its navigation until
    // the picker's block occurrences land (sources-and-evidence.md §5.2).
    if (display?.state === 'ambiguous' && 'page' in citation) {
      void openEvidence(citation);
      return;
    }
    // A citation the writer settled navigates to the passage the choice verified at — at least its page or
    // block, the span travelling once the reader's passage request carries one.
    if (display?.state === 'verified' && display.resolved !== undefined) {
      const { resolved } = display;
      const settled: ReportCitation = 'page' in resolved
        ? { ...citation, page: resolved.page, start: resolved.start, end: resolved.end } as ReportCitation
        : { ...citation, block: resolved.block, start: resolved.start, end: resolved.end } as ReportCitation;
      onOpenCitation?.(settled);
      return;
    }
    onOpenCitation?.(citation);
  };
  const chooseEvidence = async (chosen: EvidenceOccurrence): Promise<void> => {
    const hit = evidenceHits?.find((candidate) => candidate.page === chosen.page && candidate.from === chosen.from);
    const citation = evidenceCitation;
    const source = session.state.sources?.sources.find((candidate) => candidate.id === citation?.sourceId);
    if (hit === undefined || citation === null || source?.text === undefined) return;
    const anchor = { address: { page: hit.page - 1 }, from: hit.from, to: hit.to, exact: citation.quote, prefix: hit.prefix, suffix: hit.suffix, sourceSha: source.sha256 ?? '', textSha: source.text.sha256 };
    // A citation annotation of the same quote already written for this source — an earlier settlement a re-extraction
    // drifted — is re-pointed in place, so its note, tags and id survive; only a first settlement creates one (§5.5).
    const existing = (session.state.sources?.annotations ?? [])
      .filter((annotation) => annotation.kind === 'citation' && annotation.sourceId === source.id && annotation.anchor.exact === citation.quote)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0];
    const outcome = existing === undefined
      ? await session.annotateSource({ ops: [{ action: 'create', sourceId: source.id, kind: 'citation', anchor }] })
      : await session.reanchorSource({ annotationId: existing.id, anchor });
    if (outcome.ok) {
      setEvidenceCitation(null);
      setEvidenceHits(null);
    }
  };
  const dropped = turn.context?.dropped.length ?? 0;
  return (
    <li className={`agent-turn is-${turn.phase}`} data-turn={turn.turnId}>
      <header className="agent-turn-head">
        {turn.command === null ? null : (
          <span className="agent-turn-command muted" data-testid="turn-command">
            /{turn.command}
          </span>
        )}
        <q className="agent-intent-text">{turn.intent}</q>
        {snapshot.storedTurnIds.has(turn.turnId) ? <span className="muted" data-testid="stored-turn"><Trans>From an earlier visit</Trans></span> : null}
        {turn.mode === null ? null : (
          <span className="agent-turn-mode muted" data-testid="turn-mode">
            {MODE_LABELS[turn.mode]}
          </span>
        )}
        {settled ? (
          <TurnMenu
            label={t`Turn actions for “${{ intent: isolate(clipIntent(turn.intent)) }}”`}
            toggleLabel={t`Turn actions`}
            testId="turn-menu"
            note={turn.checkpoint?.note}
            items={[
              {
                label: t`Restore project to before this turn`,
                hint: snapshot.storedTurnIds.has(turn.turnId) && !stands ? t`This restore point was kept for the tab it was made in.` : t`Keeps the conversation; the agent is told the changes are gone.`,
                disabled: snapshot.busy || !stands,
                onSelect: () => onRestore(turn.turnId, turn.report?.summary ?? '', false),
              },
              {
                label: t`Rewind conversation to before this turn`,
                hint: t`The agent forgets this turn and the ones after it. The project is not changed.`,
                disabled: !canRewind,
                onSelect: () => onRewind(turn.turnId),
              },
              {
                label: t`Restore both`,
                hint: t`Project first; the conversation is rewound only if that works.`,
                disabled: snapshot.busy || !stands || !canRewind,
                onSelect: () => onRestore(turn.turnId, turn.report?.summary ?? '', true),
              },
              {
                label: t`Fork from here`,
                hint: t`Starts a new conversation through this turn. The manuscript stays as it is now.`,
                disabled: snapshot.busy || snapshot.queue.length > 0,
                onSelect: onFork,
              },
            ]}
          />
        ) : null}
        <span className="agent-phase" aria-live="polite">
          {settled
            ? turn.report?.stop !== undefined
              ? t`Stopped by you`
              : turn.report?.status === 'applied'
                ? t`Applied`
                : turn.report?.status === 'replied'
                  ? t`Answered`
                  : phaseLabel(turn.phase)
            : phaseLabel(turn.phase)}
        </span>
      </header>
      {settled && !turn.report?.compactions?.some((entry) => entry.origin === 'manual') && !turn.command?.startsWith('mcp-') && !turn.command?.startsWith('macro-') ? <SaveCommand session={session} intent={turn.intent} /> : null}
      <TaskChecklist list={turn.tasks} settled={settled} />
      {turn.provider !== null ? <p className="agent-on muted"><Trans>Ran on <UserText value={turn.provider} /></Trans></p> : null}

      {!settled && turn.streamed !== '' ? <p className="agent-stream">{turn.streamed}</p> : null}

      {/* The model's thinking channel, kept collapsed and muted (provider-gateway §6/D12): it is the turn's record,
          so it stays after the turn settles — never in the editor, never inline-expanded. */}
      {turn.reasoning !== '' ? (
        <details className="agent-reasoning" data-testid="agent-thinking">
          <summary><Trans>Thinking</Trans></summary>
          <p className="agent-reasoning-text">{turn.reasoning}</p>
        </details>
      ) : null}

      {turn.context !== null && turn.context.dropped.length > 0 ? (
        <details className="agent-context">
          <summary>{plural(dropped, { one: '# context item left out', other: '# context items left out' })}</summary>
          <ul>
            {turn.context.dropped.map((reason, index) => (
              <li key={`${index}:${reason}`}>{reason}</li>
            ))}
          </ul>
        </details>
      ) : null}

      {turn.cards.length > 0 ? (
        <StatusCards
          cards={turn.cards}
          steps={
            settled
              ? { restorable, disabled: snapshot.busy || !stands, onRestore: (stepId) => onRestoreStep(turn.turnId, turn.report?.summary ?? '', stepId) }
              : undefined
          }
        />
      ) : null}

      {snapshot.reviews.length > 0 ? (
        <Suspense fallback={null}>
          <TurnReview turnId={turn.turnId} reviews={snapshot.reviews} onResolve={onResolveReview} />
        </Suspense>
      ) : null}

      {turn.steering.length > 0 ? (
        <ul className="agent-notes" aria-label={t`Notes you sent during this turn`}>
          {turn.steering.map((note) => (
            <li key={note.noteId}>
              <span className="muted"><Trans>You added:</Trans></span> <UserText value={note.text} />
            </li>
          ))}
        </ul>
      ) : null}

      {turn.plan !== null && turn.planAuto ? (
        // A card the mode approved is collapsed, with its badge: the writer was not asked, and can open it to read what ran.
        <details className="plan-auto" data-testid="plan-auto">
          <summary>
            {planHeading(turn.plan)} <span className="badge is-auto"><Trans>Auto-approved</Trans></span>
          </summary>
          <PlanCard key={turn.planSeq} card={turn.plan} live={false} drafts={null} project={project} session={session} transcriptionRoutes={transcriptionRoutes} pictureNames={pictureNames} onDecide={onDecide} auto />
        </details>
      ) : turn.plan !== null ? (
        // Keyed on the showing, so every field of the card is read again from the card the loop holds (agent-harness §2).
        <PlanCard key={turn.planSeq} card={turn.plan} live={live} drafts={live ? snapshot.drafts : null} project={project} session={session} transcriptionRoutes={transcriptionRoutes} pictureNames={pictureNames} onDecide={onDecide} onReviewedInDialog={onReviewedInDialog} />
      ) : null}

      {turn.plan !== null && savesAsMacro(turn) ? <SaveAsMacro session={session} steps={turn.plan.steps} intent={turn.intent} /> : null}

      {turn.report?.heldSteps !== undefined && !snapshot.heldRun.includes(turn.turnId) ? (
        <HeldPlan report={turn.report} disabled={snapshot.busy} onRun={() => onRunHeld(turn.turnId)} />
      ) : null}

      {turn.ladder.map((entry) => (
        <AskBackCard key={`${entry.callId}:${entry.attempt}`} askBack={entry.askBack} />
      ))}

      {turn.findings.length > 0 ? <FindingsList findings={turn.findings} /> : null}

      {turn.report?.askBack !== undefined ? <AskBackCard askBack={turn.report.askBack} windowRecovery={windowRecovery} /> : null}
      {(turn.clearedResults?.length ?? 0) === 0 ? null : <details className="agent-context"><summary><Trans>Older tool results cleared to fit the model window</Trans></summary><p><Trans>The call records remain. The model can call the tools again if it needs their results.</Trans></p><ul>{turn.clearedResults?.map((item, index) => <li key={index}><bdi>{item.tool}</bdi>{item.toolCallId === undefined ? null : <> · <bdi>{item.toolCallId}</bdi></>}</li>)}</ul></details>}

      {turn.checkpoint !== null ? (
        <CheckpointRow
          undoGroupId={turn.checkpoint.undoGroupId}
          mode={turn.checkpoint.mode}
          note={turn.checkpoint.note}
          taken={!stands}
          onRestore={() => onRestore(turn.turnId, turn.report?.summary ?? '', false)}
          disabled={snapshot.busy}
        />
      ) : null}

      {turn.restoredFromStep !== null && stands ? (
        <p className="muted agent-partial-restore" data-testid="partial-restore">
          <Trans>Restored from step {{ step: turn.restoredFromStep }}: the steps before it are still in the project.</Trans>
        </p>
      ) : null}

      {turn.report !== null ? <ReportLine report={turn.report} profiles={snapshot.usageProfiles} accountingUnavailable={turn.accountingUnavailable}
        restoration={turn.restoredAt === null ? null : turn.restoredFromStep === null ? 'whole' : 'partial'}
        citationTitleOf={citationTitleOf} onOpenCitation={openCitationWithEvidence} showCitesNothing={shelfHasSources} citationStatusOf={citationStatusOf} /> : null}
      {turn.report?.status === 'replied' ? (
        <SaveAnswerRecord session={session} report={turn.report} sessionId={snapshot.sessionId} intent={turn.intent} {...(onOpenRecord === undefined ? {} : { onOpenRecord })} />
      ) : null}
      {evidenceCitation === null ? null : (
        <CitationEvidencePicker
          sourceTitle={citationTitleOf(evidenceCitation.sourceId)}
          quote={evidenceCitation.quote}
          occurrences={evidenceHits ?? []}
          onChoose={(hit) => { void chooseEvidence(hit); }}
          onClose={() => { setEvidenceCitation(null); setEvidenceHits(null); }}
        />
      )}
    </li>
  );
}
