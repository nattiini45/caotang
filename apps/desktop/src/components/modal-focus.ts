/** Plain-Tab cycling inside a native modal dialog (#919). */

const TABBABLE = 'a[href],area[href],button,input:not([type=hidden]),select,textarea,iframe,summary,audio[controls],video[controls],[contenteditable]:not([contenteditable=false]),[tabindex]';

/** The dialog's keyboard stops in DOM order: not disabled, inert or hidden, and not behind a negative tabindex. */
export function tabbableElements(root: HTMLElement): HTMLElement[] {
  const stops = [...root.querySelectorAll<HTMLElement>(TABBABLE)].filter((element) => {
    if (element.matches(':disabled') || element.tabIndex < 0 || element.closest('[inert]') !== null) return false;
    const style = getComputedStyle(element);
    return style.display !== 'none' && style.visibility === 'visible' && element.getClientRects().length > 0;
  });
  return [...stops.filter((element) => element.tabIndex > 0).sort((a, b) => a.tabIndex - b.tabIndex), ...stops.filter((element) => element.tabIndex === 0)];
}

/** Keep a plain Tab keypress inside the dialog. Returns whether this keypress was handled. */
export function holdTabInDialog(dialog: HTMLDialogElement, event: KeyboardEvent): boolean {
  if (event.key !== 'Tab' || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return false;
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || !dialog.contains(active)) return false;
  const items = tabbableElements(dialog);
  if (items.length === 0) {
    event.preventDefault();
    dialog.focus();
    return true;
  }
  const first = items[0] as HTMLElement;
  const last = items[items.length - 1] as HTMLElement;
  const boundary = event.shiftKey ? active === first || active === dialog : active === last || active === dialog;
  if (!boundary) return false;
  event.preventDefault();
  (event.shiftKey ? last : first).focus();
  return true;
}
