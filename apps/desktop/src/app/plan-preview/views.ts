/**
 * The view shapes a plan card's step preview is drawn from (agent-harness §3 rows 7, 9 and 13): synopsis rows, codex entry diffs,
 * restructure rows, shot lists, notes diffs, the Ink preview, the coherence review plan, the transcription schedule, and the
 * closed preview kinds read from the harness. Pure types and the one marker constant; the words live in words.ts, the readers
 * in readers.ts and the cost lines in cost.ts.
 */
import type { ComicPreview, NotesDiffSegment, StepCost, TimelineCard } from '@caotang/harness';

/** One synopsis a batch writes: the document, whether the synopsis is new or replaces one, the text and its word count. */
export interface SynopsisPreviewRow {
  readonly doc: string;
  readonly action: 'create' | 'replace';
  readonly synopsis: string;
  readonly words: number;
}

/** One field a codex update changes, with the value it had and the value it gets, both as the preview states them. */
export interface CodexPreviewChange {
  readonly field: string;
  readonly from: string;
  readonly to: string;
}

/** One codex entry a write changes: a new entry, or an update with its changed fields, the documents it joins or leaves, and its flags. */
export interface CodexPreviewEntry {
  readonly name: string;
  readonly action: 'create' | 'update';
  readonly changes: readonly CodexPreviewChange[];
  readonly attached: readonly string[];
  readonly detached: readonly string[];
  readonly flags: readonly string[];
}

/** One node a restructure creates, moves or renames: where it was, and where it lands. */
export interface TreePreviewRow {
  readonly title: string;
  readonly change: string;
  readonly from: string;
  readonly to: string;
}

/** One shot a derive creates: its number in the proposed list, its card title and its spec row (storyboard.md §4). */
export interface ShotPreviewRow {
  readonly number: number;
  readonly title: string;
  /** The camera spec in one line (shot size, angle, movement and duration), or empty when the shot has none. */
  readonly spec: string;
}

/** The shot list a derive proposes, and the storyboard folder it creates: each shot's row, the tree diff lines, and the plan's notes. */
export interface ShotsPreviewView {
  readonly kind: 'shots';
  readonly folder: string;
  readonly shots: readonly ShotPreviewRow[];
  readonly lines: readonly string[];
  readonly notes: readonly string[];
}

/** What `notes.replace` does to a document's notes, word by word, old to new (agent-harness §3). */
export interface NotesPreviewView {
  readonly kind: 'notes';
  readonly doc: string;
  /** What the text is, in the card's words: a document's notes, a memory note, or CAOTANG.md. */
  readonly subject: 'notes' | 'memory' | 'instructions';
  readonly segments: readonly NotesDiffSegment[];
  readonly wordsBefore: number;
  readonly wordsAfter: number;
}

/** A step's preview in the words the card draws. */
export type StepPreviewView =
  | NotesPreviewView
  | { readonly kind: 'synopses'; readonly rows: readonly SynopsisPreviewRow[] }
  | { readonly kind: 'codex'; readonly entries: readonly CodexPreviewEntry[] }
  | { readonly kind: 'tree'; readonly lines: readonly string[]; readonly rows: readonly TreePreviewRow[] }
  | ReviewPreviewView
  | TranscriptionPreviewView
  | ComicPreview
  | TimelineCard
  | InkPreviewView
  | ShotsPreviewView;

/** The Ink a dialogue step writes to its container, and what the dialogue module says about it (dialogue-narrative.md §7). */
export interface InkPreviewView {
  readonly kind: 'ink';
  readonly container: string;
  readonly ink: string;
  readonly newBeats: readonly string[];
  readonly warnings: readonly string[];
}

/** One document a coherence review reads, as its plan states it: its token estimate, and what the budget left out of its prompt. */
export interface ReviewPreviewDocument {
  readonly title: string;
  readonly tokens: number;
  readonly truncated: boolean;
  /** Codex entries and story-so-far blocks the budget left out, by name. */
  readonly left: readonly string[];
}

/** A coherence review's plan (coherence.md §7 tool 16): what it reads, its cost bound by stage, and the first prompt. */
export interface ReviewPreviewView {
  readonly kind: 'review';
  readonly documents: readonly ReviewPreviewDocument[];
  readonly extractCalls: number;
  readonly verifyCallsAtMost: number;
  readonly totalTokensAtMost: number;
  readonly maxFindings: number;
  readonly overGuard: boolean;
  readonly prompt: string;
}

export interface TranscriptionPreviewPage {
  readonly assetId: string;
  readonly title: string;
  readonly file: string;
  readonly width?: number;
  readonly height?: number;
}

export interface TranscriptionRouteView {
  readonly label: string;
  readonly model: string;
}

/** The approved request schedule, routes and page thumbnails of `pictures.transcribe`. */
export interface TranscriptionPreviewView {
  readonly kind: 'transcription';
  readonly into: 'new-document' | 'searchable';
  readonly language: string;
  readonly secondRead?: { readonly profileId: string; readonly model?: string };
  readonly pages: readonly TranscriptionPreviewPage[];
  readonly batchSizes: readonly number[];
  readonly warnings: readonly string[];
  readonly requests: number;
  readonly maxRequests: number;
  readonly promptTokens: number;
  readonly outputTokens: number;
  readonly routes: { readonly primary: TranscriptionRouteView; readonly second?: TranscriptionRouteView };
  readonly routeCosts: { readonly primary?: StepCost; readonly second?: StepCost };
}

/**
 * The `from` a create's field carries (codex.md §7, "create = full proposed content"). It marks a field that has no earlier
 * value and is never rendered: the card shows a create's fields as "label: value", so the marker is data, not copy.
 */
export const NEW_ENTRY_FROM = 'new-entry';
