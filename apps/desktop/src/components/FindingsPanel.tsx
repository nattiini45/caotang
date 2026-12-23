/**
 * The Findings tab (coherence.md §5): the review inbox, the scan and the model review. This file
 * owns the tab's state, effects and actions, and composes the pieces: the scan toolbar, the findings
 * by severity and group, the run history, the review sections and the dismissal picker. The cards
 * live in `findings/cards.tsx`, the dismissal picker in `findings/dismiss-picker.tsx`, the run
 * history in `findings/run-history.tsx`, the review sections in `findings/review-sections.tsx` and
 * the scan notices in `findings/scan-notices.tsx`.
 */
import { useEffect, useId, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { plural, select, t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { Button } from '@ui-sdk/react/button';
import { SCAN_DOC_GUARD, type CoherenceFile, type DeterministicCheckId, type ScopeSpec } from '@caotang/coherence';
import { agentFor, whenAgent } from '../app/agent-registry.js';
import type { AgentController } from '../app/agent.js';
import type { QueuedReviewPreview } from '../app/queued-review.js';
import type { ProviderService } from '../app/providers.js';
import {
  FILTER_LABELS,
  SCOPE_CHOICES,
  nextOpenFindingId,
  openFindingCount,
  runViewsOf,
  scanCoverageLine,
  scopeFor,
  severitySections,
  type FindingFilter,
  type FindingView,
} from '../app/findings-model.js';
import { DEFAULT_COHERENCE_SETTINGS, type CoherenceSettings, type ReviewScope } from '../app/settings.js';
import { gatewayCoherenceModel, planCoherenceReview, reviewCostDetailFor, runCoherenceReview } from '../app/coherence-review.js';
import { accessibleText } from '../i18n/accessible-text.js';
import type { ProjectSession } from '../app/session.js';
import { explain } from './actions.js';
import { KnowledgeList } from './KnowledgeList.js';
import { EmptyState, More, useReport, useSession } from './shared.js';
import { uiLocale } from '../i18n/format-locale.js';
import { PanelGlyph as Icon } from './panel-glyph.js';
import { FindingGroupCard } from './findings/cards.js';
import { DismissPicker } from './findings/dismiss-picker.js';
import { RunHistory } from './findings/run-history.js';
import { HallChecksOffer, ScanRunning } from './findings/scan-notices.js';
import { ModelReviewPlan, QueuedReviewPlan, ReviewOutcome, ReviewRunning } from './findings/review-sections.js';
import './findings.css';

export { DismissPicker } from './findings/dismiss-picker.js';

/* lingui-set comment="Counts describe findings, citations, documents or model calls. Dates are formatted timestamps. Titles, evidence, errors and model notes are supplied values, not translated prose." */

export interface FindingsPanelProps {
  readonly session: ProjectSession;
  readonly onReveal: (docId: string, from: number, to: number) => void;
  readonly settings?: CoherenceSettings;
  readonly providers?: ProviderService;
  readonly controller?: AgentController | null;
  readonly onOpenAgent?: () => void;
  readonly onOpenDocument?: (docId: string) => void;
  /** A fact group the timeline asked to see: the panel shows open findings, scrolls to the group and focuses it. `serial` makes a repeat a new request. */
  readonly focusGroup?: { readonly factGroup: string; readonly serial: number } | null;
  /** Called once the panel has acted on `focusGroup`, so the shell can drop the request. */
  readonly onGroupFocused?: () => void;
  /** "Show on timeline": the scenes a finding cites and its id. Without it the group cards offer no such button. */
  readonly onShowOnTimeline?: (docIds: readonly string[], findingId: string) => void;
  readonly focusRun?: { readonly runId: string; readonly serial: number } | null;
  readonly onBackToInbox?: () => void;
  /** The checks the project's hall suggests (halls.md §10), and the writer's answer for this project; `undefined` when there is none. */
  readonly hallChecks?: { readonly suggested: readonly DeterministicCheckId[]; readonly answer: (used: boolean) => void };
}

const FOCUS_HEADING = 'heading';

export function FindingsPanel({ session, onReveal, settings = DEFAULT_COHERENCE_SETTINGS, providers, controller, onOpenAgent, onOpenDocument, focusGroup = null, onGroupFocused, onShowOnTimeline, focusRun = null, onBackToInbox, hallChecks }: FindingsPanelProps): ReactNode {
  useSession(session);
  useLingui();
  const report = useReport();
  const [filter, setFilter] = useState<FindingFilter>('open');
  const [scopeChoice, setScopeChoice] = useState<ReviewScope>(settings.defaultReviewScope);
  const goalCheckReasonId = useId();
  const [approvalNeeded, setApprovalNeeded] = useState(false);
  const [dismissing, setDismissing] = useState<FindingView | null>(null);
  const review = session.coherenceReview.snapshot();
  const [stale, setStale] = useState<string | null>(null);
  const [pendingScope, setPendingScope] = useState<ScopeSpec | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [scanNote, setScanNote] = useState<string | null>(null);
  const [queuePreview, setQueuePreview] = useState<QueuedReviewPreview | null>(null);
  const [queuePlanning, setQueuePlanning] = useState(false);
  const [queueSubmitting, setQueueSubmitting] = useState(false);
  const [queueCancelling, setQueueCancelling] = useState(false);
  const queueAbortRef = useRef<AbortController | null>(null);
  const queuePendingRef = useRef<Promise<unknown> | null>(null);
  const queueButtonRef = useRef<HTMLButtonElement | null>(null);
  const queueHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const queueFocusAfterRef = useRef<'preview' | 'toolbar' | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const focusAfterRef = useRef<string | null>(null);
  const headingRef = useRef<HTMLElement | null>(null);
  const historyRef = useRef<HTMLElement | null>(null);
  const focusedRunSerial = useRef<number | null>(null);
  const scanButtonRef = useRef<HTMLButtonElement | null>(null);
  const wasScanningRef = useRef(false);
  const transientScanFocusRef = useRef(false);
  const scanGenerationRef = useRef(0);
  const scanBusy = session.scanInFlight();
  useEffect(() => () => { scanGenerationRef.current += 1; }, [session]);
  useEffect(() => () => {
    if (queuePreview !== null) controller?.discardQueuedReview(queuePreview);
  }, [controller, queuePreview]);
  useEffect(() => {
    const focus = queueFocusAfterRef.current;
    queueFocusAfterRef.current = null;
    if (focus === null || !document.hasFocus()) return;
    if (document.activeElement !== document.body && document.activeElement !== null && document.activeElement !== queueButtonRef.current) return;
    (focus === 'preview' ? queueHeadingRef.current : queueButtonRef.current)?.focus();
  }, [queuePreview]);
  useEffect(() => {
    const target = focusAfterRef.current;
    if (target === null) return;
    focusAfterRef.current = null;
    const element = target === FOCUS_HEADING ? headingRef.current : document.querySelector<HTMLElement>(`[data-finding="${target}"] [data-dismiss]`);
    element?.focus();
  });
  useEffect(() => {
    if (wasScanningRef.current && !scanBusy && transientScanFocusRef.current && document.hasFocus() && (document.activeElement === document.body || document.activeElement === null)) {
      scanButtonRef.current?.focus();
    }
    if (!scanBusy) transientScanFocusRef.current = false;
    wasScanningRef.current = scanBusy;
  }, [scanBusy]);
  // The timeline names a group by its fact. Only open findings sit on the timeline, so the filter goes back to them first, and the
  // group is found after that render has put its card in the page.
  // The timeline names a group by its fact. Only open findings sit on the timeline, so the filter goes back to them in the render
  // that sees the request, and the group is found once that render has put its card in the page.
  const [seenFocus, setSeenFocus] = useState(0);
  if (focusGroup !== null && focusGroup.serial !== seenFocus) {
    setSeenFocus(focusGroup.serial);
    if (filter !== 'open') setFilter('open');
  }
  useEffect(() => {
    if (focusGroup === null) return;
    const card = [...document.querySelectorAll<HTMLElement>('.finding-group[data-group]')].find((element) => element.dataset.group === focusGroup.factGroup);
    if (card !== undefined) {
      card.scrollIntoView({ block: 'center' });
      card.focus();
    }
    onGroupFocused?.();
  }, [seenFocus]); // eslint-disable-line react-hooks/exhaustive-deps
  const file: CoherenceFile | undefined = session.coherenceFile();
  const status = session.coherenceStatus();
  const sections = severitySections(session.state, file, filter);
  const open = openFindingCount(file);
  const currentDocId = session.view.activeDocId ?? undefined;
  const runs = runViewsOf(file, (docId) => session.state.manifest.tree.find((node) => node.id === docId)?.title ?? docId);
  const visibleRuns = runs.slice(0, 20);
  const requestedRun = focusRun === null ? undefined : runs.find((run) => run.id === focusRun.runId);
  if (requestedRun !== undefined && !visibleRuns.some((run) => run.id === requestedRun.id)) visibleRuns.push(requestedRun);
  useEffect(() => {
    if (focusRun === null || focusedRunSerial.current === focusRun.serial) return;
    focusedRunSerial.current = focusRun.serial;
    const run = [...(historyRef.current?.querySelectorAll<HTMLElement>('[data-run]') ?? [])].find((element) => element.dataset.run === focusRun.runId);
    const target = run ?? headingRef.current;
    target?.scrollIntoView({ block: 'nearest' });
    target?.focus();
  }, [focusRun]);
  const activeProfile = providers?.active();
  const chatResolution = providers?.resolveForRole?.('chat');
  const chatProfile = chatResolution?.profile ?? activeProfile;
  const mockOnly = chatProfile === undefined || chatProfile.kind === 'mock';
  const backgroundProfile = providers?.resolveForRole?.('background')?.profile ?? activeProfile;
  const backgroundMockOnly = backgroundProfile === undefined || backgroundProfile.kind === 'mock';

  const askForApproval = (scope: ScopeSpec): void => {
    setApprovalNeeded(true);
    setPendingScope(scope);
    report({ text: t`This scope covers more than ${{ limit: SCAN_DOC_GUARD }} documents. Split it, or press “Scan it anyway” to scan all of it.`, tone: 'info' });
  };

  const performScan = async (scope: ScopeSpec, approved: boolean): Promise<void> => {
    const generation = scanGenerationRef.current;
    const checks: readonly DeterministicCheckId[] = settings.enabledChecks;
    const result = await session.scanCoherenceAsync({ approvedLargeScope: approved, scope, checks }).catch(() => null);
    if (generation !== scanGenerationRef.current) return;
    if (result === null) {
      setApprovalNeeded(false);
      setPendingScope(null);
      setFailure(t`The scan could not run. Nothing was written. Try again.`);
      return;
    }
    if (!result.ok) {
      if (result.code === 'confirmation-required') {
        askForApproval(scope);
        return;
      }
      setApprovalNeeded(false);
      setPendingScope(null);
      if (result.code === 'cancelled' || result.code === 'stale' || result.code === 'closed' || result.code === 'busy') {
        setScanNote(result.message);
        report({ text: result.message, tone: 'info' });
        return;
      }
      setFailure(result.message);
      report({ text: result.message, tone: 'error' });
      return;
    }
    setApprovalNeeded(false);
    setPendingScope(null);
    report({ text: result.summary, tone: 'info' });
  };

  const scan = async (approved: boolean): Promise<void> => {
    setStale(null);
    setFailure(null);
    setScanNote(null);
    const scope = approved && pendingScope !== null ? pendingScope : scopeFor(scopeChoice, currentDocId);
    if (scope === undefined) {
      report({ text: t`Open the document to scan it alone, or choose another scope.`, tone: 'info' });
      return;
    }
    if (settings.enabledChecks.length === 0) {
      report({ text: t`Every quick check is off in Settings, so this tab’s scan runs nothing. Turn checks on in Settings › Coherence.`, tone: 'info' });
      return;
    }
    await performScan(scope, approved);
  };

  const rerun = async (scope: ScopeSpec): Promise<void> => {
    setStale(null);
    setFailure(null);
    setScanNote(null);
    if (settings.enabledChecks.length === 0) {
      report({ text: t`Every quick check is off in Settings, so this run would check nothing. Turn checks on in Settings › Coherence.`, tone: 'info' });
      return;
    }
    await performScan(scope, false);
  };

  const planReviewNow = (): void => {
    const scope = scopeFor(scopeChoice, currentDocId);
    if (scope === undefined) {
      report({ text: t`Open the document to review it alone, or choose another scope.`, tone: 'info' });
      return;
    }
    const current = session.coherenceFile();
    if (current === undefined) {
      report({ text: t`No findings file is open for this project, so there is nothing to review into.`, tone: 'error' });
      return;
    }
    const plan = planCoherenceReview(session.state, current, { scope, maxFindings: settings.maxFindings });
    if (plan.scopeDocIds.length === 0) {
      report({ text: t`There is no document in this scope to read. Write something, or choose another scope.`, tone: 'info' });
      return;
    }
    session.coherenceReview.plan(plan);
  };

  const prepareQueuedReview = async (): Promise<void> => {
    if (controller === null || controller === undefined) return;
    const scope = scopeFor(scopeChoice, currentDocId);
    if (scope === undefined) {
      report({ text: t`Open the document to review it alone, or choose another scope.`, tone: 'info' });
      return;
    }
    const generation = scanGenerationRef.current;
    const focused = document.activeElement === queueButtonRef.current;
    session.coherenceReview.dismiss();
    setQueuePlanning(true);
    try {
      const result = await controller.prepareQueuedReview({ scope, maxFindings: settings.maxFindings });
      if (generation !== scanGenerationRef.current) {
        if (result.ok) controller.discardQueuedReview(result.preview);
        return;
      }
      if (!result.ok) {
        report({ text: result.reason, tone: 'error' });
        return;
      }
      if (focused) queueFocusAfterRef.current = 'preview';
      setQueuePreview(result.preview);
    } catch {
      if (generation === scanGenerationRef.current) report({ text: t`The background review preview could not load. Try preparing the review again.`, tone: 'error' });
    } finally {
      if (generation === scanGenerationRef.current) setQueuePlanning(false);
    }
  };

  const queueReview = async (button: HTMLElement): Promise<void> => {
    if (queuePreview === null || controller === null || controller === undefined || queueAbortRef.current !== null) return;
    const generation = scanGenerationRef.current;
    const focused = button.closest('[data-testid="queued-review-plan"]')?.contains(document.activeElement) === true;
    const pending = new AbortController();
    queueAbortRef.current = pending;
    setQueueSubmitting(true);
    try {
      const request = controller.queuePreparedReview(queuePreview, pending.signal);
      queuePendingRef.current = request;
      const result = await request;
      if (generation !== scanGenerationRef.current || queueAbortRef.current !== pending) return;
      if (!result.ok) {
        if (focused) queueFocusAfterRef.current = 'toolbar';
        setQueuePreview(null);
        report({ text: result.reason, tone: result.cancelled === true ? 'info' : 'error' });
        return;
      }
      if (pending.signal.aborted) {
        await controller.cancelTask(result.task.id);
        if (generation !== scanGenerationRef.current || queueAbortRef.current !== pending) return;
        if (focused) queueFocusAfterRef.current = 'toolbar';
        setQueuePreview(null);
        report({ text: t`The task has been asked to stop. Check Background tasks for its final status.`, tone: 'info' });
        return;
      }
      if (focused) queueFocusAfterRef.current = 'toolbar';
      setQueuePreview(null);
      report({ text: t`The review is queued. Keep this project open; its report will appear in the Review Inbox.`, tone: 'info' });
    } catch {
      if (generation === scanGenerationRef.current && queueAbortRef.current === pending) {
        if (focused) queueFocusAfterRef.current = 'toolbar';
        setQueuePreview(null);
        report({ text: t`Queueing the review could not be confirmed. Check Background tasks and the Review Inbox before trying again.`, tone: 'error' });
      }
    } finally {
      if (queueAbortRef.current === pending) {
        queueAbortRef.current = null;
        queuePendingRef.current = null;
        if (generation === scanGenerationRef.current) {
          setQueueCancelling(false);
          setQueueSubmitting(false);
        }
      }
    }
  };

  const cancelQueuedPreview = (event: MouseEvent<HTMLElement>): void | Promise<void> => {
    if (event.currentTarget.closest('[data-testid="queued-review-plan"]')?.contains(document.activeElement) === true) queueFocusAfterRef.current = 'toolbar';
    if (queueAbortRef.current !== null) {
      setQueueCancelling(true);
      queueAbortRef.current.abort();
      return queuePendingRef.current?.then(() => undefined, () => undefined);
    }
    setQueuePreview(null);
  };

  const startReview = (): void => {
    setFailure(null);
    if (session.scanInFlight()) {
      report({ text: t`A scan is running. Wait for it to finish, or cancel it, before starting a review.`, tone: 'info' });
      return;
    }
    const current = session.coherenceFile();
    const resolved = providers?.resolveForRole?.('chat');
    const profile = resolved?.profile ?? activeProfile;
    if (current === undefined || providers === undefined || profile === undefined) {
      report({ text: t`Connect a provider in Settings to review the story with a model.`, tone: 'error' });
      return;
    }
    session.coherenceReview.start(async (plan, signal, onProgress) => {
      const model = gatewayCoherenceModel(providers.gateway, profile, { ...resolved, languages: { ui: uiLocale(), project: session.state.manifest.project.language ?? 'en' } });
      return runCoherenceReview({
        state: session.state,
        file: current,
        plan,
        model,
        maxFindings: settings.maxFindings,
        signal,
        onProgress,
        currentFile: () => session.coherenceFile() ?? current,
      });
    });
  };

  const setStatus = (findingId: string, next: 'open' | 'fixed'): void => {
    const outcome = session.dispatch('coherence.setFindingStatus', { findingId, status: next });
    if (!outcome.ok) report({ text: explain(outcome.error), tone: 'error' });
  };
  const openDismiss = (finding: FindingView): void => {
    openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setDismissing(finding);
  };
  const cancelDismiss = (): void => {
    const opener = openerRef.current;
    setDismissing(null);
    if (opener !== null && opener.isConnected) opener.focus();
  };
  const dismiss = (findingId: string, reason: string, note: string): void => {
    const outcome = session.dispatch('coherence.setFindingStatus', { findingId, status: 'dismissed', reason, ...(note.trim() === '' ? {} : { note: note.trim() }) });
    if (!outcome.ok) {
      report({ text: explain(outcome.error), tone: 'error' });
      return;
    }
    focusAfterRef.current = nextOpenFindingId(sections, findingId) ?? FOCUS_HEADING;
    setDismissing(null);
  };
  const discardRun = (runId: string, at: string): void => {
    const focusedReport = focusRun?.runId === runId && document.activeElement instanceof HTMLElement && document.activeElement.closest('[data-run]')?.getAttribute('data-run') === runId;
    const outcome = session.dispatch('coherence.discardRun', { runId });
    if (!outcome.ok) {
      report({ text: explain(outcome.error), tone: 'error' });
      return;
    }
    if (focusedReport) focusAfterRef.current = FOCUS_HEADING;
    report({ text: t`The run of ${{ at }} is discarded. Undo puts it back.`, tone: 'info' });
  };
  const cancelScan = (): void => {
    setApprovalNeeded(false);
    setPendingScope(null);
    setScanNote(t`The scan was cancelled. Your findings are unchanged.`);
    session.cancelScan();
  };

  const running = review.kind === 'running';
  const plan = review.kind === 'planned' ? review.plan : null;
  const completedCalls = review.kind === 'running' ? review.completedCalls : 0;
  const costDetail = plan === null || providers === undefined || chatProfile === undefined
    ? undefined
    : reviewCostDetailFor(plan, providers.gateway, chatProfile.id, chatResolution?.model, chatResolution?.thinking);
  const cost = costDetail?.totalUsd;
  const documentCount = plan?.scopeDocIds.length ?? 0;
  const extractCalls = plan?.estimate.extractCalls ?? 0;
  const noOpenFindings = filter === 'open' && open === 0 && (runs.length > 0 || (file?.findings.length ?? 0) > 0);

  return (
    <div className="findings" data-testid="findings-panel" data-state={review.kind}>
      <header className="findings-head" ref={headingRef} tabIndex={-1}>
        <p className="eyebrow"><Trans>Findings</Trans></p>
        <span className="findings-count" data-testid="findings-open">{plural(open, { one: '# open', other: '# open' })}</span>
      </header>
      {onBackToInbox === undefined || requestedRun !== undefined ? null : <Button className="button is-quiet" onClick={onBackToInbox}><Trans>Back to Review Inbox</Trans></Button>}
      {focusRun !== null && requestedRun === undefined ? <p className="field-note" role="status"><Trans>This review is no longer in the project’s run history. Read the findings below, or return to the Review Inbox.</Trans></p> : null}
      <div className="findings-actions">
        <label className="findings-filter">
          <span><Trans>Scope</Trans></span>
          <select value={scopeChoice} onChange={(event) => setScopeChoice(event.target.value as ReviewScope)} aria-label={t`Scope of the scan and the review`}>
            {SCOPE_CHOICES.map((choice) => <option key={choice.id} value={choice.id}>{choice.label}</option>)}
          </select>
        </label>
        <Button ref={scanButtonRef} className="button is-primary" onClick={() => scan(false)} disabled={running || scanBusy} focusableWhenDisabled={scanBusy} pendingAnnouncement=""><Trans>Scan the manuscript</Trans></Button>
        {approvalNeeded ? <Button className="button" onClick={() => scan(true)} disabled={running || scanBusy} focusableWhenDisabled={scanBusy} pendingAnnouncement="" onFocus={() => { transientScanFocusRef.current = true; }} onBlur={() => { transientScanFocusRef.current = false; }}><Trans>Scan it anyway</Trans></Button> : null}
        <Button className="button" onClick={planReviewNow} disabled={mockOnly || running || scanBusy || plan !== null || queuePlanning || queuePreview !== null}><Trans>Review with agent</Trans></Button>
        <Button className="button" type="button" disabled={settings.enabledChecks.length === 0} focusableWhenDisabled aria-describedby={settings.enabledChecks.length === 0 ? goalCheckReasonId : undefined} onClick={async () => {
          const scope = scopeFor(scopeChoice, currentDocId);
          if (scope === undefined) {
            report({ text: t`Open a document or choose the whole manuscript before setting a goal.`, tone: 'info' });
            return;
          }
          const ready = controller ?? agentFor(session);
          if (ready === undefined && onOpenAgent === undefined) {
            report({ text: t`The agent is not ready for this project yet. Open the agent panel, then try again.`, tone: 'info' });
            return;
          }
          onOpenAgent?.();
          const agent = ready ?? await whenAgent(session);
          agent.offerGoal({ intent: t`Fix the findings in this scope until the selected coherence checks pass.`, scope, coherenceChecks: settings.enabledChecks });
        }}><Trans>Fix all in scope until clean</Trans></Button>
        <Button ref={queueButtonRef} className="button" onClick={prepareQueuedReview} disabled={backgroundMockOnly || controller === null || controller === undefined || running || scanBusy || queuePreview !== null} pendingAnnouncement={t`Preparing the Background review preview`}><Trans>Queue a review</Trans></Button>
        <label className="findings-filter">
          <span><Trans>Show</Trans></span>
          <select value={filter} onChange={(event) => setFilter(event.target.value as FindingFilter)} aria-label={t`Show findings with status`}>
            {(Object.keys(FILTER_LABELS) as FindingFilter[]).map((key) => <option key={key} value={key}>{FILTER_LABELS[key]}</option>)}
          </select>
        </label>
      </div>
      {hallChecks === undefined ? null : <HallChecksOffer hallChecks={hallChecks} />}
      {settings.enabledChecks.length === 0 ? <p className="field-note" id={goalCheckReasonId}><Trans>Enable at least one coherence check in Settings before setting a clean-scope goal.</Trans></p> : null}
      {scanBusy ? <ScanRunning onCancel={cancelScan} onFocus={() => { transientScanFocusRef.current = true; }} onBlur={() => { transientScanFocusRef.current = false; }} /> : null}
      {scanNote !== null && !scanBusy ? <p className="field-note" role="status" data-testid="scan-note">{scanNote}</p> : null}
      {queuePreview === null ? null : (
        <QueuedReviewPlan
          preview={queuePreview}
          cancelling={queueCancelling}
          submitting={queueSubmitting}
          busy={running || scanBusy}
          headingRef={queueHeadingRef}
          onCancel={cancelQueuedPreview}
          onQueue={(event) => queueReview(event.currentTarget)}
        />
      )}
      {plan !== null ? (
        <ModelReviewPlan
          plan={plan}
          documentCount={documentCount}
          extractCalls={extractCalls}
          cost={cost}
          costDetail={costDetail}
          scanBusy={scanBusy}
          onCancel={() => session.coherenceReview.dismiss()}
          onStart={startReview}
        />
      ) : null}
      {review.kind === 'running' ? (
        <ReviewRunning stopRequested={review.stopRequested} completedCalls={completedCalls} onStop={() => session.coherenceReview.stop()} />
      ) : null}
      <ReviewOutcome review={review} />
      {/* What the scan checks is help on demand (#360): one line, the list behind it. */}
      <More summary={t`What the quick scan checks`} className="findings-help">
        <p className="field-note findings-coverage" data-testid="findings-coverage">{scanCoverageLine(settings.enabledChecks)}</p>
      </More>
      {mockOnly ? <p className="field-note" role="status"><Trans>The model review needs a provider. Connect one in Settings to read the story for plot and character problems.</Trans></p> : null}
      {backgroundMockOnly ? <p className="field-note" role="status"><Trans>A queued review needs a provider for the Background role. Choose one in Settings before queueing a review.</Trans></p> : null}
      {status.notices.map((notice) => <p key={notice} className="field-note" role="status">{notice}</p>)}
      {status.saveFailure !== null ? (
        <div className="form-message is-error" role="alert" data-panel-state="error">
          <Icon name="error" label={t`Save failed`} />
          <p>{status.saveFailure}</p>
          {status.canRetrySave ? <button type="button" className="button" onClick={() => session.coherenceChanged()}><Trans>Try saving findings again</Trans></button> : null}
        </div>
      ) : null}
      {failure !== null && !running ? (
        <div className="form-message is-error" role="alert" data-panel-state="error">
          <Icon name="error" label={t`Check stopped`} />
          <p>{failure}</p>
          <p><Trans>Run a scan or start another review to try again. Any findings already recorded are kept below.</Trans></p>
        </div>
      ) : null}
      {sections.length === 0 && (review.kind === 'idle' || review.kind === 'planned') && failure === null && status.saveFailure === null && !scanBusy ? (
        <EmptyState
          title={file === undefined || file.findings.length === 0 ? (runs.length === 0 ? t`No findings yet` : t`No findings recorded`) : select(filter, { open: 'No open findings', dismissed: 'No dismissed findings', fixed: 'No marked fixed findings', all: 'No all findings', other: 'No findings' })}
          glyph={<Icon name={noOpenFindings ? 'check' : 'findings'} label={noOpenFindings ? t`No open findings` : t`No findings to show`} />}
        >
          {file === undefined || file.findings.length === 0
            ? t`Run a scan to check the manuscript against the codex, the scene declarations and the screenplay and storyboard. Nothing changes in the text.`
            : t`Choose another status to see the findings in it.`}
        </EmptyState>
      ) : sections.map((section) => (
        <section key={section.severity} className={`findings-section is-${section.severity}`} aria-label={accessibleText(section.label)}>
          <h3 className="findings-section-title">{section.label} <span className="findings-section-count">{section.findings.length}</span></h3>
          {section.groups.map((group) => <FindingGroupCard key={`${group.severity}:${group.factGroup}`} group={group} stale={stale} setStale={setStale} session={session} onReveal={onReveal} onDismiss={openDismiss} onStatus={setStatus} onOpenAgent={onOpenAgent} onShowOnTimeline={onShowOnTimeline} />)}
        </section>
      ))}
      <KnowledgeList session={session} onOpenDocument={onOpenDocument} />
      <RunHistory
        runs={runs}
        visibleRuns={visibleRuns}
        focusRun={focusRun}
        onBackToInbox={onBackToInbox}
        running={running}
        scanBusy={scanBusy}
        onRerun={rerun}
        onDiscard={discardRun}
        historyRef={historyRef}
      />
      {dismissing !== null ? <DismissPicker finding={dismissing} onCancel={cancelDismiss} onDismiss={(reason, note) => dismiss(dismissing.id, reason, note)} /> : null}
    </div>
  );
}
