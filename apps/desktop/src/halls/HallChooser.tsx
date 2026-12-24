/**
 * The hall choice in Home's New project form ([halls.md §5.3](../../../docs/architecture/halls.md)): Blank first and default, then the
 * three halls with their starters. It is a lazy chunk with its own catalogue, so a project that never opens New project downloads neither.
 *
 * **Blank is the default and Enter keeps it.** The chips are a radio group inside the form, so the name field's Enter still submits the
 * form, and a writer who types a name and presses Enter makes the same Blank project they made before halls existed.
 *
 * Nothing is written here: the choice travels with the create, and the caller commits one `hall.apply` (halls.md §5.1).
 */
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useEffect, useLayoutEffect, useState } from 'react';

import { hallIndex, type HallChoice } from './chooser-model.js';
import './hall-chooser.css';

export interface HallChooserProps {
  readonly value: HallChoice | null;
  readonly onChange: (choice: HallChoice | null) => void;
  /** True while the project is being made, so the chips match the rest of the form. */
  readonly disabled: boolean;
  /** The project language, which the hall's own names follow (halls.md §4.2). */
  readonly language: string;
  /** Called once the chooser has taken its final height: its halls are drawn, or it has said they could not be read. */
  readonly onSettled: () => void;
}

const BLANK = '__blank__';

/** The hall's name in the project's language, falling back to English once, as its content does. */
function nameIn(names: Readonly<Record<string, { readonly name: string }>>, language: string): string | undefined {
  const primary = language.toLowerCase().split('-')[0] ?? 'en';
  return names[primary]?.name ?? names['en']?.name;
}

export function HallChooser({ value, onChange, disabled, language, onSettled }: HallChooserProps) {
  const [halls, setHalls] = useState<readonly { readonly id: string; readonly name: string; readonly starters: readonly { readonly id: string; readonly name: string }[] }[] | null>(null);

  useEffect(() => {
    let live = true;
    void hallIndex().then((list) => {
      if (!live) return;
      setHalls(
        list.map((entry) => ({
          id: entry.id,
          name: nameIn(entry.titles, language) ?? entry.id,
          starters: entry.starters.map((starter) => ({ id: starter.id, name: nameIn(starter.titles, language) ?? starter.id })),
        })),
      );
    });
    return () => {
      live = false;
    };
  }, [language]);

  // Before paint, so what Home holds back for this appears in the same frame as the chips.
  useLayoutEffect(() => {
    if (halls !== null) onSettled();
  }, [halls, onSettled]);

  // The halls arrive after the first paint, and their order is the index's: Blank, then each hall with its default starter.
  const chosen = value === null ? undefined : halls?.find((hall) => hall.id === value.hallId);
  const unavailable = halls?.length === 0;

  return (
    <fieldset className="hall-chooser" disabled={disabled}>
      <legend><Trans>What are you writing?</Trans></legend>
      <div className="hall-chooser-chips" role="radiogroup" aria-label={t`What are you writing?`}>
        <label className={`hall-chip${value === null ? ' is-chosen' : ''}`}>
          <input type="radio" name="hall" value={BLANK} checked={value === null} onChange={() => onChange(null)} />
          <span className="hall-chip-name"><Trans>Blank</Trans></span>
          <span className="hall-chip-detail"><Trans>Nothing but the folder; every tool is there.</Trans></span>
        </label>
        {(halls ?? []).map((hall) => (
          <label key={hall.id} className={`hall-chip${value?.hallId === hall.id ? ' is-chosen' : ''}`}>
            <input
              type="radio"
              name="hall"
              value={hall.id}
              checked={value?.hallId === hall.id}
              onChange={() => onChange({ hallId: hall.id, ...(hall.starters[0] === undefined ? {} : { starterId: hall.starters[0].id }) })}
            />
            <span className="hall-chip-name">{hall.name}</span>
            <span className="hall-chip-detail">
              {hall.starters.map((starter) => starter.name).join(' · ') || t`Its own starting points.`}
            </span>
          </label>
        ))}
      </div>
      {chosen !== undefined && chosen.starters.length > 1 ? (
        <label className="hall-starter">
          <span><Trans>Starting point</Trans></span>
          <select
            value={value?.starterId ?? ''}
            onChange={(event) => onChange({ hallId: chosen.id, starterId: event.target.value })}
          >
            {chosen.starters.map((starter) => (
              <option key={starter.id} value={starter.id}>{starter.name}</option>
            ))}
          </select>
        </label>
      ) : null}
      {unavailable ? <p className="hall-note">{t`The halls could not be read, so a Blank project is what this makes. Settings still works, and nothing is lost.`}</p> : null}
      <p className="hall-note">{t`A hall adds a binder skeleton, a few codex types and words for them, an export recipe and its own starting page. Nothing is ever removed, and you can change or remove it later.`}</p>
    </fieldset>
  );
}
