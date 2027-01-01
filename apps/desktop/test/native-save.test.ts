/**
 * A file the studio would download (mobile.md §6.2): a host that says it has no downloads is asked to save the file, and
 * what the host answers is what the caller reports — a save that did not happen is never answered as saved.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { saveDownloadedFile } from '../src/app/native-save.js';

interface SaveRequest {
  readonly name: string;
  readonly bytes: Uint8Array;
}

type Reply = { readonly ok: true; readonly value: { readonly saved: boolean } } | { readonly ok: false; readonly error: string };

/** A host that saves no download itself: the Android app's WebView, as the page sees it. */
function host(reply: Reply | Error): { readonly requests: SaveRequest[] } {
  const requests: SaveRequest[] = [];
  (globalThis as { window?: unknown }).window = {
    caotangDesktop: {
      version: 9,
      os: {
        downloadsFiles: false,
        saveFile: async (request: SaveRequest): Promise<Reply> => {
          requests.push(request);
          if (reply instanceof Error) throw reply;
          return reply;
        },
      },
    },
  };
  return { requests };
}

afterEach(() => {
  delete (globalThis as { window?: unknown }).window;
});

describe('a file the studio would download', () => {
  const bytes = new TextEncoder().encode('# Activity: Phone Files\n');
  const name = 'Phone-Files-activity.md';

  it('is handed to the host that has no downloads, with its own name and bytes', async () => {
    const bridge = host({ ok: true, value: { saved: true } });
    await expect(saveDownloadedFile(bytes, name, 'text/markdown')).resolves.toBe('saved');
    expect(bridge.requests).toHaveLength(1);
    expect(bridge.requests[0]?.name).toBe(name);
    expect(bridge.requests[0]?.bytes).toBe(bytes);
  });

  it('is never answered as saved when the host wrote nothing', async () => {
    // The picker was cancelled: nothing was written, and that is not a failure.
    host({ ok: true, value: { saved: false } });
    await expect(saveDownloadedFile(bytes, name, 'text/markdown')).resolves.toBe('cancelled');
    // The app refused the file for good, and refused it for now.
    host({ ok: false, error: 'too-large' });
    await expect(saveDownloadedFile(bytes, name, 'text/markdown')).resolves.toBe('too-large');
    host({ ok: false, error: 'unavailable' });
    await expect(saveDownloadedFile(bytes, name, 'text/markdown')).resolves.toBe('unavailable');
    // A host that fails to answer is unavailable too, never a thrown error.
    host(new Error('no-picker'));
    await expect(saveDownloadedFile(bytes, name, 'text/markdown')).resolves.toBe('unavailable');
  });
});
