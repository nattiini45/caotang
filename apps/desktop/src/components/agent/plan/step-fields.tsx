/**
 * The editable fields of one plan step: its expected effect, and its params one field each. Text and
 * numbers are edited in place; a list or an object is edited as JSON, and a value that does not parse
 * is kept on the field and not sent. Rendered by `step-row.tsx`.
 */
/* lingui-set comment="Plan card cautions. Interpolated values: sources are untrusted source names, step is a step number, title and path name a quoted document, hits are flagged excerpts, name is a hook name." */

import { useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';

import type { PlanEdit, PlanStepView } from '@caotang/harness';

import { isolate } from '@caotang/i18n';

import { isImeEnter } from '../../../app/keymap.js';
import { accessibleText } from '../../../i18n/accessible-text.js';
import { UserText } from '../../../i18n/UserText.js';

/** An Enter that commits a field's value is an input method's while it composes a candidate (ui-modules §2.5). */
function blurOnEnter(event: ReactKeyboardEvent<HTMLInputElement>): void {
  if (event.key === 'Enter' && !isImeEnter(event)) event.currentTarget.blur();
}

/**
 * The expectation of a step. An empty edit is not sent, and the field goes back to the card's own text, as a refused edit does.
 */
export function ExpectField({ step, live, onEdit }: { step: PlanStepView; live: boolean; onEdit: (edits: PlanEdit[]) => void }): ReactNode {
  const [value, setValue] = useFollowed(step.expect);
  const label = t`Expected effect of step ${{ number: step.index + 1 }}`;
  return (
    <label className="plan-expect">
      <span className="visually-hidden">{label}</span>
      <input
        type="text"
        aria-label={accessibleText(label)}
        value={value}
        disabled={!live}
        onChange={(event) => setValue(event.target.value)}
        onBlur={() => {
          const next = value.trim();
          if (next === '') {
            setValue(step.expect);
            return;
          }
          if (next !== step.expect) onEdit([{ op: 'set', index: step.index, path: ['expect'], value: next }]);
        }}
        onKeyDown={blurOnEnter}
      />
    </label>
  );
}

/**
 * The step's params, one field each. Text and numbers are edited in place; a list or an object is edited as JSON, and a
 * value that does not parse is kept on the field and not sent.
 */
export function ParamFields({ step, live, onEdit }: { step: PlanStepView; live: boolean; onEdit: (edits: PlanEdit[]) => void }): ReactNode {
  const entries = Object.entries(step.params);
  if (entries.length === 0) return null;
  return (
    <div className="plan-params">
      {entries.map(([key, value]) => (
        <ParamField key={key} step={step} name={key} value={value} live={live} onEdit={onEdit} />
      ))}
    </div>
  );
}

function ParamField({
  step,
  name,
  value,
  live,
  onEdit,
}: {
  step: PlanStepView;
  name: string;
  value: unknown;
  live: boolean;
  onEdit: (edits: PlanEdit[]) => void;
}): ReactNode {
  const label = accessibleText(t`${{ name: isolate(name) }} of step ${{ number: step.index + 1 }}`);
  const send = (next: unknown): void => onEdit([{ op: 'set', index: step.index, path: ['params', name], value: next }]);
  if (typeof value === 'boolean') {
    return (
      <label className="check plan-param">
        <input type="checkbox" aria-label={accessibleText(label)} checked={value} disabled={!live} onChange={(event) => send(event.target.checked)} />
        {name}
      </label>
    );
  }
  if (typeof value === 'number') {
    return <NumberParam label={label} name={name} value={value} live={live} onSend={send} />;
  }
  if (typeof value === 'string') {
    return <TextParam label={label} name={name} value={value} live={live} onSend={send} />;
  }
  return <JsonParam label={label} name={name} value={value} live={live} onSend={send} />;
}

function TextParam({ label, name, value, live, onSend }: { label: string; name: string; value: string; live: boolean; onSend: (v: unknown) => void }): ReactNode {
  const [draft, setDraft] = useFollowed(value);
  const long = value.length > 60 || value.includes('\n');
  const commit = (): void => {
    if (draft !== value) onSend(draft);
  };
  return (
    <label className="plan-param">
      <span className="plan-param-name">{name}</span>
      {long ? (
        <textarea aria-label={accessibleText(label)} value={draft} rows={3} disabled={!live} onChange={(event) => setDraft(event.target.value)} onBlur={commit} />
      ) : (
        <input
          type="text"
          aria-label={accessibleText(label)}
          value={draft}
          disabled={!live}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={blurOnEnter}
        />
      )}
    </label>
  );
}

/**
 * A number field, controlled by the card's value: a number the card does not take (empty, or not a number) is not sent, and the
 * field goes back to the value the card holds.
 */
function NumberParam({ label, name, value, live, onSend }: { label: string; name: string; value: number; live: boolean; onSend: (v: unknown) => void }): ReactNode {
  const [draft, setDraft] = useFollowed(String(value));
  return (
    <label className="plan-param">
      <span className="plan-param-name">{name}</span>
      <input
        type="number"
        aria-label={accessibleText(label)}
        value={draft}
        disabled={!live}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          const next = Number(draft);
          if (draft.trim() !== '' && Number.isFinite(next) && next !== value) onSend(next);
          else setDraft(String(value));
        }}
      />
    </label>
  );
}

function JsonParam({ label, name, value, live, onSend }: { label: string; name: string; value: unknown; live: boolean; onSend: (v: unknown) => void }): ReactNode {
  const text = JSON.stringify(value, null, 2) ?? 'null';
  const [draft, setDraft] = useFollowed(text);
  const [error, setError] = useState(false);
  // A new value from the store replaces the draft; the error belonged to the draft it followed, so it goes too.
  const [seen, setSeen] = useState(text);
  if (seen !== text) {
    setSeen(text);
    setError(false);
  }
  return (
    <label className="plan-param">
      <span className="plan-param-name">{name}</span>
      <textarea
        aria-label={accessibleText(label)}
        value={draft}
        rows={Math.min(8, draft.split('\n').length + 1)}
        disabled={!live}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          try {
            const parsed: unknown = JSON.parse(draft);
            setError(false);
            if (JSON.stringify(parsed) !== JSON.stringify(value)) onSend(parsed);
          } catch {
            setError(true);
          }
        }}
      />
      {error ? <span className="plan-param-error" role="alert"><Trans><UserText value={name} /> is not valid JSON, so the change was not sent.</Trans></span> : null}
    </label>
  );
}

/**
 * A field's draft, which follows the value it was given: when the value changes (the store moved, or the loop shows the card
 * again), the draft takes the new value. Done during render, as React's own guidance has it, so no effect has to set state.
 */
function useFollowed(value: string): [string, (next: string) => void] {
  const [draft, setDraft] = useState(value);
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    setDraft(value);
  }
  return [draft, setDraft];
}
