/** Plain-Tab cycling inside a native modal dialog (#919). */

const TABBABLE = 'a[href],area[href],button,input:not([type=hidden]),select,textarea,iframe,summary,audio[controls],video[controls],[contenteditable]:not([contenteditable=false]),[tabindex]';

type DialogStop = Element & { tabIndex: number; focus(options?: FocusOptions): void };

/** The dialog's keyboard stops in tab order: not disabled, inert or hidden, and not behind a negative tabindex. */
export function tabbableElements(root: HTMLElement): DialogStop[] {
  const stops = [...root.querySelectorAll<DialogStop>(TABBABLE)].filter((element) => {
    const editable = element instanceof HTMLElement && element.isContentEditable && element.getAttribute('tabindex') === null;
    const negative = element.tabIndex < 0 && !editable;
    if (element.matches(':disabled') || negative || element.closest('[inert]') !== null) return false;
    if (element instanceof HTMLElement && element.tagName === 'SUMMARY') {
      const details = element.parentElement;
      const firstSummary = details instanceof HTMLDetailsElement ? [...details.children].find((child) => child instanceof HTMLElement && child.tagName === 'SUMMARY') : undefined;
      if (firstSummary !== element) return false;
    }
    const style = getComputedStyle(element);
    return style.display !== 'none' && style.visibility === 'visible' && element.getClientRects().length > 0;
  });
  const radioGroups = new Map<object, Map<string, HTMLInputElement[]>>();
  for (const element of stops) {
    if (!(element instanceof HTMLInputElement) || element.type !== 'radio' || element.name === '' || element.tabIndex !== 0) continue;
    const owner: object = element.form ?? element.getRootNode();
    const named = radioGroups.get(owner) ?? new Map<string, HTMLInputElement[]>();
    radioGroups.set(owner, named);
    named.set(element.name, [...(named.get(element.name) ?? []), element]);
  }
  const groupedRadios = new Set<HTMLInputElement>();
  for (const named of radioGroups.values()) {
    for (const members of named.values()) groupedRadios.add(members.find((input) => input.checked) ?? members[0] as HTMLInputElement);
  }
  const sequenced = stops.filter((element) => !(element instanceof HTMLInputElement && element.type === 'radio' && element.name !== '' && element.tabIndex === 0) || groupedRadios.has(element as HTMLInputElement));
  return [...sequenced.filter((element) => element.tabIndex > 0).sort((a, b) => a.tabIndex - b.tabIndex), ...sequenced.filter((element) => element.tabIndex <= 0)];
}

/** Keep a plain Tab keypress inside the dialog. Returns whether this keypress was handled. */
export function holdTabInDialog(dialog: HTMLDialogElement, event: KeyboardEvent): boolean {
  if (event.key !== 'Tab' || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return false;
  const active = document.activeElement;
  if (!(active instanceof Element) || !dialog.contains(active)) return false;
  const items = tabbableElements(dialog);
  if (items.length === 0) {
    event.preventDefault();
    const tabindex = dialog.getAttribute('tabindex');
    dialog.tabIndex = -1;
    dialog.focus({ preventScroll: true });
    if (tabindex === null) dialog.removeAttribute('tabindex');
    else dialog.setAttribute('tabindex', tabindex);
    return true;
  }
  const first = items[0] as DialogStop;
  const last = items[items.length - 1] as DialogStop;
  const unlisted = !items.includes(active as DialogStop);
  const boundary = event.shiftKey ? active === first || active === dialog || unlisted : active === last || active === dialog || unlisted;
  if (!boundary) return false;
  event.preventDefault();
  (event.shiftKey ? last : first).focus();
  return true;
}

/** Install the app-wide listener that covers modal dialogs opened outside the shared Modal component. */
export function installDialogTabCycling(doc: Document = document): () => void {
  const hold = (event: KeyboardEvent): void => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const dialog = target.closest('dialog[open]');
    if (dialog instanceof HTMLDialogElement) holdTabInDialog(dialog, event);
  };
  doc.addEventListener('keydown', hold);
  return () => doc.removeEventListener('keydown', hold);
}
