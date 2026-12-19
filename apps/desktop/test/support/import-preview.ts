/**
 * The import preview's test harness: the reader Worker run in-process, the hooks every preview test registers, the commit a
 * writer who accepted every default would make, and the project the commit is validated against.
 */
import { afterEach, beforeEach, vi } from 'vitest';
import { COMMAND_REGISTRY } from '@caotang/bus';
import type { ProjectState } from '@caotang/store';

import { pinFormatLocale } from '../../src/i18n/locale.js';
import { activateEnglish } from '../../src/i18n/runtime.js';
import { PREVIEW_HELPERS } from '../../src/import-preview/helpers.js';
import { NO_EDITS, NO_OVERRIDES, buildCommit, initialSettings, type CommitInput, type CommitPlan, type ImportPreviewSource, type PreviewPlan, type PreviewSettings } from '../../src/import-preview/model.js';
import type { FolderFiles, ReaderOpen, ReaderRead } from '../../src/import-preview/reader-protocol.js';
import { createReaderSession } from '../../src/import-preview/reader-session.js';
import { projectFixture } from './project.js';

/** An in-process stand-in for the preview's `'self'` Worker, running the same reader session the real Worker runs. */
export class InProcessWorker {
  /** How many `read` messages every instance has been sent since `setupImportPreview()` last zeroed it. */
  static reads = 0;
  private readonly handle = createReaderSession();
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: { message: string }) => void) | null = null;
  constructor(_url?: unknown, _options?: unknown) {}
  postMessage(message: { id: number } & (ReaderOpen | ReaderRead)): void {
    if (message.kind === 'read') InProcessWorker.reads += 1;
    void this.handle(message).then(
      (result) => this.onmessage?.({ data: { id: message.id, ok: true, result } }),
      (error: unknown) => this.onmessage?.({ data: { id: message.id, ok: false, error: error instanceof Error ? error.message : String(error) } }),
    );
  }
  terminate(): void {}
}

/**
 * Before each case: English, the `en-US` formatter locale, a zeroed read count and the in-process Worker. After it: English again,
 * no pin, no stubs.
 */
export function setupImportPreview(): void {
  beforeEach(() => {
    activateEnglish();
    pinFormatLocale('en-US');
    InProcessWorker.reads = 0;
    vi.stubGlobal('Worker', InProcessWorker);
  });
  afterEach(() => {
    activateEnglish();
    pinFormatLocale(undefined);
    vi.unstubAllGlobals();
  });
}

/** The pictures a commit carries: the source's own, unless it has a pictures option the settings turn off. */
export function chosenPictures(source: ImportPreviewSource, settings: PreviewSettings = initialSettings(source.chips(), source.options())): CommitInput['pictures'] {
  return source.picturesOption === undefined || settings.options[source.picturesOption] === true ? (source.pictures?.() ?? []) : [];
}

/** The commit of `plan` into the manuscript with no edits, no mapping, no vocabulary or codex answers and no pictures, unless `input` says otherwise. */
export function commitOf(plan: PreviewPlan, input: Partial<CommitInput> = {}): CommitPlan {
  return buildCommit({
    plan,
    edits: NO_EDITS,
    destination: 'manuscript',
    mapping: {},
    statuses: [],
    labels: [],
    statusAnswers: {},
    labelAnswers: {},
    codexRows: [],
    codexAnswers: {},
    codexHeld: [],
    pictures: [],
    ...input,
  }, PREVIEW_HELPERS);
}

/** When the import tests' project was made. */
export const IMPORT_NOW = new Date('2026-11-01T10:00:00Z');

/** A project the import command's own whole-batch validation can read. */
export function importProject(): ProjectState {
  return projectFixture({ now: IMPORT_NOW, derivedAt: IMPORT_NOW });
}

/** The UTF-8 bytes of `text`, for a preview source that reads bytes. */
export function bytesOf(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/** Awaits a source's `load` step as the dialog does, and returns the source. */
export async function loadedSource<T extends ImportPreviewSource>(source: T): Promise<T> {
  await source.load?.(() => {}, new AbortController().signal);
  return source;
}

/** Opens a source that reports its refusal as a result: throws the message, loads the source, and returns it. */
export async function openedSource<T extends ImportPreviewSource>(
  opened: { readonly ok: true; readonly source: T } | { readonly ok: false; readonly message: string },
): Promise<T> {
  if (!opened.ok) throw new Error(opened.message);
  return loadedSource(opened.source);
}

/** The folder readers' file list over a map of path to text: each path, its UTF-8 size and bytes. */
export function folderFiles(files: Readonly<Record<string, string>>): FolderFiles {
  return Object.entries(files).map(([path, text]) => {
    const bytes = bytesOf(text);
    return { path, size: bytes.length, bytes };
  });
}

/** A folder reader's open request over a map of path to text. */
export function folderOpen(reader: Extract<ReaderOpen, { readonly files: unknown }>['reader'], files: Readonly<Record<string, string>>): ReaderOpen {
  return { kind: 'open', reader, files: folderFiles(files) };
}

/** `base` settings with `chips` and `options` laid over its own. */
export function settingsWith(base: PreviewSettings, chips: Readonly<Record<string, string>> = {}, options: Readonly<Record<string, boolean>> = {}): PreviewSettings {
  return { chips: { ...base.chips, ...chips }, options: { ...base.options, ...options } };
}

/** A source's plan under its own default settings, with no edits or overrides. */
export function planOf(source: ImportPreviewSource): PreviewPlan {
  return source.plan(initialSettings(source.chips(), source.options()), NO_OVERRIDES);
}

/** Whether `binder.importTree` accepts `commit` into a fresh import project, after `prepare` edits that project. */
export function acceptedCommit(commit: ReturnType<typeof commitOf>, prepare?: (state: ProjectState) => void): boolean {
  const state = importProject();
  prepare?.(state);
  return COMMAND_REGISTRY['binder.importTree'].descriptor.validate({ ...commit.params, pictures: [] }, state as never).ok;
}
