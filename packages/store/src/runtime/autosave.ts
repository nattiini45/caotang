/**
 * Debounced autosave — [project-format.md §4](docs/architecture/project-format.md) ("flush ≥ 800 ms after last edit, plus flush on
 * `visibilitychange`/`pagehide`/`beforeunload`") and [editor-engine.md §9](docs/architecture/editor-engine.md)'s dirty pipeline.
 * The lifecycle itself is the `document.autosave` reducer in `autosave-machine.ts`; this file is its clock, ports and effects.
 *
 * - **Not a second write path.** Every flush goes through `writeDocumentBody` (or the `doc.write` dispatch), so each write is one
 *   IndexedDB transaction by inheritance.
 * - **The body belongs to the write, not the keystroke.** An edit may carry a producer, called when the body is needed (at the
 *   flush, or by `pendingBodyOf`) and cached after, so an editor that renders on demand renders once per window.
 * - **The revision is never computed here.** `open()` seeds it and every later one is what the store's write returned.
 * - **One write in flight per document.** A second concurrent write would carry the revision the first is about to replace and
 *   conflict with itself; the pending body waits and is written against the revision that write produced.
 * - **A failure is a state, not a loop.** A failed write keeps the body, records the error and arms nothing; the next edit,
 *   lifecycle flush or explicit `flush()` retries. A failed producer is the one exception: the window is armed once more for it
 *   (the slot says `pending` meanwhile), and an explicit flush asks it again. A conflict is never retried: the same stale
 *   `expectedRevision` can only conflict again.
 * - **A failure keeps the newest body.** A pending body is a whole document taken after the one that failed, so it replaces it
 *   whatever its content (recency, not containment: an undo mid-write contains none of the failed body).
 * - **A rebase is not a write.** {@link Autosave.reseat} waits out the running write, drops the unsaved body and moves the stored
 *   body and base revision in one step, never backwards.
 */

import type { DocWriteParams } from '@caotang/bus';
import { assertNever } from '@caotang/machine';
import { autosaveSlot, stepAutosave, type AutosaveSlot, type AutosaveSlotEvent, type AutosaveEffect, type Production } from './autosave-machine.js';
import { countBody } from '../word-count.js';
import type { SessionTracker } from '../sessions.js';
import {
  RevisionConflictError,
  writeDocumentBody,
  type RuntimeStore,
  type WriteDocumentResult,
} from './store.js';

/** §4: "flush ≥ 800 ms after last edit". */
export const AUTOSAVE_DEBOUNCE_MS = 800;

/**
 * The timer seam: a parameter rather than the global, because the IndexedDB binding schedules its own work on real
 * `setTimeout(…, 0)` and a faked global clock would freeze the storage underneath the debounce.
 */
export interface AutosaveClock {
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const systemClock: AutosaveClock = {
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** Where the §4 lifecycle flush comes from: a port, so a test can drive the browser events exactly. */
export interface FlushSignalSource {
  /** Begin signalling; returns an unsubscribe. */
  subscribe(listener: () => void): () => void;
}

export interface FlushSignalTargets {
  /** `document` — fires `visibilitychange`. */
  readonly visibility: EventTarget;
  /** `window` — fires `pagehide` and `beforeunload`. */
  readonly page: EventTarget;
}

/** The §4 lifecycle events, and the target each fires on. */
const LIFECYCLE_EVENTS = [['visibility', 'visibilitychange'], ['page', 'pagehide'], ['page', 'beforeunload']] as const;

/**
 * The browser binding for the §4 lifecycle flush. The handler is unconditional: a document with nothing pending flushes nothing,
 * so a redundant fire costs no transaction, while a wrong filter would lose an edit. A teardown flush only *starts* the write,
 * which is why the dirty state stays observable and the app also keeps a pending journal (`apps/desktop/src/app/pending-journal.ts`).
 */
export function domFlushSignals(targets: FlushSignalTargets): FlushSignalSource {
  return {
    subscribe(listener) {
      for (const [target, type] of LIFECYCLE_EVENTS) targets[target].addEventListener(type, listener);
      return () => {
        for (const [target, type] of LIFECYCLE_EVENTS) targets[target].removeEventListener(type, listener);
      };
    },
  };
}

export interface DocumentWriteRequest {
  readonly projectId: string;
  readonly docId: string;
  readonly body: string;
  /** §9: "autosave flushes carry the revision they were based on"; always set, because `open()` supplies it. */
  readonly expectedRevision: number;
}

/**
 * The one seam between this scheduler and storage: the runtime store's `writeDocumentBody`, or a `doc.write` dispatch (one undo
 * group per debounce window, [command-bus.md §9](docs/architecture/command-bus.md)) whose params this request mirrors.
 */
export type DocumentWriter = (request: DocumentWriteRequest) => Promise<WriteDocumentResult>;

/**
 * What the "unsaved changes" indicator renders from: `clean`, `pending` (a flush is scheduled), `saving` (a write is in flight),
 * `error` (the last flush failed and no retry is armed) or `conflict` (the stored revision moved; the newest body is kept).
 *
 * `error` implies a failure but not the converse: a failure a newer edit answered is `pending`, as is a failed producer whose one
 * retry is armed, and a body edited back to what is stored is `clean`. `AutosaveStatus.lastError` is where a failure is visible.
 */
export type AutosaveState = AutosaveSlot['kind'];

export interface AutosaveStatus {
  readonly state: AutosaveState;
  /** §9's dirty flag: a body is unsaved or mid-write, and it stays set after a failed write. */
  readonly dirty: boolean;
  /** The revision the next flush will be based on. */
  readonly revision: number;
  /** The latest producer/read/write failure; revisionConflict separately retains an unresolved revision refusal. */
  readonly lastError: unknown | null;
  readonly revisionConflict: boolean;
}

export interface AutosaveEvent {
  readonly docId: string;
  readonly status: AutosaveStatus;
  /**
   * The last body the scheduler knows, not the unsaved body: an edit offered as a producer is read only when needed, so its own
   * notice still carries the previous body. An editor comparing this with its own text must read a difference as "not caught up
   * yet", not as a foreign change. Carried by reference.
   */
  readonly body: string;
}

export type FlushOutcome =
  /** A write committed and changed the body. */
  | 'saved'
  /** Nothing to do, or the body was already exactly what is stored. */
  | 'unchanged'
  /** A write for this document is already in flight; the caller joined it. */
  | 'skipped'
  /** The write failed, or the producer failed to yield the body; the cause is in {@link FlushReport.error}. */
  | 'failed'
  /** [command-bus.md §6](docs/architecture/command-bus.md)'s optimistic-concurrency mismatch. */
  | 'conflict';

export interface FlushReport {
  readonly docId: string;
  readonly outcome: FlushOutcome;
  /** The revision after a successful write. */
  readonly revision?: number;
  readonly error?: unknown;
}

/**
 * The bus route for a flush: [command-bus.md §9](docs/architecture/command-bus.md)'s `doc.write` params, always with
 * `expectedRevision`. When given it replaces the write port; issuing the command is the caller's, which holds the bus context.
 */
export type DocumentDispatch = (params: DocWriteParams) => Promise<WriteDocumentResult>;

interface AutosaveCommonOptions {
  readonly projectId: string;
  readonly clock?: AutosaveClock;
  /** Omit for no lifecycle flush; the app passes {@link domFlushSignals}. */
  readonly signals?: FlushSignalSource;
  readonly debounceMs?: number;
  /** Route flushes through the bus as `doc.write`; see {@link DocumentDispatch}. */
  readonly dispatch?: DocumentDispatch;
  /** The writing-session tracker (sessions.ts) each changing flush is counted into; begin and end stay the caller's. */
  readonly sessions?: SessionTracker;
}

/** Exactly one way to write: the runtime store directly, or a writer port. "Both" and "neither" are type errors. */
export type AutosaveOptions = AutosaveCommonOptions &
  (
    | {
        readonly source: 'store';
        readonly store: RuntimeStore;
        /** Overrides the store binding — the seam for a test or a spy. */
        readonly write?: DocumentWriter;
      }
    | {
        readonly source: 'write';
        readonly write: DocumentWriter;
        readonly store?: never;
      }
  );

/**
 * The body an edit offers: the text, or a producer called once per pending edit when the body is needed. A producer runs inside the
 * scheduler: a `flush()` it calls during a flush joins that flush (`skipped`); outside a flush (through `pendingBodyOf`) it flushes
 * for real; a `noteEdit()` it makes is a newer edit.
 */
export type BodySource = string | (() => string);

export interface Autosave {
  /** Begin autosaving a document at a known revision; the seed body is what the first flush compares against. */
  open(docId: string, seed: { body: string; revision: number }): void;
  /** The editor's `onChange`: record the newest body (or its producer) and re-arm the window. */
  noteEdit(docId: string, body: BodySource): void;
  /** Flush now, bypassing the debounce: one document, or every dirty one. A failed producer is asked again. */
  flush(docId?: string): Promise<FlushReport[]>;
  status(docId: string): AutosaveStatus;
  /** Documents with unsaved work — what §8's close-if-dirty asks. */
  dirtyDocIds(): string[];
  /**
   * The unsaved body waiting for a write, or `null`: nothing waits, the waiting producer failed, or a producer for the document is
   * running now. Producing the body caches it for the flush that follows (this read's one side effect); a producer failure is
   * recorded on `lastError` and told to subscribers without changing the state.
   */
  pendingBodyOf(docId: string): string | null;
  /**
   * Rebase a document onto a body the store now holds (editor-engine §9: a restore, agent apply or undo-all). Waits out a write in
   * flight, then drops the pending body (including edits made during the wait) and sets the stored body and base revision in one
   * step. The base never moves backwards. Nothing is written.
   */
  reseat(docId: string, seed: { body: string; revision: number }): Promise<void>;
  subscribe(listener: (event: AutosaveEvent) => void): () => void;
  dispose(): void;
}

interface DocumentSlot {
  readonly id: string;
  current: AutosaveSlot;
  timer: unknown;
  inFlight: Promise<WriteDocumentResult> | null;
}

/** §9's dirty flag: a body is unsaved or mid-write. */
const isDirty = (slot: DocumentSlot): boolean => slot.current.pending !== null || slot.current.kind === 'saving';

/** Resolves once no write for the slot is in flight, whatever those writes settled to. */
async function writesSettled(slot: DocumentSlot): Promise<void> {
  while (slot.inFlight !== null) await slot.inFlight.catch(() => undefined);
}

export function createAutosave(options: AutosaveOptions): Autosave {
  const projectId = options.projectId;
  const sessions = options.sessions;
  const writePort: DocumentWriter = options.source === 'write'
    ? options.write
    : (options.write ?? ((request) => writeDocumentBody(options.store, request)));
  const dispatch = options.dispatch;
  const write: DocumentWriter = dispatch === undefined ? writePort : (request) =>
    dispatch({ docId: request.docId, body: request.body, expectedRevision: request.expectedRevision });
  const clock = options.clock ?? systemClock;
  const debounceMs = options.debounceMs ?? AUTOSAVE_DEBOUNCE_MS;
  const slots = new Map<string, DocumentSlot>();
  const listeners = new Set<(event: AutosaveEvent) => void>();
  let detachSignals: (() => void) | null = null;
  let disposed = false;

  function assertLive(): void {
    if (disposed) throw new Error('this autosave has been disposed');
  }

  function statusOf(slot: DocumentSlot): AutosaveStatus {
    const state = slot.current;
    return {
      state: state.kind,
      dirty: isDirty(slot),
      revision: state.revision,
      lastError: state.lastError,
      revisionConflict: state.revisionConflict,
    };
  }

  function emit(slot: DocumentSlot): void {
    const event: AutosaveEvent = { docId: slot.id, status: statusOf(slot), body: slot.current.latestBody };
    for (const listener of listeners) listener(event);
  }

  function cancelTimer(slot: DocumentSlot): void {
    if (slot.timer !== null) clock.clearTimeout(slot.timer);
    slot.timer = null;
  }

  function send(slot: DocumentSlot, event: AutosaveSlotEvent): readonly AutosaveEffect[] {
    const next = stepAutosave(slot.current, event);
    slot.current = next.slot;
    for (const effect of next.effects) {
      switch (effect.type) {
        case 'cancel-window': cancelTimer(slot); break;
        case 'arm-window':
          cancelTimer(slot);
          slot.timer = clock.setTimeout(() => {
            slot.timer = null;
            send(slot, { type: 'window-fired' });
            void runFlush(slot.id);
          }, debounceMs);
          break;
        case 'notify': emit(slot); break;
        case 'drain':
          if (slot.current.pending !== null && !slot.current.scheduled) void runFlush(slot.id);
          break;
        case 'write': break;
        default: assertNever(effect);
      }
    }
    return next.effects;
  }

  function materialize(slot: DocumentSlot, forWrite: boolean): Production | null {
    const pending = slot.current.pending;
    if (pending === null) return null;
    if (pending.body !== null) return { ok: true, body: pending.body };
    if (slot.current.producing) return null;
    if (pending.failure !== null && !forWrite) return { ok: false, error: pending.failure };
    if (forWrite && pending.attempts >= 2) return {
      ok: false, error: pending.failure ?? new Error('the producer failed without a reason'),
    };
    send(slot, { type: 'produce', forWrite });
    let result: Production;
    try {
      result = { ok: true, body: typeof pending.source === 'string' ? pending.source : pending.source() };
    } catch (error) {
      result = { ok: false, error: error ?? new Error('the producer failed without a reason') };
    }
    send(slot, { type: 'produced', source: pending.source, result });
    return result;
  }

  async function runFlush(docId: string): Promise<FlushReport> {
    const slot = slots.get(docId);
    if (!slot || slot.current.producing) return { docId, outcome: 'skipped' };
    send(slot, { type: 'cancel-window' });
    if (slot.current.pending === null || slot.current.reseating > 0 || slot.inFlight !== null) {
      return { docId, outcome: 'skipped' };
    }
    const source = slot.current.pending.source;
    const production = materialize(slot, true);
    if (production === null) return { docId, outcome: 'skipped' };
    if (!production.ok) {
      send(slot, { type: 'producer-failed', error: production.error });
      return { docId, outcome: 'failed', error: production.error };
    }
    if (slot.current.pending === null) return { docId, outcome: 'skipped' };
    const effects = send(slot, { type: 'take', source, body: production.body });
    const writing = effects.find((effect) => effect.type === 'write');
    if (writing === undefined) return { docId, outcome: 'unchanged', revision: slot.current.revision };
    try {
      const attempt = Promise.resolve(write({
        projectId, docId, body: writing.body, expectedRevision: writing.revision,
      }));
      slot.inFlight = attempt;
      const result = await attempt;
      slot.inFlight = null;
      if (result.changed && sessions !== undefined && sessions.isOpen()) sessions.noteWrite({
        docId, wordsBefore: countBody(writing.before).words, wordsAfter: countBody(writing.body).words,
      });
      send(slot, { type: 'written', revision: result.revision });
      return { docId, outcome: result.changed ? 'saved' : 'unchanged', revision: result.revision };
    } catch (error) {
      slot.inFlight = null;
      const conflict = error instanceof RevisionConflictError;
      send(slot, { type: 'write-failed', error, conflict });
      return { docId, outcome: conflict ? 'conflict' : 'failed', error };
    }
  }

  async function flush(docId?: string): Promise<FlushReport[]> {
    const ids = docId !== undefined ? [docId] : [...slots.keys()];
    const reports: FlushReport[] = [];
    for (const id of ids) {
      const slot = slots.get(id);
      if (!slot) { reports.push({ docId: id, outcome: 'skipped' }); continue; }
      await writesSettled(slot);
      send(slot, { type: 'reset-budget' });
      reports.push(await runFlush(id));
    }
    return reports;
  }

  function open(docId: string, seed: { body: string; revision: number }): void {
    assertLive();
    const existing = slots.get(docId);
    if (existing) { send(existing, { type: 'open', ...seed }); return; }
    const slot: DocumentSlot = { id: docId, current: autosaveSlot(seed.body, seed.revision), timer: null, inFlight: null };
    slots.set(docId, slot);
    emit(slot);
  }

  function noteEdit(docId: string, body: BodySource): void {
    assertLive();
    const slot = slots.get(docId);
    if (!slot) throw new Error(
      `cannot autosave "${docId}": it was never opened, so there is no revision to base the write on`,
    );
    send(slot, { type: 'edit', source: body });
  }

  async function reseat(docId: string, seed: { body: string; revision: number }): Promise<void> {
    assertLive();
    const slot = slots.get(docId);
    if (!slot) throw new Error(`cannot reseat "${docId}": it was never opened, so there is no stored body to rebase`);
    send(slot, { type: 'reseat' });
    await writesSettled(slot);
    send(slot, { type: 'reseated', ...seed });
  }

  if (options.signals) detachSignals = options.signals.subscribe(() => {
    if (!disposed) void flush();
  });

  return {
    open, noteEdit, flush,
    status(docId) {
      const slot = slots.get(docId);
      return slot ? statusOf(slot) : { state: 'clean', dirty: false, revision: 0, lastError: null, revisionConflict: false };
    },
    dirtyDocIds: () => [...slots.values()].filter(isDirty).map((slot) => slot.id).sort(),
    pendingBodyOf(docId) {
      const slot = slots.get(docId);
      if (!slot) return null;
      const production = materialize(slot, false);
      if (production === null) return null;
      if (production.ok) return production.body;
      send(slot, { type: 'read-failed', error: production.error });
      return null;
    },
    reseat,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose() {
      disposed = true;
      for (const slot of slots.values()) send(slot, { type: 'cancel-window' });
      detachSignals?.();
      detachSignals = null;
      listeners.clear();
    },
  };
}
