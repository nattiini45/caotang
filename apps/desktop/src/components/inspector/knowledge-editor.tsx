/**
 * The knowledge part of a scene's declarations (../inspector/scene-meta-section.tsx): which character learns which fact in
 * the scene and which character already knows it. Rows are written as ScenePatch links by the section's apply callback;
 * the candidates and their ordering come from app/knowledge-model.ts.
 */
import { t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { useState, type ReactNode } from 'react';
import type { KnowledgeLinkRecord, ScenePatch } from '@caotang/bus';
import type { CodexEntry } from '@caotang/store';
import { characterCandidates, pairWords } from '../../app/knowledge-model.js';
import { accessibleText } from '../../i18n/accessible-text.js';

/* lingui-set comment="Names, titles, notes and thread handles are writer content. kind is a stored document or knowledge-relation token; count is the number of mentions." */

export function KnowledgeEditor({ learns, knows, entries, facts, projectLanguage, apply }: {
  learns: readonly KnowledgeLinkRecord[];
  knows: readonly KnowledgeLinkRecord[];
  entries: readonly CodexEntry[];
  facts: readonly { readonly id: string; readonly text: string }[];
  /** The project language, which orders the character names (D9). */
  projectLanguage: string | undefined;
  apply: (patch: ScenePatch) => void;
}): ReactNode {
  useLingui();
  const characters = characterCandidates(entries, projectLanguage);
  const readyToDeclare = characters.length > 0 && facts.length > 0;
  return (
    <div className="scene-chips scene-knowledge" data-testid="scene-knowledge">
      <p className="field-label"><Trans>Knowledge</Trans></p>
      {readyToDeclare ? null : <p className="field-note">{facts.length === 0 ? t`Add a fact in the Knowledge list of the Findings tab first.` : t`Add a character to the codex first.`}</p>}
      <KnowledgeRowEditor kind="learns" links={learns} characters={characters} entries={entries} facts={facts} enabled={readyToDeclare} onAdd={(link) => apply({ learns_add: [link] })} onRemove={(link) => apply({ learns_remove: [link] })} />
      <KnowledgeRowEditor kind="knows" links={knows} characters={characters} entries={entries} facts={facts} enabled={readyToDeclare} onAdd={(link) => apply({ knows_add: [link] })} onRemove={(link) => apply({ knows_remove: [link] })} />
    </div>
  );
}

function KnowledgeRowEditor({ kind, links, characters, entries, facts, enabled, onAdd, onRemove }: {
  kind: 'learns' | 'knows';
  links: readonly KnowledgeLinkRecord[];
  characters: readonly CodexEntry[];
  entries: readonly CodexEntry[];
  facts: readonly { readonly id: string; readonly text: string }[];
  enabled: boolean;
  onAdd: (link: KnowledgeLinkRecord) => void;
  onRemove: (link: KnowledgeLinkRecord) => void;
}): ReactNode {
  useLingui();
  const [entryId, setEntryId] = useState('');
  const [factId, setFactId] = useState('');
  const label = kind === 'learns' ? t`Learns` : t`Knows`;
  return (
    <div className="knowledge-row">
      <p className="field-label">{label}</p>
      <ul className="keyword-list" aria-label={accessibleText(label)}>
        {links.length === 0 ? <li className="field-note"><Trans>None declared.</Trans></li> : null}
        {links.map((link) => {
          const words = pairWords(link, entries, facts);
          return (
            <li key={`${link.entryId}:${link.factId}`} className="chip chip-keyword">
              <span>{words}</span>
              <button type="button" className="chip-remove" aria-label={accessibleText(kind === 'learns' ? t`Stop declaring ${{ words }} under Learns` : t`Stop declaring ${{ words }} under Knows`)} onClick={() => onRemove(link)}>×</button>
            </li>
          );
        })}
      </ul>
      {enabled ? (
        <div className="knowledge-pick">
          <select aria-label={kind === 'learns' ? t`Character who learns` : t`Character who knows`} value={entryId} onChange={(event) => setEntryId(event.target.value)}>
            <option value=""><Trans>Choose a character…</Trans></option>
            {characters.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
          </select>
          <select aria-label={kind === 'learns' ? t`Fact learned` : t`Fact known`} value={factId} onChange={(event) => setFactId(event.target.value)}>
            <option value=""><Trans>Choose a fact…</Trans></option>
            {facts.map((fact) => <option key={fact.id} value={fact.id}>{fact.text}</option>)}
          </select>
          <button type="button" disabled={entryId === '' || factId === ''} aria-label={kind === 'learns' ? t`Add to Learns` : t`Add to Knows`} onClick={() => {
            onAdd({ entryId, factId });
            setEntryId('');
            setFactId('');
          }}><Trans>Add</Trans></button>
        </div>
      ) : null}
    </div>
  );
}
