/**
 * Form pieces the settings, export and plan panels share: a field that keeps the writer's draft and saves it when the field is left,
 * and the caret drawn beside a styled select.
 */

import { useState, type InputHTMLAttributes, type ReactNode } from 'react';

/** The caret a styled select draws at its end. */
export function SelectCaret(): ReactNode {
  return <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg>;
}

/**
 * A draft of `value` that follows it: when `value` moves (an undo, a change made elsewhere), the draft becomes the new value, and the
 * writer's own text is kept only until then. The comparison is made while rendering, so the field never paints the old text.
 */
export function useDraft(value: string): [string, (next: string) => void, () => void] {
  const [draft, setDraft] = useState(value);
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    setDraft(value);
  }
  return [draft, setDraft, () => setDraft(value)];
}

export type DraftParse<T> = { readonly ok: true; readonly value: T | undefined } | { readonly ok: false; readonly message: string };

export interface DraftFieldProps<T> extends Pick<InputHTMLAttributes<HTMLInputElement>, 'placeholder' | 'maxLength' | 'min' | 'max'> {
  readonly label: ReactNode;
  readonly className?: string;
  readonly labelClassName?: string;
  readonly type?: 'text' | 'number' | 'url';
  readonly value: T | undefined;
  readonly format: (value: T | undefined) => string;
  readonly parse: (text: string) => DraftParse<T>;
  /** Whether a parsed draft is the value already held, so leaving the field writes nothing. Defaults to `Object.is`. */
  readonly same?: (a: T | undefined, b: T | undefined) => boolean;
  readonly onSave: (value: T | undefined) => void;
  /** Told why a draft could not be read; the field then goes back to the value it holds. */
  readonly onInvalid?: (message: string) => void;
}

/** A labelled input that keeps a draft and saves it on blur when it reads as a value other than the one held. */
export function DraftField<T>({
  label,
  className = 'export-field',
  labelClassName = 'export-option-label',
  type = 'text',
  value,
  format,
  parse,
  same = Object.is,
  onSave,
  onInvalid,
  ...input
}: DraftFieldProps<T>): ReactNode {
  const [draft, setDraft, reset] = useDraft(format(value));
  const leave = (): void => {
    const parsed = parse(draft);
    if (!parsed.ok) {
      onInvalid?.(parsed.message);
      reset();
    } else if (!same(parsed.value, value)) onSave(parsed.value);
  };
  return (
    <label className={className}>
      <span className={labelClassName}>{label}</span>
      <input type={type} value={draft} {...input} onChange={(event) => setDraft(event.target.value)} onBlur={leave} />
    </label>
  );
}
