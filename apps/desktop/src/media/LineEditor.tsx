/** The shared line editor: one input for one parser-identified script span, with the line's existing stable id shown beside it. */

import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { Input } from '@ui-sdk/react/input';
import { useState, type ReactNode } from 'react';

import type { LineEditSection } from './line-edit-model.js';

export interface LineEditorProps {
  readonly sections: readonly LineEditSection[];
  readonly onEdit: (line: number, text: string, role: string) => boolean;
}

function roleLabel(role: string): string {
  if (role === 'cue') return t`Cue`;
  if (role === 'speech') return t`Speech`;
  if (role === 'narration') return t`Narration`;
  if (role === 'choice') return t`Choice`;
  if (role === 'line') return t`Line`;
  return t`Text`;
}

function LineInput({ row, onEdit }: { readonly row: LineEditSection['rows'][number]; readonly onEdit: LineEditorProps['onEdit'] }): ReactNode {
  const [text, setText] = useState(row.text);
  const [seen, setSeen] = useState(row.text);
  if (row.text !== seen) {
    setSeen(row.text);
    setText(row.text);
  }
  return (
    <Input
      className="line-edit-input"
      aria-label={t`Line ${{ line: row.line }}`}
      dir="auto"
      value={text}
      onValueChange={(next) => {
        setText(next);
        if (!onEdit(row.line, next, row.role)) setText(row.text);
      }}
    />
  );
}

export function LineEditor({ sections, onEdit }: LineEditorProps): ReactNode {
  useLingui();
  if (sections.length === 0) {
    return <p className="muted"><Trans>No line in this script yet. Add one in the source, then edit its words here.</Trans></p>;
  }
  return (
    <div className="line-editor">
      {sections.map((section) => (
        <section key={section.id} className="line-edit-section" aria-label={section.title || undefined}>
          {section.title === '' ? null : <h3 className="field-label line-edit-heading">{section.title}</h3>}
          <ol className="line-edit-list">
            {section.rows.map((row) => (
              <li key={row.key} className="line-edit-row">
                <span className="chip chip-label line-edit-role">{roleLabel(row.role)}</span>
                {row.label === undefined ? null : <span className="chip line-edit-speaker" dir="auto">{row.label}</span>}
                <LineInput row={row} onEdit={onEdit} />
                {row.lineId === undefined ? null : <code className={`line-edit-id${row.minted ? '' : ' is-unminted'}`}>{row.lineId}</code>}
              </li>
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}
