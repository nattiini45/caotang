import { describe, expect, it } from 'vitest';
import { checkMachine } from '@caotang/machine/testing';

import {
  INITIAL_READ,
  importPreviewMachine,
  previewReadMachine,
  stepImportPreview,
  stepPreviewRead,
  type ImportPreviewEvent,
  type ImportPreviewPhase,
  type PreviewRead,
  type PreviewReadEvent,
} from '../src/import-preview/phase.js';

const states: ImportPreviewPhase[] = [
  { kind: 'loading', progress: 'Reading…' }, { kind: 'failed', message: 'Unreadable.' }, { kind: 'ready' },
  { kind: 'committing' }, { kind: 'commit-failed', message: 'Refused.' }, { kind: 'closed', committed: false }, { kind: 'closed', committed: true },
];
const events: ImportPreviewEvent[] = [
  { type: 'progress', progress: 'Halfway…' }, { type: 'loaded' }, { type: 'load-failed', message: 'Unreadable.' },
  { type: 'commit' }, { type: 'commit-failed', message: 'Refused.' }, { type: 'committed' }, { type: 'cancel' },
];

const first = { chips: { encoding: 'utf-8' }, options: {} };
const second = { chips: { encoding: 'windows-1252' }, options: {} };
const reads: PreviewRead[] = [INITIAL_READ, { kind: 'current', prepared: first }, { kind: 'failed', prepared: first, settings: second, message: 'Unreadable.' }];
const readEvents: PreviewReadEvent[] = [{ type: 'prepared', settings: second }, { type: 'failed', settings: second, message: 'Unreadable.' }, { type: 'retry' }];

describe('UI-12 import preview phase', () => {
  it('agrees with every table row and ignores unlisted events by identity', () => {
    expect(checkMachine(importPreviewMachine, { states, events })).toEqual([]);
  });

  it('allows retry or cancellation after failure, but neither cancellation nor a second commit during a write', () => {
    const committing = stepImportPreview({ kind: 'ready' }, { type: 'commit' });
    expect(stepImportPreview(committing, { type: 'cancel' })).toBe(committing);
    expect(stepImportPreview(committing, { type: 'commit' })).toBe(committing);
    const failed = stepImportPreview(committing, { type: 'commit-failed', message: 'Refused.' });
    expect(stepImportPreview(failed, { type: 'commit' })).toEqual({ kind: 'committing' });
    expect(stepImportPreview(failed, { type: 'cancel' })).toEqual({ kind: 'closed', committed: false });
  });
});

describe('the import preview re-read', () => {
  it('agrees with every table row and ignores unlisted events by identity', () => {
    expect(checkMachine(previewReadMachine, { states: reads, events: readEvents })).toEqual([]);
  });

  it('keeps the last prepared settings through a failure, and a retry clears the failure but not the fallback', () => {
    const prepared = stepPreviewRead(INITIAL_READ, { type: 'prepared', settings: first });
    expect(prepared).toEqual({ kind: 'current', prepared: first });
    const failed = stepPreviewRead(prepared, { type: 'failed', settings: second, message: 'Unreadable.' });
    expect(failed).toEqual({ kind: 'failed', prepared: first, settings: second, message: 'Unreadable.' });
    expect(stepPreviewRead(failed, { type: 'retry' })).toEqual({ kind: 'current', prepared: first });
    expect(stepPreviewRead(prepared, { type: 'retry' })).toBe(prepared);
    expect(stepPreviewRead(failed, { type: 'prepared', settings: second })).toEqual({ kind: 'current', prepared: second });
  });
});
