/**
 * The chrome the media views share — the status line under a set of actions, the segmented radio group that switches a
 * view's tabs or modes, the scaffold of an inspector section, and the autosave footer. Each renders the same element,
 * classes and attributes the views used to write by hand, so the styles that match them and the tests that look them up
 * keep their hold. The file holds no translated words of its own: a view passes its options and headings already
 * translated, so every message stays in the view's own translation set.
 */

import type { ReactNode } from 'react';
import type { AutosaveStatus } from '@caotang/store';

import { radioStep } from '../components/radio-keys.js';
import { documentSaveState } from '../app/save-conflict.js';
import { saveLineOf } from './screenplay-model.js';

/** A status message below a set of actions (`drop-note`), and nothing at all while there is no message to show. */
export function StatusNote({ message }: { readonly message: string | null }): ReactNode {
  return message === null ? null : (
    <p className="drop-note" role="status" aria-live="polite">
      {message}
    </p>
  );
}

/** One choice of a SegmentedRadio: its value, its visible words, and the tooltip that says what choosing it shows. */
export interface SegmentOption<T extends string> {
  readonly value: T;
  readonly label: ReactNode;
  readonly title?: string;
}

interface SegmentedRadioProps<T extends string> {
  /** The attribute each button carries: `data-tab` on the storyboard, `data-mode` on the screenplay and dialogue views. */
  readonly kind: 'tab' | 'mode';
  readonly ariaLabel: string;
  readonly options: readonly SegmentOption<T>[];
  readonly value: T;
  readonly onChange: (next: T) => void;
}

/**
 * A segmented radio group following the WAI-ARIA radio pattern: the arrow keys move the choice and the focus with it, so
 * the group has one tab stop, on the checked button. The view supplies the options so the words stay in its translation set.
 */
export function SegmentedRadio<T extends string>({ kind, ariaLabel, options, value, onChange }: SegmentedRadioProps<T>): ReactNode {
  const values = options.map((option) => option.value);
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className="segmented"
      onKeyDown={(event) => {
        const next = radioStep(values, value, event.key);
        if (next === null) return;
        event.preventDefault();
        onChange(next);
        event.currentTarget.querySelector<HTMLElement>(`[data-${kind}="${next}"]`)?.focus();
      }}
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          {...(kind === 'tab' ? { 'data-tab': option.value } : { 'data-mode': option.value })}
          aria-checked={value === option.value}
          tabIndex={value === option.value ? 0 : -1}
          title={option.title}
          className="segmented-item"
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

interface InspectorSectionProps {
  /** The section's accessible name, when the heading does not already give it one. */
  readonly label?: string;
  /** The heading above the section's content (`h3.field-label`). */
  readonly title?: ReactNode;
  /** An extra class beside `inspector-section` (e.g. `dlg-detail`). */
  readonly extraClass?: string;
  readonly hidden?: boolean;
  readonly children?: ReactNode;
}

/** One section of a side panel: a bordered block with an optional heading, label and hidden state. */
export function InspectorSection({ label, title, extraClass, hidden, children }: InspectorSectionProps): ReactNode {
  return (
    <section
      className={extraClass === undefined ? 'inspector-section' : `inspector-section ${extraClass}`}
      aria-label={label}
      hidden={hidden}
    >
      {title === undefined ? null : <h3 className="field-label">{title}</h3>}
      {children}
    </section>
  );
}

interface SaveFooterProps {
  /** The footer's accessible name: "Scene status" on the screenplay, "Episode status" on the AV episode. */
  readonly label: string;
  readonly save: AutosaveStatus;
}

/**
 * The autosave line under a media view: the same words, test id and conflict styling as the prose editor's footer, read
 * from the session's autosave status.
 */
export function SaveFooter({ label, save }: SaveFooterProps): ReactNode {
  const state = documentSaveState(save);
  return (
    <footer className="editor-status" aria-label={label}>
      <span
        className={`editor-save${state === 'conflict' ? ' load-banner' : ''}`}
        aria-live="polite"
        data-testid="document-save-state"
        data-state={state}
      >
        {saveLineOf(save)}
      </span>
    </footer>
  );
}
