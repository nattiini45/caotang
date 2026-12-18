/** The import preview's sections below the panes (import-preview.md): the rows grid, the field mapping, the codex rows, the reader's options and the report. */

/* lingui-set comment="The import preview's sections. Interpolated values: column, key and name are a column, a field or a codex row; samples are sample values; count is a number of values or passages; scanSentence is the passages sentence." */
import type { ReactNode } from 'react';
import { plural, t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';

import { formatCount } from '../i18n/locale.js';
import {
  FIELD_TARGETS,
  networkLabel,
  type CodexAnswer,
  type FieldTarget,
  type ImportPreviewSource,
  type InjectionRow,
  type PreviewCodexRow,
  type PreviewField,
  type PreviewFlag,
  type PreviewLoss,
  type PreviewOption,
  type PreviewReportList,
  type PreviewSettings,
  type ValueAnswer,
  type VocabularyTermLike,
} from './model.js';
import { CODEX_TYPE_WORDS, FIELD_WORDS, ValueAnswers } from './preview-panes.js';

/** The writer's answers, by what they answer: a field's target, an unknown status or label, a codex row's action and type. */
export interface PreviewAnswers {
  readonly mapping: Readonly<Record<string, FieldTarget>>;
  readonly statuses: Readonly<Record<string, ValueAnswer>>;
  readonly labels: Readonly<Record<string, ValueAnswer>>;
  readonly codex: Readonly<Record<string, CodexAnswer>>;
  readonly codexTypes: Readonly<Record<string, string>>;
}

export const NO_ANSWERS: PreviewAnswers = { mapping: {}, statuses: {}, labels: {}, codex: {}, codexTypes: {} };

/** Sets one answer: `answer('mapping', 'POV', 'pov')`. */
export type Answer = <K extends keyof PreviewAnswers>(kind: K, key: string, value: PreviewAnswers[K][string]) => void;

export function RowsGrid({ grid, onChange }: { grid: ReturnType<NonNullable<ImportPreviewSource['grid']>>; onChange: (chipId: string, value: string) => void }): ReactNode {
  useLingui();
  return (
    <section className="import-preview-section" aria-label={t`Rows`}>
      <h3><Trans>Rows</Trans></h3>
      <table className="import-preview-table import-preview-grid">
        <thead>
          <tr>
            {grid.columns.map((column) => (
              <th key={column.key}>
                <div>{column.label}</div>
                {column.chipId === undefined || column.options === undefined ? null : (
                  <select aria-label={t`Column ${{ column: column.label }} becomes`} value={column.value} onChange={(event) => onChange(column.chipId as string, event.currentTarget.value)}>
                    {column.options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                  </select>
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{grid.rows.map((row, index) => <tr key={index}>{row.map((cellValue, cellIndex) => <td key={cellIndex}>{cellValue}</td>)}</tr>)}</tbody>
      </table>
    </section>
  );
}

export function FieldsSection({
  fields,
  answers,
  answer,
  unknown,
  vocabulary,
}: {
  fields: readonly PreviewField[];
  answers: PreviewAnswers;
  answer: Answer;
  unknown: { readonly statuses: readonly string[]; readonly labels: readonly string[] };
  vocabulary: { readonly statuses: readonly VocabularyTermLike[]; readonly labels: readonly VocabularyTermLike[] };
}): ReactNode {
  useLingui();
  return (
    <section className="import-preview-section" aria-label={t`Fields`}>
      <h3><Trans>Fields</Trans></h3>
      <table className="import-preview-table">
        <tbody>
          {fields.map((field) => (
            <tr key={field.key}>
              <th scope="row">{field.key}</th>
              <td className="import-preview-muted">
                {plural({ count: field.count }, { one: '# value', other: '# values' })}
                {field.samples.length === 0 ? '' : t`, e.g. ${{ samples: field.samples.slice(0, 2).join(', ') }}`}
              </td>
              <td>
                <select aria-label={t`Field ${{ key: field.key }} becomes`} value={answers.mapping[field.key] ?? 'ignore'} onChange={(event) => answer('mapping', field.key, event.currentTarget.value as FieldTarget)}>
                  {FIELD_TARGETS.map((target) => (
                    <option key={target} value={target}>
                      {FIELD_WORDS[target]()}
                    </option>
                  ))}
                </select>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <ValueAnswers kind="status" values={unknown.statuses} terms={vocabulary.statuses} answers={answers.statuses} onAnswer={(value, picked) => answer('statuses', value, picked)} />
      <ValueAnswers kind="label" values={unknown.labels} terms={vocabulary.labels} answers={answers.labels} onAnswer={(value, picked) => answer('labels', value, picked)} />
    </section>
  );
}

export function CodexSection({
  rows,
  colliding,
  decided,
  types,
  answer,
}: {
  rows: readonly PreviewCodexRow[];
  colliding: ReadonlySet<string>;
  /** Each row's answer: the writer's, or the one it starts with. */
  decided: Readonly<Record<string, CodexAnswer>>;
  types: Readonly<Record<string, string>>;
  answer: Answer;
}): ReactNode {
  useLingui();
  return (
    <section className="import-preview-section" aria-label={t`Codex rows`}>
      <h3><Trans>Codex</Trans></h3>
      <table className="import-preview-table">
        <tbody>
          {rows.map((row) => {
            const chosen = decided[row.id] ?? { action: 'import' };
            return (
              <tr key={row.id}>
                <th scope="row">
                  {row.name}
                  {colliding.has(row.id) ? <span className="import-preview-warn"><Trans> already in the codex</Trans></span> : null}
                  {row.includePolicy === 'manual' ? <span className="import-preview-warn"><Trans> — Manual: never sent by detection alone</Trans></span> : null}
                </th>
                <td>
                  <select aria-label={t`Type of ${{ name: row.name }}`} value={types[row.id] ?? row.type} onChange={(event) => answer('codexTypes', row.id, event.currentTarget.value)}>
                    {Object.entries(CODEX_TYPE_WORDS).map(([type, word]) => (
                      <option key={type} value={type}>
                        {word()}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  <select
                    aria-label={t`What to do with ${{ name: row.name }}`}
                    value={chosen.action}
                    onChange={(event) => {
                      const action = event.currentTarget.value as CodexAnswer['action'];
                      answer('codex', row.id, action === 'rename' ? { action, name: `${row.name} (imported)` } : { action });
                    }}
                  >
                    <option value="import" disabled={colliding.has(row.id)}>
                      <Trans>Import</Trans>
                    </option>
                    <option value="skip"><Trans>Skip</Trans></option>
                    <option value="rename"><Trans>Rename</Trans></option>
                    <option value="page" disabled={row.page === undefined}>
                      <Trans>Import as page only</Trans>
                    </option>
                  </select>
                  {chosen.action === 'rename' ? (
                    <input type="text" aria-label={t`New name for ${{ name: row.name }}`} value={chosen.name} onChange={(event) => answer('codex', row.id, { action: 'rename', name: event.currentTarget.value })} />
                  ) : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

export function OptionsSection({ options, settings, onToggle }: { options: readonly PreviewOption[]; settings: PreviewSettings; onToggle: (id: string, checked: boolean) => void }): ReactNode {
  useLingui();
  return (
    <fieldset className="import-preview-section import-preview-options">
      <legend><Trans>Options</Trans></legend>
      {options.map((option) => (
        <label key={option.id}>
          <input type="checkbox" checked={settings.options[option.id] ?? false} onChange={(event) => onToggle(option.id, event.currentTarget.checked)} />
          {networkLabel(option)}
          {option.detail === undefined ? null : (
            <>
              {' '}
              <span className="import-preview-muted">{option.detail}</span>
            </>
          )}
        </label>
      ))}
    </fieldset>
  );
}

export function ReportSection({
  lists,
  losses,
  flags,
  scan,
  onFix,
  onSelect,
}: {
  lists: readonly PreviewReportList[];
  losses: readonly PreviewLoss[];
  flags: readonly PreviewFlag[];
  scan: { readonly total: number; readonly rows: readonly InjectionRow[] };
  onFix: (fix: NonNullable<PreviewFlag['fix']>) => void;
  onSelect: (nodeId: string) => void;
}): ReactNode {
  useLingui();
  const scanSentence = plural({ count: scan.total }, { one: '# passage reads like instructions to an AI.', other: '# passages read like instructions to an AI.' });
  return (
    <section className="import-preview-section import-preview-report" aria-label={t`Report`}>
      <h3><Trans>Report</Trans></h3>
      {lists.map((list) => (
        <div key={list.label}>
          {list.heading === '' ? null : <h4>{list.heading}</h4>}
          <ul aria-label={list.label}>
            {list.lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      ))}
      {losses.length === 0 ? null : (
        <ul aria-label={t`What the import cannot keep`}>
          {losses.map((loss) => (
            <li key={`${loss.message}-${loss.blockIndex ?? ''}`}>
              {loss.count === undefined ? '' : `${formatCount(loss.count)} × `}
              {loss.message}
            </li>
          ))}
        </ul>
      )}
      {flags.length === 0 ? null : (
        <ul aria-label={t`Checks`}>
          {flags.map((flag) => (
            <li key={flag.message}>
              ⚠ {flag.message}{' '}
              {flag.fix === undefined ? null : (
                <button type="button" className="button is-quiet" onClick={() => flag.fix !== undefined && onFix(flag.fix)}>
                  {flag.fix.label}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {scan.total === 0 ? (
        <p className="import-preview-muted"><Trans>No passage reads like instructions to an AI.</Trans></p>
      ) : (
        <>
          <p>
            <Trans>{scanSentence} The text is imported as it is; read it before you ask the agent to work from it.</Trans>
          </p>
          <ul aria-label={t`Passages that read like instructions to an AI`}>
            {scan.rows.map((row, index) => (
              <li key={`${row.nodeId}-${index}`}>
                {row.nodeId === '' ? (
                  row.where
                ) : (
                  <button type="button" className="button is-quiet" onClick={() => onSelect(row.nodeId)}>
                    {row.where}
                  </button>
                )}
                : “{row.excerpt}”
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
