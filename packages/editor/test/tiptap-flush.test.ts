// @vitest-environment jsdom
/**
 * A flush needs the body, and only the body. This file counts the offset map's
 * builds: a keystroke and the write it leads to must build none, and the first offset-based
 * call after the edit must build exactly one.
 *
 * The count is taken by wrapping `buildProjectionMap` where the adapter imports it, which is
 * why this is its own file: the mock applies to every import of the seam in the file.
 */
import { describe, expect, it, vi } from 'vitest';
import * as seam from '../src/seam.js';
import type * as SeamModule from '../src/seam.js';
import { fakeTimersEach, focusDom, mountStored, selectDom, textNodeWith } from './tiptap-harness.js';

vi.mock('../src/seam.js', async () => {
  const actual = await vi.importActual<typeof SeamModule>('../src/seam.js');
  return { ...actual, buildProjectionMap: vi.fn(actual.buildProjectionMap) };
});

/** Enough paragraphs that a map build is real work, not a rounding error in a count. */
const LONG_BODY = Array.from({ length: 60 }, (_, i) => `Paragraph ${i} with some _emphasis_ and **strong**.`).join('\n\n') + '\n';

describe('a flush builds no offset map', () => {
  fakeTimersEach();

  it('a keystroke and the write it leads to serialize the body and build no map', async () => {
    const built = vi.mocked(seam.buildProjectionMap);
    built.mockClear();

    const { host, instance, editor, write } = await mountStored(LONG_BODY);
    editor.commands.insertContent('Hi ');
    vi.advanceTimersByTime(800);
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0]![0].body.startsWith('Hi Paragraph 0')).toBe(true);
    expect(built).not.toHaveBeenCalled();

    // The offset path is the one that builds it, once for the document state it is asked about.
    selectDom(host, textNodeWith(focusDom(host), 'emphasis'), 0, 4);
    expect(instance.getSelection()).not.toBeNull();
    expect(built).toHaveBeenCalledTimes(1);
    instance.getSelection();
    expect(built).toHaveBeenCalledTimes(1);
  });
});
