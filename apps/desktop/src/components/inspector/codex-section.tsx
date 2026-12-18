/**
 * The codex section of the inspector (../InspectorSections.tsx): the codex entries attached to the selected node, the
 * chooser that attaches another one, and — for a document — the entries mentioned in its text. Attaching and detaching go
 * through the command bus; a mention chip asks the inspector to open that entry in the codex.
 */
import { plural, select, t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import type { ReactNode } from 'react';
import type { CodexEntry, TreeNode } from '@caotang/store';
import { attachEntry, succeeded } from '../actions.js';
import { accessibleText } from '../../i18n/accessible-text.js';
import { UserText } from '../../i18n/UserText.js';
import type { ProjectSession } from '../../app/session.js';
import { useReport, useSession } from '../shared.js';
import { byNameOf } from './by-name.js';

/* lingui-set comment="Names, titles, notes and thread handles are writer content. kind is a stored document or knowledge-relation token; count is the number of mentions." */

export function CodexSection({ session, node, onOpenCodex }: {
  session: ProjectSession;
  node: TreeNode;
  onOpenCodex?: (entryId: string) => void;
}): ReactNode {
  useSession(session);
  useLingui();
  const report = useReport();
  const entries = session.mentions.entriesOf(session.state);
  const attached = entries.filter((entry) => entry.attachments.includes(node.id));
  const available = entries.filter((entry) => !entry.attachments.includes(node.id)).sort(byNameOf(session.state.manifest.project.language));
  const mentions = node.type === 'document' ? entries.map((entry) => ({ entry, count: session.mentions.countsIn(session.state, node.id, entries).get(entry.id) ?? 0 })).filter((row) => row.count > 0) : [];
  const lang = session.state.manifest.project.language;
  const attach = (entry: CodexEntry): void => void succeeded(attachEntry(session, entry.id, [node.id], []), report);
  const detach = (entry: CodexEntry): void => void succeeded(attachEntry(session, entry.id, [], [node.id]), report);
  const kind = node.type;
  return (
    <section className="inspector-section codex-section" aria-labelledby="inspector-codex-label" data-testid="inspector-codex">
      <h3 id="inspector-codex-label" className="field-label"><Trans>Codex</Trans></h3>
      <ul className="keyword-list codex-attached" aria-label={t`Attached codex entries`}>
        {attached.length === 0 ? <li className="field-note"><Trans>Nothing is attached here.</Trans></li> : null}
        {attached.map((entry) => (
          <li key={entry.id} className="chip chip-codex" data-codex-attached={entry.name}>
            <span><UserText value={entry.name} lang={lang} /></span>
            <button type="button" className="chip-remove" aria-label={accessibleText(t`Detach ${{ name: entry.name }}`)} onClick={() => detach(entry)}>×</button>
          </li>
        ))}
      </ul>
      {available.length > 0 ? (
        <label className="codex-attach">
          <span className="field-note">{select(kind, { document: 'Attach an entry to this document', other: 'Attach an entry to this folder' })}</span>
          <select aria-label={t`Attach a codex entry`} value="" onChange={(event) => {
            const entry = available.find((candidate) => candidate.id === event.target.value);
            if (entry !== undefined) attach(entry);
          }}>
            <option value=""><Trans>Choose an entry…</Trans></option>
            {available.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
          </select>
        </label>
      ) : null}
      {node.type === 'document' ? (
        <div className="codex-mentions">
          <p className="field-label"><Trans>Mentioned in this document</Trans></p>
          {mentions.length === 0 ? <p className="field-note"><Trans>No codex entry is mentioned here.</Trans></p> : null}
          <ul className="mention-chips" aria-label={t`Mentioned codex entries`}>
            {mentions.map(({ entry, count }) => (
              <li key={entry.id}>
                <button type="button" className="chip mention-chip" data-mention={entry.name} aria-label={accessibleText(t`Show in the codex: ${{ name: entry.name }}, mentioned here ${plural(count, { one: '# time', other: '# times' })}`)} onClick={() => onOpenCodex?.(entry.id)}>
                  <span><UserText value={entry.name} lang={lang} /></span><span className="mention-count">{count}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
