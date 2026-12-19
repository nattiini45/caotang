/**
 * One codex entry's editor (../CodexPanel.tsx): its header with its type and origin, every field in order, the lazy
 * details, external-references and relations views, its keywords, attachments and visual references, and the list of the
 * documents it appears in with click-through to the first mention. Each field change is one codex.upsert command, each
 * attachment change one codex.attach; a refusal is reported and the field keeps the stored value.
 */
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import type { ReactNode } from 'react';
import type { CodexEntry, CodexIncludePolicy } from '@caotang/store';
import { CODEX_INCLUDE_POLICIES, CODEX_TYPES } from '@caotang/store';
import type { CodexUpsertOp } from '@caotang/bus';
import {
  CODEX_ALIASES_MAX,
  CODEX_ALIAS_CHARS_MAX,
  CODEX_EXCLUDE_CHARS_MAX,
  CODEX_EXCLUDE_MAX,
} from '@caotang/bus';
import { appearancesOf, policyHelp, policyLabel, typeLabel } from '../../app/codex-model.js';
import type { ProjectSession } from '../../app/session.js';
import { attachEntry, saveEntry } from '../actions.js';
import { LazyBoundary, lazyView } from '../lazy-view.js';
import { KEYWORDS_MAX, KEYWORD_CHARS_MAX } from '../Inspector.js';
import { formatCount, useReport } from '../shared.js';
import { ChipField, DescriptionField, NameField } from './fields.js';
import { appearsText, firstMentionIn, labelsOf, originLabel, refusal } from './helpers.js';
import { AttachmentsField, VisualRefsField } from './linked-fields.js';

/* lingui-set comment="The codex. Interpolated values: item, name, title and value are the writer's own text; field names a field; limit and itemLimit are counts; mentions and documents are counts grouped for the formatter locale." */

const CodexDetails = lazyView(() => import('../CodexDetails.js').then((module) => ({ default: module.CodexDetails })));
const CodexReferences = lazyView(() => import('../CodexReferences.js').then((module) => ({ default: module.CodexReferences })));
const CodexRelations = lazyView(() => import('../CodexRelations.js').then((module) => ({ default: module.CodexRelations })));

export function CodexEntryEditor({
  session,
  entry,
  onBack,
  onOpenEntry,
  onOpenDocument,
}: {
  session: ProjectSession;
  entry: CodexEntry;
  onBack: () => void;
  /** Opens another entry in this panel: a writer following a relation (codex.md §2.3). */
  onOpenEntry: (entryId: string) => void;
  onOpenDocument: (docId: string, offset?: number) => void;
}): ReactNode {
  useLingui();
  const report = useReport();
  const entries = session.mentions.entriesOf(session.state);
  const appearances = appearancesOf(session.state, entry.id, session.mentions, entries);
  const mentionCount = appearances.reduce((sum, appearance) => sum + appearance.count, 0);
  const contentLang = session.state.manifest.project.language;

  /** One `codex.upsert` update that names only what it changes. A refusal is said, and the field keeps the stored value. */
  const change = (patch: Omit<CodexUpsertOp, 'action' | 'id'>): boolean => {
    const outcome = saveEntry(session, { action: 'update', id: entry.id, ...patch });
    if (!outcome.ok) {
      report({ text: refusal(outcome.error), tone: 'error' });
      return false;
    }
    return true;
  };

  const attachTo = (nodeId: string): void => {
    const outcome = attachEntry(session, entry.id, [nodeId], []);
    if (!outcome.ok) report({ text: refusal(outcome.error), tone: 'error' });
  };

  const detach = (nodeId: string): void => {
    const outcome = attachEntry(session, entry.id, [], [nodeId]);
    if (!outcome.ok) report({ text: refusal(outcome.error), tone: 'error' });
  };
  const detailFields = session.state.manifest.codexDetailFields ?? [];
  const types = new Set<string>([...CODEX_TYPES, entry.type, ...detailFields.map((field) => field.type)]);

  return (
    <div className="codex codex-entry">
      <div className="codex-toolbar">
        <button type="button" className="button is-quiet" onClick={onBack}>
          <Trans>← All entries</Trans>
        </button>
      </div>

      <header className="codex-entry-head">
        <p className="eyebrow">
          {typeLabel(entry.type, labelsOf(session))} · {originLabel(entry)}
        </p>
        <h2 className="codex-entry-title" lang={contentLang} dir="auto">{entry.name}</h2>
      </header>

      <NameField value={entry.name} onCommit={(name) => change({ name })} />

      <section className="inspector-section" aria-label={t`Type and include policy`}>
        <label className="field-label" htmlFor={`codex-type-${entry.id}`}>
          <Trans>Type</Trans>
        </label>
        <select
          id={`codex-type-${entry.id}`}
          className="codex-select"
          value={entry.type}
          onChange={(event) => change({ type: event.target.value })}
        >
          {[...types].map((type) => (
            <option key={type} value={type}>
              {typeLabel(type, labelsOf(session))}
            </option>
          ))}
        </select>

        <fieldset className="policy">
          <legend className="field-label"><Trans>Include</Trans></legend>
          <div className="policy-options">
            {CODEX_INCLUDE_POLICIES.map((policy: CodexIncludePolicy) => (
              <label key={policy} className={`policy-option${entry.includePolicy === policy ? ' is-chosen' : ''}`}>
                <input
                  type="radio"
                  name={`policy-${entry.id}`}
                  value={policy}
                  checked={entry.includePolicy === policy}
                  onChange={() => change({ includePolicy: policy })}
                />
                {policyLabel(policy)}
              </label>
            ))}
          </div>
          <p className="field-help">{policyHelp(entry.includePolicy)}</p>
        </fieldset>

        <label className="check">
          <input
            type="checkbox"
            checked={entry.caseSensitive}
            onChange={(event) => change({ caseSensitive: event.target.checked })}
          />
          <Trans>Match case</Trans>
        </label>
      </section>

      <ChipField
        label={t`Aliases`}
        items={entry.aliases}
        limit={CODEX_ALIASES_MAX}
        itemLimit={CODEX_ALIAS_CHARS_MAX}
        placeholder={t`Add an alias and press Enter`}
        help={t`Other names it is called. Matched the way the name is.`}
        onChange={(aliases) => change({ aliases })}
      />

      <ChipField
        label={t`Exclude phrases`}
        items={entry.exclude}
        limit={CODEX_EXCLUDE_MAX}
        itemLimit={CODEX_EXCLUDE_CHARS_MAX}
        placeholder={t`Add a phrase and press Enter`}
        help={t`A mention inside one of these phrases is not counted.`}
        onChange={(exclude) => change({ exclude })}
      />

      <DescriptionField entry={entry} onCommit={(description) => change({ description })} />

      <LazyBoundary label={t`Details`}>
        <CodexDetails entry={entry} fields={detailFields} onValue={(key, value) => change({ details: { [key]: value } })}
          onDefine={(detailField) => {
            const outcome = session.dispatch('codex.upsert', {
              detailField,
              entries: detailField.type === entry.type ? [] : [{ action: 'update', id: entry.id, type: detailField.type }],
            });
            if (!outcome.ok) report({ text: refusal(outcome.error), tone: 'error' });
            return outcome.ok;
          }}
        />
      </LazyBoundary>

      <LazyBoundary label={t`External references`}>
        <CodexReferences records={entry.references ?? []} onEdit={(edit) => change({ referenceEdits: [edit] })} />
      </LazyBoundary>

      <LazyBoundary label={t`Relations`}>
        <CodexRelations entry={entry} entries={entries} onEdit={(edit) => change({ relationEdits: [edit] })} onOpen={onOpenEntry} />
      </LazyBoundary>

      <ChipField
        label={t`Keywords`}
        items={entry.keywords}
        limit={KEYWORDS_MAX}
        itemLimit={KEYWORD_CHARS_MAX}
        placeholder={t`Add a keyword and press Enter`}
        help={t`For you. Never sent to the model.`}
        onChange={(keywords) => change({ keywords })}
      />

      <AttachmentsField session={session} entry={entry} onAttach={attachTo} onDetach={detach} />

      <VisualRefsField session={session} entry={entry} onChange={(visualRefs) => change({ visualRefs })} />

      <section className="codex-section" aria-label={t`Appears in`}>
        <h3 className="field-label"><Trans>Appears in</Trans></h3>
        {appearances.length === 0 ? (
          <p className="field-help">
            <Trans>No mentions yet. A mention is found when the name or an alias is written into a scene.</Trans>
          </p>
        ) : (
          <>
            <p className="field-help">
              {appearsText(mentionCount, appearances.length)}
            </p>
            <ul className="codex-rows">
              {appearances.map((appearance) => (
                <li key={appearance.docId}>
                  <button
                    type="button"
                    className="codex-row is-appearance"
                    onClick={() => onOpenDocument(appearance.docId, firstMentionIn(session, appearance.docId, entry.id))}
                  >
                    <span className="codex-row-name" lang={contentLang} dir="auto">{appearance.title}</span>
                    <span className="codex-row-count">{formatCount(appearance.count)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    </div>
  );
}
