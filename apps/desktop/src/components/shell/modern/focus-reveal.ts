/**
 * The key presses that brought focus mode's faded chrome back (modern-interface.md §8.8), for a surface that answers Escape itself.
 *
 * Focus mode writes its state straight to the stage's `data-focus`, so that a key's own reveal shows the chrome before the browser
 * moves focus. A surface that answers Escape (Scene info, §8.2) leaves the key that brought the chrome back alone, so focus mode
 * marks that key here: whichever of the two window listeners runs first, the surface reads the same answer. A press while the chrome
 * is already shown is not marked and stays the surface's own. A module with no imports, because focus mode is a lazy chunk and a
 * surface in Modern's first load must not import it.
 */

const reveals = new WeakSet<KeyboardEvent>();

/** Marks `event` as the key press that brought the faded chrome back. */
export function markChromeReveal(event: KeyboardEvent): void {
  reveals.add(event);
}

/** Whether `event` is the key press that brought the faded chrome back. */
export function chromeRevealedBy(event: KeyboardEvent): boolean {
  return reveals.has(event);
}

/**
 * Whether focus mode has the chrome faded now: the stage's `data-focus`, which focus mode writes straight to the DOM. Read as well as
 * the mark, so that a surface answering Escape from outside the panel (Scene info, §8.2) yields the key that is about to bring the
 * chrome back whichever of the two window listeners runs first, and answers the next one itself.
 */
export function chromeHidden(): boolean {
  return document.querySelector('.modern-stage')?.getAttribute('data-focus') === 'hidden';
}
