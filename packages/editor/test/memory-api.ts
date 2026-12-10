/**
 * A minimal in-memory `EditorApi`: the non-vacuity fixture, and a fixture only. An interface nothing
 * implements satisfies every test written about it, so `seam.test.ts` compiles this file's own text in
 * a conforming, a narrowed and a widened variant, and drives the same implementation.
 *
 * It holds a real ProseMirror state with the real history plugin (without one, an excluded transaction
 * is indistinguishable from no undo stack), routes every `historyExcluded` through `markLane`, takes
 * `captureAnchor`'s revision from an injected reader (§9: the store owns it; none means `null`), and
 * carries `readOnly` without enforcing it (Tiptap's `editable` does).
 */
import { EditorState } from '@tiptap/pm/state';
import type { Transaction } from '@tiptap/pm/state';
import { history, redo, undo } from '@tiptap/pm/history';
// §9's counting rule has one implementation, in the store — see `wordCount` below.
import { countBody } from '@caotang/store';
import {
  bodyOffsetFromPmPos,
  buildProjectionMap,
  insertionOf,
  markLane,
  parseWithDiagnostics,
  caotangSchema,
  serialize,
  textPositionFor,
} from '../src/index.js';
import type {
  EditorApi,
  EditorInstance,
  EditorMountOptions,
  EditorSelection,
  LaneOptions,
  ParseResult,
  TextAnchor,
} from '../src/index.js';

export interface MemoryApiOptions {
  /** §9: the store owns `doc.revision`; absent means "no store" and `captureAnchor` returns `null`. */
  readRevision?: () => number;
  /** §4: `mount` "fails only on a bad `host` (thrown, programmer error)". */
  requireHost?: (host: HTMLElement) => void;
}

export const createMemoryEditorApi = (options: MemoryApiOptions = {}): EditorApi => ({
  async mount(host: HTMLElement, opts: EditorMountOptions): Promise<EditorInstance> {
    (options.requireHost ?? defaultHostCheck)(host);
    // Awaited here, so `getContent()` never answers before the document exists.
    const loaded = await parseWithDiagnostics(opts.initialBody);
    return createInstance(opts, loaded, options.readRevision);
  },
});

/** §4's error-modes clause, in the only form the spec states it: a bad host throws. */
const defaultHostCheck = (host: HTMLElement): void => {
  if (host === null || host === undefined || typeof host !== 'object') {
    throw new TypeError('EditorApi.mount: host must be an element (programmer error)');
  }
};

const createInstance = (
  opts: EditorMountOptions,
  loaded: ParseResult,
  readRevision: (() => number) | undefined,
): EditorInstance => {
  let map = buildProjectionMap(loaded.doc);
  // The history plugin is what makes §7 expressible here.
  const state = { current: EditorState.create({ doc: loaded.doc, plugins: [history()] }) };
  let selection: EditorSelection | null = null;
  let destroyed = false;

  // §4's carrier: the diagnostics half of the load, by reference, ungrouped.
  opts.onLoadDiagnostics?.({ warnings: loaded.warnings, dialect: loaded.dialect });

  const announce = (): void => {
    const current = selection && selection.from === selection.to ? null : selection;
    opts.onSelectionChange?.(current);
  };

  /** The single dispatch point and the only reader of `laneOpts`, so no member can forget its lane. */
  const apply = (tr: Transaction, laneOpts?: LaneOptions): void => {
    if (destroyed) return;
    state.current = state.current.apply(markLane(tr, laneOpts));
    // §4: "Rebuilt on every doc change", undo included.
    map = buildProjectionMap(state.current.doc);
    opts.onChange?.();
  };

  const replace = (sel: EditorSelection, text: string, laneOpts?: LaneOptions): void => {
    const from = textPositionFor(map, sel.from);
    const to = textPositionFor(map, sel.to);
    if (from === null || to === null) return;
    const [start, end] = from <= to ? [from, to] : [to, from];
    // Body Markdown, read by the adapter's own `insertionOf`; `replace`, not `insertText`, which can
    // move the range. A transaction is what catches a constant offset in the map.
    const tr = state.current.tr;
    apply(
      text.length === 0 ? tr.delete(start, end) : tr.replace(start, end, insertionOf(text, caotangSchema)),
      laneOpts,
    );
    const at = bodyOffsetFromPmPos(map, start);
    selection = start === end ? null : { from: at, to: at + text.length };
    announce();
  };

  const instance: EditorInstance = {
    getContent: () => serialize(state.current.doc),
    setContent: async (body: string, laneOpts?: LaneOptions) => {
      const next = await parseWithDiagnostics(body);
      apply(
        state.current.tr.replaceWith(0, state.current.doc.content.size, next.doc.content),
        // §7 rules 2 and 3: restore-to-before-turn is this call with the option set.
        laneOpts,
      );
      // A replace is a load too, so it reports through §4's carrier.
      opts.onLoadDiagnostics?.({ warnings: next.warnings, dialect: next.dialect });
      selection = null;
      announce();
    },

    getSelection: () => (selection && selection.from !== selection.to ? { ...selection } : null),

    captureAnchor: (): TextAnchor | null => {
      if (!selection || selection.from === selection.to) return null;
      if (!readRevision) return null;
      const body = map.body;
      return {
        from: selection.from,
        to: selection.to,
        exact: body.slice(selection.from, selection.to),
        prefix: body.slice(Math.max(0, selection.from - 32), selection.from),
        suffix: body.slice(selection.to, Math.min(body.length, selection.to + 32)),
        capturedRevision: readRevision(),
      };
    },

    revealRange: (sel: EditorSelection) => {
      selection = { from: sel.from, to: sel.to };
      announce();
    },

    insertAtSelection: (text: string, laneOpts?: LaneOptions) => {
      // No selection means the caret is at the start of the body.
      const at = selection ? { from: selection.to, to: selection.to } : { from: 0, to: 0 };
      replace(at, text, laneOpts);
    },

    replaceRange: (sel: EditorSelection, text: string, laneOpts?: LaneOptions) =>
      replace(sel, text, laneOpts),

    // §8's two named methods; the ghost region itself is §8's slice.
    ghost: {
      append: () => {
        /* the streamed text lives in the ghost instance, which is not this slice */
      },
      clear: () => {
        /* likewise */
      },
    },

    // §9: "words = block text split on whitespace; chars = body-projection length", delegated to the
    // store's `countBody` so there is one rule.
    wordCount: () => countBody(map.body),

    focus: () => {
      /* nothing to focus without a view */
    },

    destroy: () => {
      destroyed = true;
    },
  };

  // The driver's undo/redo run through `apply`, so the projection map is rebuilt as for any change.
  const runCommand = (cmd: (st: EditorState, dispatch: (tr: Transaction) => void) => boolean): boolean =>
    cmd(state.current, (tr) => apply(tr));

  drivers.set(instance, {
    /** A user keystroke: a raw `insertText` with no lane option, as a view dispatches it. */
    keystroke: (text: string, at: number) => {
      apply(state.current.tr.insertText(text, at));
    },
    undo: () => runCommand(undo),
    redo: () => runCommand(redo),
    state: () => state.current,
  });

  return instance;
};

/**
 * The user-side operations, for a test that needs Lane 1: §4's `EditorInstance` has no undo member
 * (Ctrl+Z is the adapter's keymap). Test-only, reached by {@link driverFor} rather than a member.
 */
export interface MemoryDriver {
  keystroke(text: string, at: number): void;
  undo(): boolean;
  redo(): boolean;
  state(): EditorState;
}

const drivers = new WeakMap<EditorInstance, MemoryDriver>();

export const driverFor = (instance: EditorInstance): MemoryDriver => {
  const driver = drivers.get(instance);
  if (!driver) {
    throw new TypeError('driverFor: not a memory-api instance (mount through createMemoryEditorApi)');
  }
  return driver;
};
