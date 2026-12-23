/**
 * Rendering for the app's component tests: a React root on a host element in the jsdom page, and static markup with the
 * catalogue in place. A file that mounts declares `// @vitest-environment jsdom`.
 */
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { i18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { afterEach, beforeEach } from 'vitest';

/** What jsdom lacks and a component reaches for, stubbed for the mount and restored at unmount. */
export type DomStub =
  /** `HTMLDialogElement`'s `showModal` and `close`, which set `open` (and `close` fires its event). */
  | 'dialog'
  /** `matchMedia`, matching nothing. */
  | 'matchMedia'
  /** `ResizeObserver`, observing nothing. */
  | 'resizeObserver'
  /** `requestAnimationFrame` on a timer of `MountOptions.frame` milliseconds (default 0), and `cancelAnimationFrame`. */
  | 'raf'
  /** `getAnimations` (none), `scrollIntoView`, `checkVisibility` (visible), and `showPopover`/`hidePopover`. */
  | 'layout';

const noop = (): undefined => undefined;

const STUBS: Record<DomStub, (options: MountOptions) => [object, string, unknown][]> = {
  dialog: () => [
    [HTMLDialogElement.prototype, 'showModal', function (this: HTMLDialogElement) { this.open = true; }],
    [HTMLDialogElement.prototype, 'close', function (this: HTMLDialogElement) { this.open = false; this.dispatchEvent(new Event('close')); }],
  ],
  matchMedia: () => [[globalThis, 'matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} })]],
  resizeObserver: () => [[globalThis, 'ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }]],
  raf: (options) => [
    [globalThis, 'requestAnimationFrame', (callback: FrameRequestCallback) => Number(setTimeout(() => callback(performance.now()), options.frame ?? 0))],
    [globalThis, 'cancelAnimationFrame', clearTimeout],
  ],
  layout: () => [
    [Element.prototype, 'getAnimations', () => []],
    [Element.prototype, 'scrollIntoView', noop],
    [Element.prototype, 'checkVisibility', () => true],
    [HTMLElement.prototype, 'showPopover', noop],
    [HTMLElement.prototype, 'hidePopover', noop],
  ],
};

/** Defines `key` on `target` and returns what puts the previous own property (or its absence) back. */
function patch(target: object, key: string, value: unknown): () => void {
  const previous = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, enumerable: true, writable: true, value });
  return () => {
    if (previous === undefined) Reflect.deleteProperty(target, key);
    else Object.defineProperty(target, key, previous);
  };
}

export interface MountOptions {
  /** Wraps each render in the app's `I18nProvider`. Default true. */
  readonly i18n?: boolean;
  /** The host element's id. */
  readonly id?: string;
  readonly stubs?: readonly DomStub[];
  /** The `raf` stub's frame length in milliseconds, for a case that steps fake timers frame by frame. Default 0. */
  readonly frame?: number;
}

export interface View {
  /** The element the root renders into, appended to the page's body. */
  readonly host: HTMLDivElement;
  /** Renders `node` inside `act`. */
  render(node: ReactNode): Promise<void>;
  /** Unmounts inside `act`, removes the host, and restores what the mount stubbed. */
  unmount(): Promise<void>;
}

/** A React root on a fresh host element, with React's act environment on (and `options.stubs` stubbed) until it unmounts. */
export function mount(options: MountOptions = {}): View {
  const restores = [patch(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)];
  for (const stub of options.stubs ?? []) for (const [target, key, value] of STUBS[stub](options)) restores.push(patch(target, key, value));
  const host = document.createElement('div');
  if (options.id !== undefined) host.id = options.id;
  document.body.append(host);
  const root = createRoot(host);
  const wrap = options.i18n === false ? (node: ReactNode) => node : (node: ReactNode) => <I18nProvider i18n={i18n}>{node}</I18nProvider>;
  return {
    host,
    render: (node) => act(async () => root.render(wrap(node))),
    async unmount() {
      // A case may unmount early; the second call, from `setupView`'s teardown, then finds nothing left to undo.
      const undo = restores.splice(0).reverse();
      if (undo.length === 0) return;
      await act(async () => root.unmount());
      host.remove();
      for (const restore of undo) restore();
    },
  };
}

/**
 * Mounts before each case and unmounts after it; the view it returns is the current case's. Call it after the file's own hooks
 * to mount last and unmount first, as a hand-written `beforeEach`/`afterEach` pair around them would.
 */
export function setupView(options: MountOptions = {}): View {
  let current: View | null = null;
  const live = (): View => {
    if (current === null) throw new Error('The view is mounted only while a case runs.');
    return current;
  };
  beforeEach(() => {
    current = mount(options);
  });
  afterEach(async () => {
    await current?.unmount();
    current = null;
  });
  return {
    get host() {
      return live().host;
    },
    render: (node) => live().render(node),
    unmount: () => live().unmount(),
  };
}

/** The static markup of `node` with the app's catalogue in place. */
export function renderMarkup(node: ReactNode): string {
  return renderToStaticMarkup(<I18nProvider i18n={i18n}>{node}</I18nProvider>);
}

export interface ButtonOptions {
  /** Matches the button's trimmed text rather than its exact text. Default false. */
  readonly trim?: boolean;
  /** Matches the button's `aria-label` rather than its text. Default false. */
  readonly label?: boolean;
  /** Ignores buttons in a closed `<dialog>`. Default false. */
  readonly openDialogsOnly?: boolean;
}

/** The button under `root` whose text (or, with `label`, `aria-label`) is `text`; throws when there is none. */
export function findButton(root: ParentNode, text: string, options: ButtonOptions = {}): HTMLButtonElement {
  const found = [...root.querySelectorAll('button')].find((candidate) => {
    if (options.openDialogsOnly === true && !(candidate.closest('dialog')?.open ?? true)) return false;
    if (options.label === true) return candidate.getAttribute('aria-label') === text;
    const content = candidate.textContent;
    return (options.trim === true ? content?.trim() : content) === text;
  });
  if (found === undefined) throw new Error(`Missing button: ${text}`);
  return found;
}

export interface WordsOptions {
  /** Keeps the bidi isolation marks writer text carries (U+2066–U+2069). Default false. */
  readonly keepIsolates?: boolean;
  /** Reads `&gt;` as `>`. Default false. */
  readonly decodeGt?: boolean;
}

/** The visible words of markup: tags become spaces and runs of white space one space. */
export function words(html: string, options: WordsOptions = {}): string {
  let text = html.replace(/<[^>]+>/g, ' ');
  if (options.keepIsolates !== true) text = text.replace(/[\u2066-\u2069]/g, '');
  if (options.decodeGt === true) text = text.replace(/&gt;/g, '>');
  return text.replace(/\s+/g, ' ');
}
