/**
 * The picture board's filter bar (pictures.md §5): each filter offers only the choices the whole registry has, read by
 * `filterChoicesOf`, so a choice never disappears because another filter hid its pictures.
 */

import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import type { ReactNode } from 'react';

import { NO_FILTERS, filtersActive, sourceLabelOf, type BoardFilters, type FilterChoices } from './picture-board-model.js';

/* lingui-set comment="The picture board. Interpolated values: title is a picture's caption or file name, a writer's own text; count and total are numbers." */

interface FilterBarProps {
  readonly idBase: string;
  readonly filters: BoardFilters;
  readonly onChange: (filters: BoardFilters) => void;
  readonly choices: FilterChoices;
  /** Whether some picture has lost its paragraph, which is when that filter is offered. */
  readonly orphans: boolean;
  readonly lang: string | undefined;
}

/** A filter that picks one of its options, or none: the first option, `any`. */
function FilterSelect({
  id,
  label,
  any,
  value,
  lang,
  options,
  onPick,
}: {
  readonly id?: string;
  readonly label: ReactNode;
  readonly any: string;
  readonly value: string | null;
  readonly lang?: string | undefined;
  readonly options: readonly { readonly value: string; readonly label: string }[];
  readonly onPick: (value: string | null) => void;
}): ReactNode {
  return (
    <label className="pb-filter">
      <span className="field-label">{label}</span>
      <select id={id} value={value ?? ''} lang={lang} onChange={(event) => onPick(event.target.value === '' ? null : event.target.value)}>
        <option value="">{any}</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function FilterCheck({ label, checked, onCheck }: { readonly label: ReactNode; readonly checked: boolean; readonly onCheck: (checked: boolean) => void }): ReactNode {
  return (
    <label className="pb-check">
      <input type="checkbox" checked={checked} onChange={(event) => onCheck(event.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

export function FilterBar({ idBase, filters, onChange, choices, orphans, lang }: FilterBarProps): ReactNode {
  const set = (patch: Partial<BoardFilters>): void => onChange({ ...filters, ...patch });
  const { tags, sources, targets, project, transcriptions } = choices;
  return (
    <div className="pb-filters" role="group" aria-label={t`Filter pictures`}>
      {transcriptions ? (
        <label className="pb-filter">
          <span className="field-label">
            <Trans>Transcription text</Trans>
          </span>
          <input
            id={`${idBase}-text`}
            type="search"
            value={filters.text}
            lang={lang}
            dir="auto"
            placeholder={t`Search transcriptions…`}
            onChange={(event) => set({ text: event.target.value })}
          />
        </label>
      ) : null}
      {tags.length === 0 ? null : (
        <FilterSelect
          id={`${idBase}-tag`}
          label={<Trans>Tag</Trans>}
          any={t`Any tag`}
          value={filters.tag}
          lang={lang}
          options={tags.map((tag) => ({ value: tag, label: tag }))}
          onPick={(tag) => set({ tag })}
        />
      )}
      {targets.length === 0 && !project ? null : (
        <FilterSelect
          label={<Trans>Placed on</Trans>}
          any={t`Anywhere`}
          value={filters.target}
          lang={lang}
          options={[...(project ? [{ value: 'project', label: t`The project` }] : []), ...targets.map((target) => ({ value: target.id, label: target.title }))]}
          onPick={(target) => set({ target })}
        />
      )}
      {sources.length === 0 ? null : (
        <FilterSelect
          label={<Trans>Source</Trans>}
          any={t`Any source`}
          value={filters.source}
          options={sources.map((source) => ({ value: source, label: sourceLabelOf(source) }))}
          onPick={(source) => set({ source: source as BoardFilters['source'] })}
        />
      )}
      <FilterCheck label={<Trans>Unused</Trans>} checked={filters.unused} onCheck={(unused) => set({ unused })} />
      {orphans ? <FilterCheck label={<Trans>Lost its paragraph</Trans>} checked={filters.orphaned} onCheck={(orphaned) => set({ orphaned })} /> : null}
      {transcriptions ? <FilterCheck label={<Trans>Has a transcription</Trans>} checked={filters.transcribed} onCheck={(transcribed) => set({ transcribed })} /> : null}
      {filtersActive(filters) ? (
        <button type="button" className="button is-quiet" onClick={() => onChange(NO_FILTERS)}>
          <Trans>Clear filters</Trans>
        </button>
      ) : null}
    </div>
  );
}
