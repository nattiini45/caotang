/**
 * The Citation evidence picker of sources-and-evidence.md §5.3: when a citation is ambiguous, its chip opens
 * this list — every occurrence of the quote in the projection, in page order, each with the page number and
 * one line of context before and after. The list is capped at twenty shown and says so, it is one tab stop
 * (the Listbox's manual activation), and Enter chooses. Choosing writes the anchor as a `citation` annotation
 * so the choice is project data and the next check is exact — the caller owns that write.
 */

/* lingui-set comment="The citation evidence picker: number is a page number, shown and total are occurrence counts." */
import { useRef, type ReactNode } from 'react';
import { t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { Listbox, ListboxItem } from '@ui-sdk/react/listbox';

import { UserText } from '../i18n/UserText.js';
import { formatCount } from '../i18n/locale.js';
import { Modal, useModalDialog } from './modal.js';
import { PICKER_SHOWN_CAP, type EvidenceOccurrence } from './citation-evidence.js';
import './citation-evidence.css';

export function CitationEvidencePicker({ sourceTitle, quote, occurrences, onChoose, onClose, variant = 'settle' }: {
  readonly sourceTitle: string;
  readonly quote: string;
  readonly occurrences: readonly EvidenceOccurrence[];
  /** The choice is the occurrence's page and span in the joined projection text; the caller owns what it means — the
   * chip's settlement writes the annotation, the manuscript's lookup only opens the passage (§5.6). */
  readonly onChoose: (occurrence: EvidenceOccurrence) => void;
  readonly onClose: () => void;
  /** `settle` is the ambiguous chip's choice, which writes the anchor; `locate` is the manuscript's lookup, which only opens. */
  readonly variant?: 'settle' | 'locate';
}): ReactNode {
  useLingui();
  const dialog = useRef<HTMLDialogElement>(null);
  useModalDialog(dialog);
  const shown = occurrences.slice(0, PICKER_SHOWN_CAP);
  return (
    <Modal ref={dialog} className="citation-evidence" aria-label={t`Citation evidence`} data-testid="citation-evidence-picker" onCancel={onClose}>
      <header className="citation-evidence-head">
        <h3><Trans>Citation evidence</Trans></h3>
        <button type="button" className="button" onClick={onClose} data-testid="citation-evidence-close"><Trans>Close</Trans></button>
      </header>
      <p className="citation-evidence-intro muted">
        {variant === 'settle' ? (
          <Trans>Which passage does the citation mean? Choosing one keeps it as the citation's anchor.</Trans>
        ) : (
          <Trans>Which passage does the citation mean? Choosing one opens it in the reader.</Trans>
        )}
      </p>
      {variant === 'locate' ? null : <blockquote className="citation-evidence-quote"><UserText value={quote} /></blockquote>}
      {occurrences.length <= shown.length ? null : (
        <p className="muted">{t`Showing ${{ shown: formatCount(shown.length) }} of ${{ total: formatCount(occurrences.length) }} occurrences.`}</p>
      )}
      <Listbox
        aria-label={t`Occurrences of the quoted passage`}
        activation="manual"
        value={null}
        className="citation-evidence-list"
        onValueChange={(value) => {
          if (typeof value !== 'string') return;
          const hit = shown[Number(value)];
          if (hit !== undefined) onChoose(hit);
        }}
      >
        {shown.map((hit, index) => (
          <ListboxItem key={`${hit.page}:${hit.from}`} value={String(index)} className="citation-evidence-hit" data-testid="citation-evidence-hit">
            <span className="citation-evidence-page">{t`Page ${{ number: formatCount(hit.page) }}`} — <UserText value={sourceTitle} /></span>
            {hit.before === undefined ? null : <span className="citation-evidence-context"><UserText value={hit.before} /></span>}
            {hit.line === undefined ? null : <span className="citation-evidence-line"><UserText value={hit.line} /></span>}
            {hit.after === undefined ? null : <span className="citation-evidence-context"><UserText value={hit.after} /></span>}
          </ListboxItem>
        ))}
      </Listbox>
    </Modal>
  );
}
