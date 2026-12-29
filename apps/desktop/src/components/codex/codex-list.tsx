/**
 * The codex list view (../CodexPanel.tsx, codex-panels §2): the search box, the type and include-policy chips (in a Filter
 * disclosure on Modern, #361), the entries grouped by type with their mention counts, the list/graph switch, and the empty
 * states. Creating an entry goes through the command bus; the graph is the one lazy view.
 */
import { useIsModern } from '../../app/use-interface.js';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { useState, type ReactNode } from 'react';
import type { CodexEntry } from '@caotang/store';
import { CODEX_TYPES } from '@caotang/store';
import { defaultTitleOf } from '@caotang/i18n';
import {
  NO_FILTER,
  POLICY_ORDER,
  groupByType,
  isFiltered,
  matchesFilter,
  policyLabel,
  totalsOf,
  typeLabel,
  uniqueName,
  type CodexFilter,
} from '../../app/codex-model.js';
import { EMPTY_STATE_INTENTS } from '../../app/empty-intents.js';
import type { ProjectSession } from '../../app/session.js';
import { saveEntry } from '../actions.js';
import { LazyBoundary, lazyView } from '../lazy-view.js';
import { EmptyState, formatCount, useReport } from '../shared.js';
import { createdEntryId, labelsOf, mentionsLabel, refusal } from './helpers.js';

/* lingui-set comment="The codex. Interpolated values: item, name, title and value are the writer's own text; field names a field; limit and itemLimit are counts; mentions and documents are counts grouped for the formatter locale." */

const CodexGraph = lazyView(() => import('../CodexGraph.js').then((module) => ({ default: module.CodexGraph })));

export function CodexList({
  session,
  entries,
  view,
  onView,
  onOpen,
  onAgentIntent,
}: {
  session: ProjectSession;
  entries: readonly CodexEntry[];
  view: 'list' | 'graph';
  onView: (view: 'list' | 'graph') => void;
  onOpen: (entryId: string) => void;
  onAgentIntent: (intent: string) => void;
}): ReactNode {
  useLingui();
  const report = useReport();
  const [filter, setFilter] = useState<CodexFilter>(NO_FILTER);
  const graph = view === 'graph' && entries.length > 0;
  const modern = useIsModern();
  const totals = totalsOf(session.state, session.mentions, entries);
  const visible = entries.filter((entry) => matchesFilter(entry, filter));
  const groups = groupByType(visible, session.state.manifest.project.language, labelsOf(session));
  const contentLang = session.state.manifest.project.language;

  const create = (): void => {
    const name = uniqueName(entries, defaultTitleOf('entry', session.state.manifest.project.language));
    const outcome = saveEntry(session, { action: 'create', name, type: 'character' });
    if (!outcome.ok) {
      report({ text: refusal(outcome.error), tone: 'error' });
      return;
    }
    const id = createdEntryId(outcome);
    if (id !== undefined) onOpen(id);
  };

  const toggle = <T extends string>(set: ReadonlySet<T>, value: T): Set<T> => {
    const next = new Set(set);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    return next;
  };

  const chipRows = (
    <>
      <div className="codex-chips" role="group" aria-label={t`Filter by type`}>
        {CODEX_TYPES.map((type) => (
          <button
            key={type}
            type="button"
            className="chip-toggle"
            aria-pressed={filter.types.has(type)}
            onClick={() => setFilter({ ...filter, types: toggle(filter.types, type) })}
          >
            {typeLabel(type, labelsOf(session))}
          </button>
        ))}
      </div>
      <div className="codex-chips" role="group" aria-label={t`Filter by include policy`}>
        {POLICY_ORDER.map((policy) => (
          <button
            key={policy}
            type="button"
            className={`chip-toggle is-policy-${policy}`}
            aria-pressed={filter.policies.has(policy)}
            onClick={() => setFilter({ ...filter, policies: toggle(filter.policies, policy) })}
          >
            {policyLabel(policy)}
          </button>
        ))}
      </div>
    </>
  );

  return (
    <div className="codex">
      {/* With no entries the empty state below carries the one action, so the toolbar does not repeat it. */}
      {entries.length > 0 ? (
        <div className="codex-toolbar">
          <button type="button" className="button is-primary" onClick={create}>
            <Trans>New entry</Trans>
          </button>
          <div className="codex-view-switch" role="group" aria-label={t`Codex view`}>
            <button type="button" className="button is-quiet" aria-pressed={view === 'list'} onClick={() => onView('list')}>
              <Trans>List</Trans>
            </button>
            <button type="button" className="button is-quiet" aria-pressed={view === 'graph'} onClick={() => onView('graph')}>
              <Trans>Graph</Trans>
            </button>
          </div>
        </div>
      ) : null}

      {graph ? (
        <LazyBoundary label={t`the graph`}>
          <CodexGraph entries={entries} onOpen={onOpen} />
        </LazyBoundary>
      ) : (
        <>
      <input
        type="search"
        className="codex-search"
        aria-label={t`Search the codex`}
        placeholder={t`Search names, aliases and descriptions`}
        value={filter.query}
        onChange={(event) => setFilter({ ...filter, query: event.target.value })}
      />

      {/* Modern keeps the ten chips in a Filter disclosure, with the count of chips on (#361); Classic shows them as they are. */}
      {modern ? (
        <details className="codex-filter">
          {/* The count of chips on is drawn from data-on by CSS, and hidden at 0. */}
          <summary data-on={filter.types.size + filter.policies.size}>{t`Filter`}</summary>
          {chipRows}
        </details>
      ) : (
        chipRows
      )}

      {entries.length === 0 ? (
        <EmptyState
          title={t`The codex is empty`}
          actions={
            <>
              <button type="button" className="button is-primary" onClick={create}>
                <Trans>New entry</Trans>
              </button>
              <button type="button" className="button" onClick={() => onAgentIntent(EMPTY_STATE_INTENTS.codexSeed)}>
                <Trans>Let the agent draft entries from your manuscript</Trans>
              </button>
            </>
          }
        >
          <Trans>Characters, places and lore that recur in the prose are kept here. Their mentions are found as you write.</Trans>
        </EmptyState>
      ) : groups.length === 0 ? (
        <EmptyState
          title={t`No entries match`}
          actions={
            isFiltered(filter) ? (
              <button type="button" className="button" onClick={() => setFilter(NO_FILTER)}>
                Clear the search and filters
              </button>
            ) : null
          }
        >
          <Trans>Nothing in the codex matches the search or the chips.</Trans>
        </EmptyState>
      ) : (
        <section className="codex-groups" aria-label={t`Codex entries`}>
          {groups.map((group) => (
            <div key={group.type} className="codex-group">
              <h3 className="codex-group-title">
                {group.label} <span className="codex-group-count">{formatCount(group.entries.length)}</span>
              </h3>
              <ul className="codex-rows">
                {group.entries.map((entry) => {
                  const mentions = totals.get(entry.id) ?? 0;
                  return (
                    <li key={entry.id}>
                      <button type="button" className="codex-row" onClick={() => onOpen(entry.id)}>
                        <span className="codex-row-name" lang={contentLang} dir="auto">{entry.name}</span>
                        <span className={`codex-row-policy is-${entry.includePolicy}`}>
                          {policyLabel(entry.includePolicy)}
                        </span>
                        <span className="codex-row-count">{mentionsLabel(mentions)}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </section>
      )}
        </>
      )}
    </div>
  );
}
