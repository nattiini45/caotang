/**
 * *Save to the research record* on a replied turn (sources-and-evidence.md §6.1): copies the answer's text and every citation the
 * turn made, with the conversation and turn ids, into a record the writer names. The record is created through the command bus
 * (`research.save`), so it is gated, logged and undoable; a saved record's button opens it in the Sources view.
 */
/* lingui-set comment="Save to the research record. title is a record title." */

import { Button } from '@ui-sdk/react/button';
import { Field, FieldError, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { useState, type ReactNode } from 'react';

import type { TurnReport } from '@caotang/harness';

import type { ProjectSession } from '../../app/session.js';
import { defaultRecordTitle, recordCitationInputOf } from '../../app/research-model.js';
import { explain } from '../actions.js';
import { useSession } from '../shared.js';

export function SaveAnswerRecord({ session, report, sessionId, intent, onOpenRecord }: {
  readonly session: ProjectSession;
  readonly report: TurnReport;
  readonly sessionId: string;
  readonly intent: string;
  readonly onOpenRecord?: (recordId: string) => void;
}): ReactNode {
  useLingui();
  useSession(session);
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [saved, setSaved] = useState<{ readonly recordId: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (report.status !== 'replied') return null;
  const citations = report.citations ?? [];
  const save = async (): Promise<void> => {
    if (title.trim() === '' || busy) return;
    setBusy(true);
    const outcome = await session.saveResearchRecord({
      kind: 'answer',
      title: title.trim(),
      body: report.text ?? report.summary,
      citations: citations.map(recordCitationInputOf),
      origin: 'agent',
      sessionId,
      turnId: report.turnId,
    });
    setBusy(false);
    if (!outcome.ok) {
      setError(explain(outcome.error));
      return;
    }
    const result = outcome.value.result as { recordId: string };
    setError(null);
    setSaved({ recordId: result.recordId });
  };
  // The saved link follows the project: undoing the save removes the record, so the link and its button go with it.
  const savedRecord = saved === null ? undefined : session.state.research?.records.find((record) => record.id === saved.recordId);
  if (saved !== null && savedRecord !== undefined) {
    return (
      <p className="muted agent-save-answer" data-testid="saved-record">
        <Trans>Saved to the research record:</Trans> <bdi>{savedRecord.title}</bdi>
        {onOpenRecord === undefined ? null : (
          <> · <button type="button" className="button is-quiet" data-testid="open-saved-record" onClick={() => onOpenRecord(saved.recordId)}><Trans>Open in the research record</Trans></button></>
        )}
      </p>
    );
  }
  if (!open) {
    return (
      <div className="agent-save-answer">
        <button
          type="button"
          className="button is-quiet"
          data-testid="save-answer-record"
          onClick={() => {
            setTitle((current) => (current !== '' ? current : defaultRecordTitle(intent, report.summary)));
            setError(null);
            setOpen(true);
          }}
        >
          <Trans>Save to the research record</Trans>
        </button>
      </div>
    );
  }
  return (
    <form className="agent-save-answer" data-testid="save-answer-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <Field>
        <FieldLabel><Trans>Record title</Trans></FieldLabel>
        <Input aria-label={t`Record title`} data-testid="save-answer-title" value={title} onChange={(event) => setTitle(event.currentTarget.value)} />
      </Field>
      {error === null ? null : <FieldError data-testid="save-answer-error">{error}</FieldError>}
      <Button type="submit" disabled={busy || title.trim() === ''}><Trans>Save record</Trans></Button>
      <Button type="button" onClick={() => setOpen(false)}><Trans>Cancel</Trans></Button>
    </form>
  );
}
