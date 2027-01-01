/**
 * What a file the studio would download says when nothing was written (mobile.md §6.2): one sentence per outcome, and
 * none for the outcome the caller already has a sentence for. The bundle names itself; another file does not.
 */

import { describe, expect, it } from 'vitest';

import { bundleNotSaved, fileNotSaved } from '../src/app/bundle-save.js';

describe('a bundle that was not written', () => {
  it('says nothing when it was written, so the caller\'s own sentence stands', () => {
    expect(bundleNotSaved('saved')).toBeNull();
  });

  it('reads a cancelled save as a notice and a file the app could not write as an error', () => {
    expect(bundleNotSaved('cancelled')).toEqual({ text: 'Nothing was saved.', tone: 'info' });
    expect(bundleNotSaved('unavailable')).toEqual({ text: 'The bundle could not be saved, so nothing was written. Try again.', tone: 'error' });
    // A file this app cannot hold is refused for good, so it is not offered another try.
    expect(bundleNotSaved('too-large')).toEqual({ text: 'The bundle is too large for this app to save, so nothing was written.', tone: 'error' });
  });
});

describe('another file that was not written', () => {
  it('says nothing when it was written, so the caller\'s own sentence stands', () => {
    expect(fileNotSaved('saved')).toBeNull();
  });

  it('reads a cancelled save as a notice and a file the app could not write as an error', () => {
    expect(fileNotSaved('cancelled')).toEqual({ text: 'Nothing was saved.', tone: 'info' });
    expect(fileNotSaved('unavailable')).toEqual({ text: 'The file could not be saved, so nothing was written. Try again.', tone: 'error' });
    expect(fileNotSaved('too-large')).toEqual({ text: 'The file is too large for this app to save, so nothing was written.', tone: 'error' });
  });
});
