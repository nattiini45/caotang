/**
 * [editor-engine.md] §9 — where the editor's unsaved state lives: the store's autosave when the mount has one, the editor's own flag
 * when it does not. The store owns the debounce, the one write in flight, the failure and conflict states and the revision a write is
 * based on, so the editor has no timer or flush of its own; without a store there is no acknowledgement, so the editor keeps a flag.
 */
import type { Autosave, AutosaveStatus, FlushReport } from '@caotang/store';
import type { EditorSaveStatus } from './types.js';

export interface SaveTrack {
  unsaved(): boolean;
  /** The revision the editor's body is based on. */
  revision(): number | undefined;
  status(): EditorSaveStatus;
  /** A user edit. The body is a producer, read when the write needs it (once per window), not on every keystroke. */
  noteEdit(): void;
  /**
   * Takes the user's unsaved text now, before a change that is not theirs lands, so the write that follows sends what the user typed
   * and not the agent's change under the user's revision. A producer that fails to read leaves that hazard open; the store records the
   * failure, and the next mount is refused with `UnreadablePendingBodyError`.
   */
  capturePending(): void;
  /** The store moved to `revision`. Outstanding work keeps its base, so a stale body is never re-labelled (§9). */
  setRevision(revision: number): void;
  flush(): Promise<FlushReport[]>;
  /** An agent replacement puts `body` in the editor: the store rebases onto it, at `revision` when the caller names one. */
  reseat?(body: string, revision: number | undefined): Promise<void>;
  /** The replacement put the stored body in the editor, so the editor's own flag is clean. */
  clearLocal(): void;
  /** Teardown: a pending edit is sent, not lost, and the subscription ends first so the teardown's writes are not reported. */
  close(): void;
}

/** The store's status, in the shape the editor reports. */
const toSaveStatus = (status: AutosaveStatus): EditorSaveStatus => ({
  state: status.state,
  dirty: status.dirty,
  lastError: status.lastError,
  revisionConflict: status.revisionConflict,
});

/** The editor's own flag, for a document with no store to report on. Nothing fails without a store. */
const localSaveStatus = (dirty: boolean): EditorSaveStatus => ({
  state: dirty ? 'pending' : 'clean',
  dirty,
  lastError: null,
  revisionConflict: false,
});

/**
 * The store's track. The store is opened on the body the editor shows, at the revision that body is based on; `open` keeps any work
 * the store holds for this document, so a remount does not re-base it. Another document's save state is not this editor's to report.
 */
export const storeTrack = (
  autosave: Autosave,
  docId: string,
  seed: { readonly body: string; readonly revision: number },
  body: () => string,
  onStatus: ((status: EditorSaveStatus) => void) | undefined,
): SaveTrack => {
  autosave.open(docId, seed);
  const unsubscribe = autosave.subscribe((event) => {
    if (event.docId === docId) onStatus?.(toSaveStatus(event.status));
  });
  return {
    unsaved: () => autosave.status(docId).dirty,
    revision: () => autosave.status(docId).revision,
    status: () => toSaveStatus(autosave.status(docId)),
    noteEdit: () => autosave.noteEdit(docId, () => body()),
    capturePending: () => void autosave.pendingBodyOf(docId),
    setRevision: (revision) => autosave.open(docId, { body: body(), revision }),
    flush: () => autosave.flush(docId),
    // Without a named revision the base is the one the store reports now; `reseat` never moves a base back.
    reseat: (next, revision) => autosave.reseat(docId, { body: next, revision: revision ?? autosave.status(docId).revision }),
    clearLocal: () => {},
    close: () => {
      unsubscribe();
      void autosave.flush(docId);
    },
  };
};

/** The editor's own flag, kept by the session (`dirty`, `setDirty` answering whether it changed); each change is reported. */
export const localTrack = (
  seedRevision: number | undefined,
  dirty: () => boolean,
  setDirty: (value: boolean) => boolean,
  onStatus: ((status: EditorSaveStatus) => void) | undefined,
): SaveTrack => {
  let revision = seedRevision;
  const mark = (value: boolean): void => {
    if (setDirty(value)) onStatus?.(localSaveStatus(dirty()));
  };
  return {
    unsaved: dirty,
    revision: () => revision,
    status: () => localSaveStatus(dirty()),
    noteEdit: () => mark(true),
    capturePending: () => {},
    setRevision: (next) => {
      revision = next;
    },
    flush: async () => [],
    clearLocal: () => mark(false),
    close: () => {},
  };
};
