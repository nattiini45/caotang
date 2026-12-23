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
  /**
   * A user edit: forwarded to the store's clock, or counted locally when there is no store.
   *
   * The body is offered as a **producer** (§9): the body belongs to the write, not to
   * the keystroke, so the text is read when the write needs it — once per window —
   * rather than rendered on the leading edge of every keystroke and thrown away.
   */
  noteEdit(): void;
  /**
   * The user's unsaved text, taken now, while the document still holds it.
   *
   * §9's window holds the body of the user's last edit, and the body belongs to the
   * **write**, not to the keystroke that armed the window: the editor offers a
   * producer, and the scheduler reads the text when the body is needed. So a change
   * that is not the user's — an agent apply, a restore, a body that arrived from
   * elsewhere — must not be read by that producer as if the user had typed it, and
   * must not be written under the user's revision.
   *
   * Asking the store for the pending body takes the text as it is now and keeps it:
   * the write that follows sends what the user typed, and the agent's change is the
   * agent's own write to make. This is asked for *before* the change lands, which is
   * the only moment the user's text is still the document's text.
   *
   * The store's `pendingBodyOf` is the ask: it produces a producer's body once and
   * keeps it, so the flush that follows writes that same text without asking again.
   *
   * **What the ask cannot do is freeze a text it could not read.** The producer
   * yields the editor's own text, so a read that fails is that text failing to be
   * read: the capture leaves the store's pending source a producer still, and the
   * change lands on top of it. The next attempt reads the text again, and what it
   * reads then is the text the change left behind — so a producer that failed once
   * and then succeeded stores the change's text under the user's revision. That is
   * the hazard this capture closes, and a failed read is the one case where it
   * stays open; the store records the failure, so the "unsaved changes" indicator
   * is what the writer has.
   *
   * **A text the store could not read also refuses the next mount.** The mount
   * shows the store's unsaved body, and a body it could not read is not a body it
   * can show: mounting over it would replace the store's work with a body that
   * does not have it. So the mount is refused with `UnreadablePendingBodyError`,
   * which names the failure rather than blaming a store that has not moved. The
   * store keeps the text, and the mount reads it again — the flush a mount makes
   * asks a failed producer once more, so a text that can be read now is stored, and
   * one that cannot is still the store's to keep.
   *
   * **The lane is the one the adapter reads everywhere.** A change that is not the
   * user's is a transaction carrying `addToHistory: false`, and `markLane` is the
   * only writer of that meta — so a change that arrives without it is a user
   * change by §7's own definition, and it is counted as one.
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
 * the store holds for this document, so a remount does not re-base it.
 *
 * §9's indicator: the store announces each change to a document's save state. Another document's change is not this editor's to
 * report, so it is filtered here, and the subscription ends with the editor (`close` first, so the teardown's own writes are not
 * reported back to the app).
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
