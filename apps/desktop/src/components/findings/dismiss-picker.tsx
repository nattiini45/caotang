/**
 * The Findings tab's dismissal picker: why a finding is not a problem, an optional note, and the
 * Dismiss finding action. Takes the first reason's focus when it opens. Mounted by
 * `components/FindingsPanel.tsx`.
 */
/* lingui-set comment="Counts describe findings, citations, documents or model calls. Dates are formatted timestamps. Titles, evidence, errors and model notes are supplied values, not translated prose." */

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { validateDismissal } from '@caotang/coherence';
import { NOTE_LIMIT, dismissalReasons, findingMessageText, type FindingView, type ReasonView } from '../../app/findings-model.js';
import { accessibleText } from '../../i18n/accessible-text.js';

export function DismissPicker({ finding, onCancel, onDismiss }: {
  finding: FindingView;
  onCancel: () => void;
  onDismiss: (reason: string, note: string) => void;
}): ReactNode {
  useLingui();
  const [reason, setReason] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const message = findingMessageText(finding);
  const [complaint, setComplaint] = useState<'reason' | 'note' | null>(null);
  const reasons: ReasonView[] = dismissalReasons();
  const chosen = reasons.find((candidate) => candidate.id === reason);
  const firstReason = useRef<HTMLInputElement>(null);
  useEffect(() => { firstReason.current?.focus(); }, []);
  return (
    <section className="finding-dismiss" role="dialog" aria-label={t`Dismiss the finding: ${{ message: accessibleText(message) }}`} data-testid="dismiss-picker" onKeyDown={(event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      onCancel();
    }}>
      <fieldset className="dismiss-reasons">
        <legend><Trans>Why is this not a problem?</Trans></legend>
        {reasons.map((candidate, index) => (
          <label key={candidate.id} className="dismiss-reason">
            <input ref={index === 0 ? firstReason : undefined} type="radio" name="dismiss-reason" value={candidate.id} checked={reason === candidate.id} onChange={() => { setReason(candidate.id); setComplaint(null); }} />
            <span>{candidate.label}</span>
            {candidate.tooltip !== undefined ? <span className="field-note dismiss-tooltip">{candidate.tooltip}</span> : null}
          </label>
        ))}
      </fieldset>
      {chosen?.crossLink !== undefined ? <p className="field-note">{chosen.crossLink}</p> : null}
      {finding.checkId === 'timeline.gap' ? <p className="field-note" data-testid="dismiss-check-cross-link"><Trans>Declare a time skip on one of these scenes instead.</Trans></p> : null}
      <label className="dismiss-note">
        <span><Trans>Note (optional)</Trans></span>
        <textarea rows={2} maxLength={NOTE_LIMIT} value={note} onChange={(event) => setNote(event.target.value)} aria-label={t`Dismissal note`} />
      </label>
      {complaint !== null ? <p className="form-message is-error" role="alert">{complaint === 'reason' ? t`Choose a reason from the picker.` : t`Keep the dismissal note to ${{ limit: NOTE_LIMIT }} characters or fewer.`}</p> : null}
      <div className="finding-actions">
        <button type="button" className="button is-quiet" onClick={onCancel}><Trans>Cancel</Trans></button>
        <button type="button" className="button is-primary" disabled={reason === null} onClick={() => {
          const check = validateDismissal(reason, note);
          if (!check.ok) {
            setComplaint(reason === null || !reasons.some((candidate) => candidate.id === reason) ? 'reason' : 'note');
            return;
          }
          if (reason !== null) onDismiss(reason, note);
        }}><Trans>Dismiss finding</Trans></button>
      </div>
    </section>
  );
}
