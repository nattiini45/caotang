/**
 * Inline and form text: `InlineText` renames a node in place (Enter and blur commit, Escape cancels),
 * `useDebouncedText` carries the 800 ms cadence ui-modules §4.1 specifies for synopsis and notes, and
 * `useComposingEnter` carries a composing Enter from a form's keydown to the submit it causes
 * (ui-modules §2.5). Exported through `shared.tsx`.
 */

import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';

import { isImeEnter } from '../../app/keymap.js';
import { accessibleText } from '../../i18n/accessible-text.js';

/* ------------------------------------------------------------------ *
 * An IME's composing Enter reaches a form as a submit, which does
 * not carry the composition fact the keydown has (ui-modules §2.5).
 * ------------------------------------------------------------------ */

/**
 * Carries a composing Enter from a form's keydown to the submit it causes. A browser dispatches `submit` as a `SubmitEvent`,
 * which has no `isComposing` or `keyCode`; the Enter keydown the form saw does. `noteKey` records a composing Enter, and
 * `takesSubmit` consumes the mark once. The mark is dropped at the end of the keydown's own task, because a form's implicit
 * submit is that keydown's default action in the same task — a Save clicked afterwards is never swallowed.
 */
export function useComposingEnter(): {
  readonly noteKey: (event: ReactKeyboardEvent<HTMLElement>) => void;
  readonly takesSubmit: () => boolean;
} {
  const marked = useRef(false);
  return {
    noteKey: (event) => {
      if (event.key !== 'Enter' || !isImeEnter(event.nativeEvent)) return;
      marked.current = true;
      window.setTimeout(() => {
        marked.current = false;
      }, 0);
    },
    takesSubmit: () => {
      if (!marked.current) return false;
      marked.current = false;
      return true;
    },
  };
}

/* ------------------------------------------------------------------ *
 * Inline text: rename a node in place. Enter and blur commit, Escape cancels.
 * ------------------------------------------------------------------ */

export function InlineText({
  initial,
  label,
  onCommit,
  onCancel,
  className,
}: {
  initial: string;
  label: string;
  onCommit: (text: string) => void;
  onCancel: () => void;
  className?: string;
}): ReactNode {
  const [value, setValue] = useState(initial);
  const finished = useRef(false);
  const ref = useRef<HTMLInputElement>(null);

  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);

  // Enter and blur can both fire for one edit; only the first decides it.
  const finish = (commit: boolean) => {
    if (finished.current) return;
    finished.current = true;
    if (commit) onCommit(value.trim());
    else onCancel();
  };

  return (
    <input
      ref={ref}
      type="text"
      aria-label={accessibleText(label)}
      className={`inline-text ${className ?? ''}`.trim()}
      value={value}
      maxLength={120}
      onChange={(event) => setValue(event.target.value)}
      onKeyDown={(event) => {
        // The Enter that confirms an input method's candidate, and the Escape that cancels one, are the input method's (#188).
        if (isImeEnter(event)) return;
        if (event.key === 'Enter') {
          // The Enter that commits an IME candidate is the input method's: it neither saves nor leaves the field.
          if (isImeEnter(event.nativeEvent)) return;
          event.preventDefault();
          event.stopPropagation();
          finish(true);
        } else if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          finish(false);
        }
      }}
      onBlur={() => finish(true)}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    />
  );
}

/* ------------------------------------------------------------------ *
 * Debounced text: the draft shown while typing, committed 800 ms after the last
 * keystroke (or at once on blur, or when the field unmounts).
 *
 * The display is `draft ?? storeValue`, so the field follows the store whenever the
 * user is not mid-edit — an undo or a structural change shows up without an effect.
 * A refused commit keeps the draft, so what the writer typed is never silently lost.
 * ------------------------------------------------------------------ */

export function useDebouncedText(
  storeValue: string,
  commit: (text: string) => boolean,
  delayMs = 800,
): { value: string; change: (text: string) => void; flush: () => void } {
  const [draft, setDraft] = useState<string | null>(null);
  const latest = useRef({ commit, storeValue });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<string | null>(null);

  useEffect(() => {
    latest.current = { commit, storeValue };
  });

  const clearTimer = () => {
    if (timer.current !== null) {
      clearTimeout(timer.current);
      timer.current = null;
    }
  };

  const flush = useCallback(() => {
    clearTimer();
    const text = pending.current;
    pending.current = null;
    if (text === null) return;
    if (text === latest.current.storeValue) {
      setDraft(null);
      return;
    }
    const accepted = latest.current.commit(text);
    // Only a commit that landed releases the draft; a refused one keeps what was typed.
    if (accepted) setDraft(null);
  }, []);

  const change = useCallback(
    (text: string) => {
      setDraft(text);
      pending.current = text;
      clearTimer();
      timer.current = setTimeout(() => {
        timer.current = null;
        flush();
      }, delayMs);
    },
    [delayMs, flush],
  );

  // A field that unmounts mid-edit still saves what was typed.
  useEffect(() => () => flush(), [flush]);

  return { value: draft ?? storeValue, change, flush };
}
