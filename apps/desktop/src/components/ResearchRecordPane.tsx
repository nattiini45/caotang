/**
 * The Research record pane of the Sources view (sources-and-evidence.md §6.3): records grouped by kind with open gaps first,
 * the selected record's Markdown body with its citation strip, the gap status and supersede controls, and *Continue from here*.
 * A gap is never listed among the findings: the three kinds are three lists. The record's citations are re-checked when the
 * pane renders, against the projections the shelf holds now, exactly as a turn's report citations are.
 */

import { Button } from '@ui-sdk/react/button';
import { Field, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { Select, SelectContent, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@ui-sdk/react/select';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { useMemo, useState, type FormEvent, type ReactNode } from 'react';

import type { ResearchCitationParams, ResearchGapParams } from '@caotang/bus';
import { gapStatusOf, type ResearchGapStatus, type ResearchRecord } from '@caotang/sources';

import type { ProjectSession } from '../app/session.js';
import { citationViewOf, groupRecords, supersedesOf, type RecordCitationView, type RecordKindFilter } from '../app/research-model.js';
import { explain } from './actions.js';
import { useCitationStatuses, type CitationDisplay } from './citation-status.js';
import { LazyBoundary, lazyNamed } from './lazy-view.js';

/**
 * The cited answer's strings travel in the agent chunk's catalogue (i18n.md §3.3), and this pane is the sources chunk's, so the
 * component is loaded lazily and waits for that catalogue, as the editor's passage menu does: a static import would draw it
 * before the chunk registered its messages.
 */
const CitedAnswerLazy = lazyNamed(
  () => import('./cited-answer.js'),
  'CitedAnswer',
  async () => {
    const { agentCatalogueReady } = await import('./agent-catalogue.js');
    await agentCatalogueReady;
  },
);
import { useReport, useSession } from './shared.js';
import './research-record.css';

/* lingui-set comment="The Research record pane. title is a record title or a source title." */

const NO_RECORDS: readonly ResearchRecord[] = [];

export interface ResearchRecordPaneProps {
  readonly session: ProjectSession;
  /** Opens the pane at one record, from the agent panel's saved answer (§6.3). */
  readonly recordTarget?: { readonly recordId: string; readonly serial: number } | null;
  /** Opens a citation's passage in the reader. */
  readonly onOpenPassage?: (citation: RecordCitationView) => void;
  /** Hands a record to the agent panel as a follow-up; nothing is sent (§6.2). */
  readonly onContinueFromRecord?: (record: ResearchRecord) => void;
}

function statusLabel(status: ResearchGapStatus): string {
  return status === 'open' ? t`Open` : status === 'resolved' ? t`Resolved` : t`Dropped`;
}

function kindLabel(kind: ResearchRecord['kind']): string {
  return kind === 'answer' ? t`Answer` : kind === 'finding' ? t`Finding` : t`Gap`;
}

export function ResearchRecordPane({ session, recordTarget = null, onOpenPassage, onContinueFromRecord }: ResearchRecordPaneProps): ReactNode {
  useLingui();
  useSession(session);
  const report = useReport();
  const records = session.state.research?.records ?? NO_RECORDS;
  const sources = session.state.sources?.sources ?? [];
  const annotations = session.state.sources?.annotations ?? [];
  const [filter, setFilter] = useState<RecordKindFilter>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [gapOpen, setGapOpen] = useState(false);
  const [gapTitle, setGapTitle] = useState('');
  const [gapBody, setGapBody] = useState('');
  const [useCitations, setUseCitations] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const groups = useMemo(() => groupRecords(records, filter), [records, filter]);
  // The detail pane only ever shows a record the current filter lists: a record hidden by the filter is not selected.
  const visible = useMemo(() => [...groups.gaps, ...groups.findings, ...groups.answers], [groups]);
  const selected = visible.find((record) => record.id === selectedId) ?? visible[0];
  // A record target arrives from outside the pane (the saved turn's button): answered during render, like the shelf's passage target.
  // The seen target starts null, not at the incoming prop, so a target present on the pane's first mount still selects its record.
  const [seenTarget, setSeenTarget] = useState<ResearchRecordPaneProps['recordTarget']>(null);
  const target = recordTarget ?? null;
  if (target !== seenTarget) {
    setSeenTarget(target);
    if (target !== null && records.some((record) => record.id === target.recordId)) {
      setSelectedId(target.recordId);
      setFilter('all');
    }
  }
  const citationViews = useMemo(() => (selected?.citations ?? []).map(citationViewOf), [selected]);
  const citationStatuses = useCitationStatuses(session, sources, citationViews, annotations);
  const statusOf = (citation: RecordCitationView): CitationDisplay | undefined => citationStatuses.get(citation);
  const titleOf = (sourceId: string): string => sources.find((source) => source.id === sourceId)?.title ?? sourceId;
  const supersededBy = selected?.supersededBy === undefined ? undefined : records.find((record) => record.id === selected.supersededBy);
  const supersedes = selected === undefined ? [] : supersedesOf(records, selected.id);

  const runGap = async (params: ResearchGapParams): Promise<boolean> => {
    setBusy(true);
    const outcome = await session.saveResearchGap(params);
    setBusy(false);
    if (!outcome.ok) {
      setError(explain(outcome.error));
      return false;
    }
    setError(null);
    setSelectedId((outcome.value.result as { recordId: string }).recordId);
    return true;
  };

  const submitGap = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (gapTitle.trim() === '' || busy) return;
    const citations: ResearchCitationParams[] = useCitations && selected !== undefined && selected.kind !== 'gap'
      ? selected.citations.map((citation) => ({
          id: citation.id,
          sourceId: citation.sourceId,
          ...(citation.annotationId === undefined ? {} : { annotationId: citation.annotationId }),
          address: citation.address,
          start: citation.start,
          end: citation.end,
          quote: citation.quote,
          status: citation.status,
          stance: citation.stance ?? 'counter',
          verifiedAt: citation.verifiedAt,
        }))
      : [];
    const ok = await runGap({ title: gapTitle.trim(), body: gapBody, citations });
    if (!ok) return;
    setFilter('all');
    setGapOpen(false);
    setGapTitle('');
    setGapBody('');
    report({ text: t`Opened the gap.`, tone: 'info' });
  };

  const listBlock = (label: string, rows: readonly ResearchRecord[]): ReactNode => rows.length === 0 ? null : (
    <section className="research-record-group" aria-label={label}>
      <h4>{label}</h4>
      <ul className="research-record-rows">
        {rows.map((record) => (
          <li key={record.id}>
            <button
              type="button"
              className={`button is-quiet research-record-row${selected?.id === record.id ? ' is-primary' : ''}`}
              aria-pressed={selected?.id === record.id}
              data-testid={`record-row-${record.id}`}
              onClick={() => setSelectedId(record.id)}
            >
              <bdi>{record.title}</bdi>
              <small className="muted">
                {record.kind === 'gap' ? statusLabel(gapStatusOf(record) ?? 'open') : kindLabel(record.kind)}
                {record.citations.length === 0 ? null : ` · ${t`${{ count: record.citations.length }} citations`}`}
              </small>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );

  return (
    <section className="research-record-pane" aria-label={t`Research record`} data-testid="research-record-pane">
      <header className="research-record-head">
        <div>
          <h3><Trans>Research record</Trans></h3>
          <p className="muted"><Trans>Saved answers, findings and open gaps. Each citation stays clickable back to its passage.</Trans></p>
        </div>
        <Select value={filter} onValueChange={(value) => { if (typeof value === 'string' && ['all', 'gap', 'finding', 'answer'].includes(value)) setFilter(value as RecordKindFilter); }}>
          <SelectLabel className="field-label"><Trans>Filter records</Trans></SelectLabel>
          <SelectTrigger className="research-filter"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all"><Trans>All records</Trans></SelectItem>
            <SelectItem value="gap"><Trans>Gaps</Trans></SelectItem>
            <SelectItem value="finding"><Trans>Findings</Trans></SelectItem>
            <SelectItem value="answer"><Trans>Answers</Trans></SelectItem>
          </SelectContent>
        </Select>
        <Button type="button" data-testid="new-gap" onClick={() => { setGapOpen(true); setError(null); }}><Trans>New gap</Trans></Button>
      </header>
      {gapOpen ? (
        <form className="research-gap-form" data-testid="gap-form" onSubmit={(event) => { void submitGap(event); }}>
          <Field>
            <FieldLabel><Trans>Open question</Trans></FieldLabel>
            <Input aria-label={t`Open question`} data-testid="gap-title" value={gapTitle} onChange={(event) => setGapTitle(event.currentTarget.value)} />
          </Field>
          <Field>
            <FieldLabel><Trans>What is still open</Trans></FieldLabel>
            <textarea aria-label={t`What is still open`} data-testid="gap-body" className="research-gap-body" value={gapBody} onChange={(event) => setGapBody(event.currentTarget.value)} />
          </Field>
          {selected !== undefined && selected.kind !== 'gap' && selected.citations.length > 0 ? (
            <label className="research-gap-cite">
              <input type="checkbox" checked={useCitations} onChange={(event) => setUseCitations(event.currentTarget.checked)} />{' '}
              <Trans>Cite the selected record’s citations in this gap</Trans>
            </label>
          ) : null}
          <div className="research-gap-actions">
            <Button type="submit" disabled={busy || gapTitle.trim() === ''} data-testid="save-gap"><Trans>Open gap</Trans></Button>
            <Button type="button" data-testid="cancel-gap" onClick={() => setGapOpen(false)}><Trans>Cancel</Trans></Button>
          </div>
        </form>
      ) : null}
      {error === null ? null : <p role="alert" className="research-error" data-testid="research-error">{error}</p>}
      <div className="research-record-body">
        <div className="research-record-list">
          {records.length === 0 ? (
            <p className="muted" data-testid="research-empty"><Trans>No records yet. Save an answer from a turn or open a gap.</Trans></p>
          ) : groups.gaps.length === 0 && groups.findings.length === 0 && groups.answers.length === 0 ? (
            <p className="muted"><Trans>No records of this kind.</Trans></p>
          ) : (
            <>
              {listBlock(t`Gaps`, groups.gaps)}
              {listBlock(t`Findings`, groups.findings)}
              {listBlock(t`Answers`, groups.answers)}
            </>
          )}
        </div>
        <div className="research-record-detail" data-testid="record-detail">
          {selected === undefined ? (
            <p className="muted"><Trans>Choose a record to read it.</Trans></p>
          ) : (
            <>
              <header className="research-record-title">
                <h4 data-testid="record-title">{selected.title}</h4>
                <p className="muted research-record-meta">
                  {kindLabel(selected.kind)} · {selected.origin === 'agent' ? <Trans>from an agent turn</Trans> : <Trans>written by you</Trans>}
                  {selected.kind === 'gap' ? <> · {statusLabel(gapStatusOf(selected) ?? 'open')}</> : null}
                </p>
              </header>
              {selected.kind === 'gap' ? (
                <div className="research-gap-status" role="group" aria-label={t`Gap status`}>
                  {(['open', 'resolved', 'dropped'] as const).map((status) => (
                    <Button
                      key={status}
                      type="button"
                      className={(gapStatusOf(selected) ?? 'open') === status ? 'is-primary' : undefined}
                      data-testid={`gap-status-${status}`}
                      aria-pressed={(gapStatusOf(selected) ?? 'open') === status}
                      disabled={busy}
                      onClick={() => { void runGap({ id: selected.id, status }); }}
                    >
                      {statusLabel(status)}
                    </Button>
                  ))}
                </div>
              ) : null}
              {selected.kind === 'gap' ? (
                <div className="research-supersede">
                  <Select value={selected.supersededBy ?? ''} onValueChange={(value) => { if (typeof value === 'string') void runGap({ id: selected.id, supersededBy: value === '' ? null : value }); }}>
                    <SelectLabel className="field-label"><Trans>Superseded by</Trans></SelectLabel>
                    <SelectTrigger className="research-supersede-select"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value=""><Trans>Not superseded</Trans></SelectItem>
                      {records.filter((record) => record.id !== selected.id && record.kind !== 'gap').map((record) => (
                        <SelectItem key={record.id} value={record.id}>{record.title}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {supersededBy === undefined ? null : (
                    <button type="button" className="button is-quiet" data-testid="superseded-by-link" onClick={() => { setFilter('all'); setSelectedId(supersededBy.id); }}>
                      <Trans>Superseded by</Trans>: <bdi>{supersededBy.title}</bdi>
                    </button>
                  )}
                </div>
              ) : null}
              {supersedes.length === 0 ? null : (
                <p className="research-supersedes" data-testid="supersedes">
                  <Trans>Supersedes:</Trans>{' '}
                  {supersedes.map((gap) => (
                    <button key={gap.id} type="button" className="button is-quiet" data-testid={`supersedes-${gap.id}`} onClick={() => { setFilter('all'); setSelectedId(gap.id); }}>
                      <bdi>{gap.title}</bdi>
                    </button>
                  ))}
                </p>
              )}
              <LazyBoundary label={t`the cited answer`} variant="notice">
                <CitedAnswerLazy
                  text={selected.body}
                  citations={citationViews}
                  titleOf={titleOf}
                  {...(onOpenPassage === undefined ? {} : { onOpen: (citation: RecordCitationView) => onOpenPassage(citation) })}
                  statusOf={statusOf}
                />
              </LazyBoundary>
              <div className="research-record-actions">
                {onContinueFromRecord === undefined ? null : (
                  <Button type="button" data-testid="continue-from-record" onClick={() => onContinueFromRecord(selected)}><Trans>Continue from here</Trans></Button>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
