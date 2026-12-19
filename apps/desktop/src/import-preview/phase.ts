import { assertNever, defineMachine, type MachineTable } from '@caotang/machine';

import type { PreviewSettings } from './model.js';

export type ImportPreviewPhase =
  | { readonly kind: 'loading'; readonly progress: string }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'ready' }
  | { readonly kind: 'committing' }
  | { readonly kind: 'commit-failed'; readonly message: string }
  | { readonly kind: 'closed'; readonly committed: boolean };

export type ImportPreviewEvent =
  | { readonly type: 'progress'; readonly progress: string }
  | { readonly type: 'loaded' }
  | { readonly type: 'load-failed'; readonly message: string }
  | { readonly type: 'commit' }
  | { readonly type: 'commit-failed'; readonly message: string }
  | { readonly type: 'committed' }
  | { readonly type: 'cancel' };

export const importPreviewTable: MachineTable<ImportPreviewPhase, ImportPreviewEvent> = {
  id: 'import.preview',
  initial: 'loading',
  final: ['closed'],
  on: {
    loading: { progress: ['loading'], loaded: ['ready'], 'load-failed': ['failed'], cancel: ['closed'] },
    failed: { cancel: ['closed'] },
    ready: { commit: ['committing'], cancel: ['closed'] },
    committing: { 'commit-failed': ['commit-failed'], committed: ['closed'] },
    'commit-failed': { commit: ['committing'], cancel: ['closed'] },
    closed: {},
  },
};

export function stepImportPreview(state: ImportPreviewPhase, event: ImportPreviewEvent): ImportPreviewPhase {
  switch (event.type) {
    case 'progress': return state.kind === 'loading' ? { kind: 'loading', progress: event.progress } : state;
    case 'loaded': return state.kind === 'loading' ? { kind: 'ready' } : state;
    case 'load-failed': return state.kind === 'loading' ? { kind: 'failed', message: event.message } : state;
    case 'commit': return state.kind === 'ready' || state.kind === 'commit-failed' ? { kind: 'committing' } : state;
    case 'commit-failed': return state.kind === 'committing' ? { kind: 'commit-failed', message: event.message } : state;
    case 'committed': return state.kind === 'committing' ? { kind: 'closed', committed: true } : state;
    case 'cancel': return state.kind === 'loading' || state.kind === 'failed' || state.kind === 'ready' || state.kind === 'commit-failed' ? { kind: 'closed', committed: false } : state;
    default: return assertNever(event);
  }
}

export const importPreviewMachine = defineMachine(importPreviewTable, stepImportPreview);

/**
 * A Worker reader's re-reads (#390, #600). Whether a read is under way is the source's own cache to say; this keeps the last settings
 * the reader prepared, the fallback plan's, and a failed read for the settings it was asked for, until the writer retries.
 */
export type PreviewRead =
  | { readonly kind: 'current'; readonly prepared: PreviewSettings | null }
  | { readonly kind: 'failed'; readonly prepared: PreviewSettings | null; readonly settings: PreviewSettings; readonly message: string };

export type PreviewReadEvent =
  | { readonly type: 'prepared'; readonly settings: PreviewSettings }
  | { readonly type: 'failed'; readonly settings: PreviewSettings; readonly message: string }
  | { readonly type: 'retry' };

export const INITIAL_READ: PreviewRead = { kind: 'current', prepared: null };

export const previewReadTable: MachineTable<PreviewRead, PreviewReadEvent> = {
  id: 'import.preview.read',
  initial: 'current',
  final: [],
  on: {
    current: { prepared: ['current'], failed: ['failed'] },
    failed: { prepared: ['current'], failed: ['failed'], retry: ['current'] },
  },
};

export function stepPreviewRead(state: PreviewRead, event: PreviewReadEvent): PreviewRead {
  switch (event.type) {
    case 'prepared': return { kind: 'current', prepared: event.settings };
    case 'failed': return { kind: 'failed', prepared: state.prepared, settings: event.settings, message: event.message };
    case 'retry': return state.kind === 'failed' ? { kind: 'current', prepared: state.prepared } : state;
    default: return assertNever(event);
  }
}

export const previewReadMachine = defineMachine(previewReadTable, stepPreviewRead);
