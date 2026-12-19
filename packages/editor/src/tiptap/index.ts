/**
 * `@caotang/editor/tiptap` — the live editor. The app mounts through this entry point.
 *
 * It is not re-exported from `@caotang/editor`: the barrel must stay importable without an engine, a DOM or a store, and everything
 * here needs a DOM, `@tiptap/core` and `@caotang/store`.
 */
export {
  createTiptapEditorApi,
  LoadSupersededError,
  StaleMountError,
  UnreadablePendingBodyError,
  UnsavedEditsError,
} from './adapter.js';
export type {
  EditorSaveStatus,
  LoadResult,
  SetContentOptions,
  TiptapEditorApi,
  TiptapEditorInstance,
  KeptCaret,
  TiptapMountOptions,
} from './instance/types.js';
export type { SuggestionLayer, SuggestionSpan } from './suggestions.js';
export type { GhostCallbacks, GhostPreview } from './ghost.js';
export { HISTORY_JOURNAL_VERSION, HISTORY_MAX_ENTRIES } from './history-journal.js';
export type { HistoryJournal, HistoryPort, JournalEntry } from './history-journal.js';
export { isAppLocalSource, caotangExtensions } from './extensions.js';
export type { InsertedPicture, PictureController, PictureOrigin, PicturesPort } from './pictures.js';
export { DEFAULT_EDITOR_LABELS } from './labels.js';
export type { EditorLabels } from './labels.js';
export type { CaotangExtensionOptions, CaotangRole } from './extensions.js';
export { isSafeLinkTarget, plainPasteHtml } from './paste.js';
export type { FootnoteNoteDeletion, FootnoteOrphan } from './footnotes.js';
