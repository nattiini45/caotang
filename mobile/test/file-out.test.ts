import { describe, expect, it } from 'vitest';

import { FILE_OUT_NAME_LIMIT, INLINE_FILE_LIMIT, checkFileOut, inlineFileTooLong, mimeForName } from '../src/file-out.js';

describe('checkFileOut', () => {
  it('takes a plain file name and a media type', () => {
    expect(checkFileOut('My Novel.caotang', 'application/zip')).toEqual({ ok: true, name: 'My Novel.caotang', mime: 'application/zip' });
    expect(checkFileOut('notes.md', 'text/markdown')).toEqual({ ok: true, name: 'notes.md', mime: 'text/markdown' });
    expect(checkFileOut('a'.repeat(FILE_OUT_NAME_LIMIT), 'text/plain')).toEqual({ ok: true, name: 'a'.repeat(FILE_OUT_NAME_LIMIT), mime: 'text/plain' });
  });

  it('refuses a path, a control character, a hidden name, a blank and an over-long name', () => {
    for (const name of ['a/b.md', 'a\\b.md', '.hidden', '', '   ', 'a'.repeat(FILE_OUT_NAME_LIMIT + 1), 'a\u0000b', 'a\nb', 'a\u007fb', null]) {
      expect(checkFileOut(name, 'text/plain'), JSON.stringify(name)).toEqual({ ok: false, code: 'invalid-name' });
    }
  });

  it('refuses a media type that is not one', () => {
    for (const mime of ['text', 'text/', '/plain', 'text/plain/extra', 'text plain', '', null, 5]) {
      expect(checkFileOut('notes.md', mime), String(mime)).toEqual({ ok: false, code: 'invalid-mime' });
    }
  });

  it('names a .caotang bundle as application/octet-stream so the Files app keeps its name, and a .zip as application/zip', () => {
    // Measured on API 36: ACTION_CREATE_DOCUMENT with a .caotang title and application/zip saved "X.caotang.zip".
    expect(mimeForName('Harbor Notebook.caotang')).toBe('application/octet-stream');
    expect(mimeForName('archive.zip')).toBe('application/zip');
    expect(mimeForName('notes.md')).toBe('text/markdown');
    expect(mimeForName('book.epub')).toBe('application/epub+zip');
    expect(mimeForName('noextension')).toBe('application/octet-stream');
  });

  it('carries a file in one call only while it is small', () => {
    expect(INLINE_FILE_LIMIT).toBeGreaterThan(0);
    expect(INLINE_FILE_LIMIT).toBeLessThanOrEqual(16 * 1024 * 1024);
  });

  it('refuses an inline body that is certainly over the limit from its encoded length, before any decoding', () => {
    const encodedSize = (bytes: number) => Math.ceil(bytes / 3) * 4;
    // The base64 of a file at the inline limit fits under the encoded ceiling and is checked after decoding.
    expect(inlineFileTooLong(encodedSize(INLINE_FILE_LIMIT))).toBe(false);
    // Anything longer than a file just over the limit could encode to is refused on its length alone.
    expect(inlineFileTooLong(encodedSize(INLINE_FILE_LIMIT + 3) + 4)).toBe(true);
    expect(inlineFileTooLong(200 * 1024 * 1024)).toBe(true);
  });
});

describe('mimeForName for an extension that is not its own', () => {
  it('answers the fallback for a name of Object.prototype, which is not a media type', () => {
    for (const name of ['notes.constructor', 'notes.toString', 'notes.hasOwnProperty', 'notes.valueOf', 'notes.__proto__']) {
      expect(mimeForName(name), name).toBe('application/octet-stream');
    }
  });
});
