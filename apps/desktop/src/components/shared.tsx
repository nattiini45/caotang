/**
 * Small pieces every panel uses: the session hook, the status channel, a menu, a
 * confirm dialog, an inline text editor, and the debounced text field that carries the
 * 800 ms cadence ui-modules §4.1 specifies for synopsis and notes.
 */

import { Trans } from '@lingui/react/macro';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';

import { messageOf } from '@caotang/ids';

import { currentInterface } from '../app/interface.js';
import { panelState, type PanelState } from '../app/panel-state.js';
import { isImeEnter, layoutLetter } from '../app/keymap.js';
import type { ProjectSession } from '../app/session.js';
import { accessibleText } from '../i18n/accessible-text.js';
import { DialogShell } from './modal.js';

/** Re-renders the caller whenever the session commits, saves or undoes anything. */
export function useSession(session: ProjectSession): number {
  return useSyncExternalStore(session.subscribe, session.getVersion);
}

export function useDisclosureDismissal(): void {
  useEffect(() => {
    const opened = (): HTMLDetailsElement[] => currentInterface() === 'modern'
      ? Array.from(document.querySelectorAll<HTMLDetailsElement>('details.k-more[open], details.codex-filter[open]'))
        .filter((details) => details.closest('[inert]') === null && details.getClientRects().length > 0)
      : [];
    const onPointer = (event: PointerEvent): void => {
      for (const details of opened()) {
        if (!(event.target instanceof Node) || details.contains(event.target)) continue;
        details.open = false;
        if (details.contains(document.activeElement)) details.querySelector('summary')?.focus();
      }
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.isComposing) return;
      if (event.target instanceof HTMLSelectElement && CSS.supports('selector(:open)') && event.target.matches(':open')) return;
      const surface = event.target instanceof Element ? event.target.closest('dialog[open], [role="dialog"], [role="menu"]') : null;
      const disclosures = opened().filter((details) => surface === null || surface.contains(details));
      const details = disclosures.findLast((item) => item.contains(event.target as Node)) ?? disclosures.at(-1);
      if (details === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      details.open = false;
      details.querySelector('summary')?.focus();
    };
    document.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, []);
}

/* ------------------------------------------------------------------ *
 * The status channel: one line the user can read, for the last thing
 * that went wrong or was worth saying.
 * ------------------------------------------------------------------ */

export interface StatusMessage {
  readonly text: string;
  readonly tone: 'info' | 'error';
  /**
   * A place the sentence names and the writer can go to, drawn as a link-looking button straight after `text`, with `after` (its closing
   * punctuation) following it. The button's visible words are its accessible name.
   */
  readonly link?: { readonly label: string; readonly after: string; readonly onClick: () => void };
}

export type Report = (message: StatusMessage) => void;

export class ReportChannel {
  private held: 'error' | 'action' | null = null;
  dismiss(): void { this.held = null; }
  reveal(): void {
    if (this.held === 'action') this.held = null;
  }
  next(message: StatusMessage, covered: boolean): StatusMessage | null {
    if (message.tone === 'error') {
      this.held = 'error';
      return message;
    }
    if (this.held === 'error') return null;
    if (!covered) {
      this.reveal();
      return message;
    }
    if (message.link !== undefined) {
      this.held = 'action';
      return message;
    }
    return this.held === null ? message : null;
  }
}

export const ReportContext = createContext<Report>(() => {});

export function useReport(): Report {
  return useContext(ReportContext);
}

/** A sentence a form says under its fields: a refusal, or what happened. */
export interface FormFeedback {
  readonly text: string;
  readonly tone: 'info' | 'error';
}

/**
 * A form's message: an error is an alert, anything else a status. With `persistentStatus`, an empty status region stays in place so a
 * screen reader hears the next message without the region being added first.
 */
export function FormMessage({ message, id, persistentStatus = false }: { message: FormFeedback | null; id?: string; persistentStatus?: boolean }): ReactNode {
  if (message === null) return persistentStatus ? <p id={id} className="visually-hidden" role="status" /> : null;
  return (
    <p id={id} className={`form-message is-${message.tone}`} role={message.tone === 'error' ? 'alert' : 'status'}>
      {message.text}
    </p>
  );
}

export interface BusyAction {
  readonly busy: boolean;
  readonly message: FormFeedback | null;
  readonly setMessage: (message: FormFeedback | null) => void;
  /**
   * Runs one action at a time: a second call while one runs does nothing. A throw becomes an error message; `describe` turns the
   * result into the message, else `done` is said as information. `after` runs once the action has settled, either way.
   */
  readonly run: (
    action: () => Promise<unknown> | unknown,
    options?: { readonly done?: string; readonly describe?: (result: unknown) => FormFeedback | null; readonly after?: () => void },
  ) => Promise<void>;
}

/** The busy flag and the message of a form whose buttons start one slow action at a time. */
export function useBusyAction(): BusyAction {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<FormFeedback | null>(null);
  const running = useRef(false);
  const run: BusyAction['run'] = async (action, options = {}) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setMessage(null);
    try {
      const result = await action();
      setMessage(options.describe !== undefined ? options.describe(result) : options.done === undefined ? null : { text: options.done, tone: 'info' });
    } catch (error) {
      setMessage({ text: messageOf(error), tone: 'error' });
    } finally {
      running.current = false;
      setBusy(false);
      options.after?.();
    }
  };
  return { busy, message, setMessage, run };
}

/**
 * A request a view answers once per press: each request carries a serial one higher than the one before, so asking for the same
 * thing twice is two requests. `null` withdraws it.
 */
export function useSerialRequest<T extends object>(): [(T & { readonly serial: number }) | null, (value: T | null) => void] {
  const [request, setRequest] = useState<(T & { readonly serial: number }) | null>(null);
  const serial = useRef(0);
  const ask = useCallback((value: T | null): void => {
    if (value === null) {
      setRequest(null);
      return;
    }
    serial.current += 1;
    setRequest({ ...value, serial: serial.current });
  }, []);
  return [request, ask];
}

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
 * Menus — the context menu and the status/label pickers.
 * ------------------------------------------------------------------ */

export interface MenuItem {
  readonly key: string;
  readonly label: string;
  readonly onSelect: () => void;
  readonly disabled?: boolean;
  /** Set for a radio-style choice (a picker): the item that is currently chosen. */
  readonly checked?: boolean;
  readonly danger?: boolean;
  /** A rule above this item, for grouping. */
  readonly separatorBefore?: boolean;
  /** One character that chooses this item while the menu is open, shown at its end. */
  readonly shortcut?: string;
  /** A key chord that does the same outside the menu, shown beside the item. Display only: the menu does not act on it. */
  readonly chord?: string;
}

export interface MenuAnchor {
  readonly x: number;
  readonly y: number;
}

/**
 * Advanced settings folded under one line in Modern (#363): a `<details>` with the kit's summary row. Classic shows the children as
 * they always were, unwrapped.
 */
export function ModernFold({ label, className, children }: { label: string; className: string; children: ReactNode }): ReactNode {
  return currentInterface() === 'modern' ? (
    <details className={className}>
      <summary>{label}</summary>
      {children}
    </details>
  ) : (
    children
  );
}

/**
 * The band an overlay stays in, in viewport px: in Modern, below the top ornament and above the bottom one (`--overlay-top` and
 * `--overlay-bottom`, registered lengths in tokens/modern.css); in Classic, which has neither, the window less a 4 px margin at the top.
 */
export function overlayBand(element: Element): { top: number; bottom: number } {
  const style = getComputedStyle(element);
  const edge = (name: string): number => Number.parseFloat(style.getPropertyValue(name)) || 0;
  return { top: Math.max(4, edge('--overlay-top')), bottom: window.innerHeight - edge('--overlay-bottom') };
}

/**
 * Puts an open menu at its anchor, kept on screen inside the overlay band. Exported so a test can call it twice and see the same place.
 */
export function placeMenu(menu: HTMLElement, anchor: MenuAnchor): void {
  // Keep the menu on screen, inside the overlay band: open upward when it would run past its foot, and shift it in from the
  // right edge. A fixed menu is not scrolled into view by anything else. It is placed by the viewport: a filtered ancestor (Modern's
  // glass sidebar) is the containing block of a fixed box, so its offset is taken back. The menu goes back to its anchor before it
  // is measured, so an effect that runs again (React's strict mode, a re-placed anchor) reads that offset, not its own last move.
  menu.style.top = `${anchor.y}px`;
  menu.style.left = `${anchor.x}px`;
  const rect = menu.getBoundingClientRect();
  const band = overlayBand(menu);
  const top = anchor.y + rect.height > band.bottom ? anchor.y - rect.height - 36 : anchor.y;
  const left = anchor.x + rect.width > window.innerWidth ? Math.max(4, window.innerWidth - rect.width - 8) : anchor.x;
  menu.style.top = `${Math.max(band.top, top) - rect.top + anchor.y}px`;
  menu.style.left = `${left - rect.left + anchor.x}px`;
}

/**
 * A positioned list of actions. Arrow keys move, Enter or Space chooses, Escape or a
 * click outside closes. It takes focus on open, so the keyboard works without a click.
 */
export function Menu({
  label,
  anchor,
  items,
  onClose,
}: {
  label: string;
  anchor: MenuAnchor;
  items: readonly MenuItem[];
  onClose: () => void;
}): ReactNode {
  const ref = useRef<HTMLDivElement>(null);
  const enabled = items.filter((item) => !item.disabled);
  // The close callback is read through a ref so a parent that re-renders does not
  // re-run the focus-on-open effect and pull focus back to the first item.
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });
  // The control that opened the menu takes focus back when the menu closes, so the keyboard is where it was (ExportDialog
  // does the same). It is read on the first render, before the focus-on-open effect moves focus into the menu.
  const [opener] = useState<Element | null>(() => document.activeElement);
  useEffect(
    () => () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    },
    [opener],
  );

  useEffect(() => {
    const menu = ref.current;
    if (!menu) return;
    placeMenu(menu, { x: anchor.x, y: anchor.y });
    // Focus the first item that can be chosen. A menu whose only entry is disabled takes
    // focus itself, so Escape still reaches it.
    const first = menu.querySelector<HTMLElement>('[role="menuitem"]:not([disabled]),[role="menuitemradio"]:not([disabled])');
    if (first) first.focus();
    else menu.focus();
    // Escape closes the menu wherever focus is, including on the control that opened it.
    const onKey = (event: KeyboardEvent) => {
      if (event.target instanceof Element && event.target.closest('dialog[open]') !== menu.closest('dialog[open]')) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        closeRef.current();
      }
    };
    const onPointer = (event: PointerEvent) => {
      if (!menu.contains(event.target as Node)) closeRef.current();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer, true);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer, true);
    };
  }, [anchor.x, anchor.y]);

  const move = (current: HTMLElement, step: number) => {
    const nodes = Array.from(
      ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"],[role="menuitemradio"]') ?? [],
    ).filter((node) => !node.hasAttribute('disabled'));
    if (nodes.length === 0) return;
    const at = nodes.indexOf(current);
    const next = nodes[(at + step + nodes.length) % nodes.length];
    next?.focus();
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    // An item's own key chooses it, as a click does, read through the app's one layout rule so a layout that prints
    // another script's letter or digit still reaches the item's (ui-modules §2.5): Arabic-Indic ٣ is the physical
    // Digit3, and chooses the third entry as `3` does. A key with a modifier, and a key an input method is composing,
    // is not a mnemonic.
    const mnemonic =
      event.ctrlKey || event.metaKey || event.altKey || isImeEnter(event.nativeEvent)
        ? undefined
        : layoutLetter(event.key, event.code);
    const keyed =
      mnemonic === undefined
        ? undefined
        : enabled.find((item) => item.shortcut !== undefined && item.shortcut.toLowerCase() === mnemonic);
    if (keyed !== undefined) {
      event.preventDefault();
      onClose();
      keyed.onSelect();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      move(target, 1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      move(target, -1);
    } else if (event.key === 'Tab') {
      event.preventDefault();
      onClose();
    }
  };

  return (
    <div
      ref={ref}
      role="menu"
      tabIndex={-1}
      aria-label={accessibleText(label)}
      className="menu"
      style={{ left: anchor.x, top: anchor.y }}
      onKeyDown={onKeyDown}
    >
      {items.map((item) => (
        <div key={item.key} className="menu-entry">
          {item.separatorBefore ? <div role="separator" className="menu-rule" /> : null}
          <button
            type="button"
            role={item.checked === undefined ? 'menuitem' : 'menuitemradio'}
            aria-checked={item.checked}
            disabled={item.disabled}
            aria-keyshortcuts={item.shortcut}
            className={`menu-item${item.danger ? ' is-danger' : ''}${item.checked ? ' is-checked' : ''}`}
            onClick={() => {
              onClose();
              item.onSelect();
            }}
          >
            {item.label}
            {item.shortcut === undefined ? null : (
              <span className="menu-key" aria-hidden="true">
                {item.shortcut}
              </span>
            )}
            {item.chord === undefined ? null : (
              <span className="menu-key menu-chord" aria-hidden="true">
                {item.chord}
              </span>
            )}
          </button>
        </div>
      ))}
      {enabled.length === 0 ? (
        <p className="menu-empty">
          <Trans>Nothing to choose.</Trans>
        </p>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * The one destructive dialog: a native <dialog>, so focus is trapped and
 * Escape cancels for free.
 * ------------------------------------------------------------------ */

export function ConfirmDialog({
  open,
  title,
  onConfirm,
  onCancel,
  confirmLabel,
  alternate,
  children,
}: {
  open: boolean;
  title: string;
  onConfirm: () => void;
  onCancel: () => void;
  confirmLabel: string;
  /** A second way to go ahead, between Cancel and the confirmation: a gentler action the dialog offers only when it applies. */
  alternate?: { readonly label: string; readonly onSelect: () => void };
  children: ReactNode;
}): ReactNode {
  return (
    <DialogShell
      open={open}
      priority="confirm"
      title={title}
      // The visible title may isolate writer text; the accessible name is the same words without the
      // invisible marks, so a role-name lookup matches what the writer reads.
      aria-label={accessibleText(title)}
      onCancel={onCancel}
      actions={
        <>
          <button type="button" className="button" autoFocus onClick={onCancel}>
            <Trans>Cancel</Trans>
          </button>
          {alternate === undefined ? null : (
            <button type="button" className="button is-primary" data-testid="confirm-alternate" onClick={alternate.onSelect}>
              {alternate.label}
            </button>
          )}
          <button type="button" className="button is-danger" onClick={onConfirm}>
            {confirmLabel}
          </button>
        </>
      }
    >
      {children}
    </DialogShell>
  );
}

/** One answer a {@link ChoiceDialog} offers. `danger` marks the answer that writes over something. */
export interface DialogChoice {
  readonly label: string;
  readonly onChoose: () => void;
  readonly danger?: boolean;
}

/**
 * A question with more than one way forward: the same native <dialog> as {@link ConfirmDialog}, with Cancel first and its answers
 * in the order given. Cancel takes the focus as the dialog opens, so Enter never writes over anything, and Escape cancels too.
 */
export function ChoiceDialog({
  open,
  title,
  choices,
  onCancel,
  children,
}: {
  open: boolean;
  title: string;
  choices: readonly DialogChoice[];
  onCancel: () => void;
  children: ReactNode;
}): ReactNode {
  const cancel = useRef<HTMLButtonElement>(null);
  // One primary (#362): the first answer that writes over nothing; an answer that does stays danger.
  const primary = choices.findIndex((other) => other.danger !== true);
  return (
    <DialogShell
      open={open}
      priority="confirm"
      focus={cancel}
      title={title}
      aria-label={accessibleText(title)}
      onCancel={onCancel}
      actions={
        <>
          <button ref={cancel} type="button" className="button" autoFocus onClick={onCancel}>
            <Trans>Cancel</Trans>
          </button>
          {choices.map((choice, index) => (
            <button
              key={choice.label}
              type="button"
              className={choice.danger === true ? 'button is-danger' : index === primary ? 'button is-primary' : 'button'}
              onClick={choice.onChoose}
            >
              {choice.label}
            </button>
          ))}
        </>
      }
    >
      {children}
    </DialogShell>
  );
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

/* ------------------------------------------------------------------ *
 * Small presentational pieces.
 * ------------------------------------------------------------------ */

export function EmptyState({
  title,
  children,
  actions,
  glyph,
  state = 'empty',
}: {
  title: string;
  children?: ReactNode;
  actions?: ReactNode;
  glyph?: ReactNode;
  state?: PanelState;
}): ReactNode {
  return (
    <section className="empty-state" aria-label={accessibleText(title)} {...panelState(state)}>
      {glyph}
      <h2>{title}</h2>
      {children ? <div className="empty-text">{children}</div> : null}
      {actions ? <div className="empty-actions">{actions}</div> : null}
    </section>
  );
}

/**
 * Help or advanced controls on demand (Stageshow polish, #360): a `<details>` with the kit's summary in Modern. Classic shows it open
 * with its summary hidden and the box laid out as if it were not there (styles.css `.k-more`), so Classic's panels do not change.
 */
export function More({ summary, className = '', children }: { summary: ReactNode; className?: string; children: ReactNode }): ReactNode {
  return (
    <details className={`k-more ${className}`} open={currentInterface() === 'classic'}>
      <summary>{summary}</summary>
      {children}
    </details>
  );
}

/** A count as a panel shows it, grouped by the formatter locale. Defined in the model layer so a test can pin it. */
export { documentsLabel, formatCount, wordsLabel } from '../app/counts.js';
