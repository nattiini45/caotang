/**
 * The plain fields of a codex entry's editor (../CodexPanel.tsx): the name (committed on Enter or blur), the description
 * (debounced, with its character counter) and the chip list used for aliases, exclude phrases and keywords. A refusal from
 * the bus is said and the field keeps the stored value; the chip list answers its own limits before the bus is asked.
 */
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { useId, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { CodexEntry } from '@caotang/store';
import { CODEX_DESCRIPTION_MAX } from '@caotang/bus';
import { isolate } from '@caotang/i18n';
import { isImeEnter } from '../../app/keymap.js';
import { accessibleText } from '../../i18n/accessible-text.js';
import { formatCount, useDebouncedText } from '../shared.js';

/* lingui-set comment="The codex. Interpolated values: item, name, title and value are the writer's own text; field names a field; limit and itemLimit are counts; mentions and documents are counts grouped for the formatter locale." */

/** The name, committed on Enter or on blur, and reverted when the bus refuses it (a duplicate, a blank). */
export function NameField({ value, onCommit }: { value: string; onCommit: (name: string) => boolean }): ReactNode {
  useLingui();
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? value;
  const id = useId();
  const commit = (): void => {
    const next = shown.trim();
    if (next !== value) onCommit(next);
    setDraft(null);
  };
  return (
    <section className="inspector-section" aria-label={t`Name`}>
      <label className="field-label" htmlFor={id}>
        <Trans>Name</Trans>
      </label>
      <input
        id={id}
        type="text"
        className="codex-input"
        maxLength={120}
        value={shown}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !isImeEnter(event)) {
            event.preventDefault();
            commit();
          }
        }}
      />
    </section>
  );
}

/** The description, committed 800 ms after the last keystroke, with the 2,000-character counter codex.md §2 names. */
export function DescriptionField({
  entry,
  onCommit,
}: {
  entry: CodexEntry;
  onCommit: (description: string) => boolean;
}): ReactNode {
  useLingui();
  const field = useDebouncedText(entry.description, onCommit);
  const count = [...field.value].length;
  const id = useId();
  return (
    <section className="inspector-section" aria-label={t`Description`}>
      <label className="field-label" htmlFor={id}>
        <Trans>Description</Trans>
      </label>
      <textarea
        id={id}
        className="codex-description"
        rows={6}
        maxLength={CODEX_DESCRIPTION_MAX}
        placeholder={t`What the writer and the model should know about it.`}
        value={field.value}
        onChange={(event) => field.change(event.target.value)}
        onBlur={field.flush}
      />
      <span className={`counter${count > CODEX_DESCRIPTION_MAX * 0.9 ? ' is-near' : ''}`}>
        {formatCount(count)} / {formatCount(CODEX_DESCRIPTION_MAX)}
      </span>
    </section>
  );
}

/**
 * A list of short strings, edited as chips: Enter adds one, a × removes one. The limits are the bus's
 * (codex.md §2), and a refusal here is said here, before the bus is asked.
 */
export function ChipField({
  label,
  items,
  limit,
  itemLimit,
  placeholder,
  help,
  onChange,
}: {
  label: string;
  items: readonly string[];
  limit: number;
  itemLimit: number;
  placeholder: string;
  help: string;
  onChange: (next: string[]) => boolean;
}): ReactNode {
  const [draft, setDraft] = useState('');
  const [complaint, setComplaint] = useState<string | null>(null);
  const id = `chips-${label.replace(/\W+/g, '-').toLowerCase()}`;

  const add = (): void => {
    const value = draft.trim();
    if (value.length === 0) return;
    if ([...value].length > itemLimit) {
      setComplaint(t`Keep each one to ${itemLimit} characters.`);
      return;
    }
    if (items.some((existing) => existing.toLowerCase() === value.toLowerCase())) {
      setComplaint(t`“${{ value: isolate(value) }}” is already here.`);
      return;
    }
    if (items.length >= limit) {
      setComplaint(t`Up to ${limit} here. Remove one to add another.`);
      return;
    }
    setComplaint(null);
    if (onChange([...items, value])) setDraft('');
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter' && !isImeEnter(event)) {
      event.preventDefault();
      add();
    }
  };

  return (
    <section className="inspector-section" aria-labelledby={`${id}-label`}>
      <h3 id={`${id}-label`} className="field-label">
        {label}
      </h3>
      <ul className="keyword-list" aria-label={accessibleText(label)}>
        {items.map((item) => (
          <li key={item} className="chip chip-keyword">
            <span>{item}</span>
            <button
              type="button"
              className="chip-remove"
              aria-label={accessibleText(t`Remove ${{ item: isolate(item) }} from ${{ field: label }}`)}
              onClick={() => onChange(items.filter((existing) => existing !== item))}
            >
              ×
            </button>
          </li>
        ))}
      </ul>
      <input
        type="text"
        className="keyword-input"
        aria-label={accessibleText(t`Add to ${{ field: label }}`)}
        maxLength={itemLimit}
        disabled={items.length >= limit}
        placeholder={items.length >= limit ? t`Up to ${limit} here` : placeholder}
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value);
          setComplaint(null);
        }}
        onKeyDown={onKeyDown}
      />
      <p className="field-help">{help}</p>
      {complaint ? (
        <p className="field-note is-complaint" role="status">
          {complaint}
        </p>
      ) : null}
    </section>
  );
}
