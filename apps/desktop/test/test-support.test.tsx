// @vitest-environment jsdom

/**
 * The shared test support in `test/support/` does what the hand-written copies it replaces did: a mount stubs only for its own
 * lifetime, the markup helpers read the same words, the narrowing assertions fail with the refused value, the reader Worker
 * answers in its protocol and counts reads, and the PNG builder makes the headers the app's picture tests sniff.
 */
import { useEffect } from 'react';
import { Trans } from '@lingui/react/macro';
import { describe, expect, it } from 'vitest';

import { png, pngCrcsValid, pngHeader } from '../../../packages/pictures/test/fixtures.js';
import { formatterLocale } from '../src/i18n/format-locale.js';
import { deferred } from './support/async.js';
import { mount, renderMarkup, setupView, words } from './support/dom.js';
import { memoryStorage } from './support/env.js';
import { setupEnglish, setupFormatLocale } from './support/i18n.js';
import { InProcessWorker, setupImportPreview } from './support/import-preview.js';
import { expectKind, expectOk } from './support/narrow.js';
import { memoryDb } from './support/session.js';

setupEnglish();

describe('mount', () => {
  it('stubs what it was asked to only until it unmounts, and leaves the act environment as it found it', async () => {
    const before = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
    const view = mount({ stubs: ['dialog', 'matchMedia', 'resizeObserver', 'raf', 'layout'], id: 'root' });
    expect((globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT).toBe(true);
    expect(view.host.id).toBe('root');
    expect(window.matchMedia('(min-width: 1px)').matches).toBe(false);
    expect(document.createElement('div').checkVisibility()).toBe(true);
    const dialog = document.createElement('dialog');
    dialog.showModal();
    expect(dialog.open).toBe(true);
    await view.unmount();
    expect(view.host.isConnected).toBe(false);
    expect(Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal')).toEqual(before);
    expect('IS_REACT_ACT_ENVIRONMENT' in globalThis).toBe(false);
    expect('ResizeObserver' in globalThis).toBe(false);
  });

  it('runs a stubbed frame after the frame length it was given, and unmounts once however often it is asked', async () => {
    const before = Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame');
    const view = mount({ stubs: ['raf'], frame: 16 });
    const at = performance.now();
    const ran = await new Promise<number>((resolve) => requestAnimationFrame(() => resolve(performance.now())));
    expect(ran - at).toBeGreaterThanOrEqual(15);
    await view.unmount();
    await view.unmount();
    expect(Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame')).toEqual(before);
    expect('IS_REACT_ACT_ENVIRONMENT' in globalThis).toBe(false);
  });

  it('renders inside the catalogue unless told not to', async () => {
    const view = mount({ i18n: false });
    let effects = 0;
    const Probe = () => {
      useEffect(() => {
        effects += 1;
      }, []);
      return <p>Plain</p>;
    };
    await view.render(<Probe />);
    expect(view.host.innerHTML).toBe('<p>Plain</p>');
    expect(effects).toBe(1);
    await view.unmount();
  });
});

describe('setupView', () => {
  const view = setupView();

  it('gives each case a mounted view with the catalogue in place', async () => {
    await view.render(<p><Trans>Plain</Trans></p>);
    expect(view.host.isConnected).toBe(true);
    expect(view.host.textContent).toBe('Plain');
  });
});

describe('the markup helpers', () => {
  it('render with the catalogue and read the visible words as each copy did', () => {
    const html = renderMarkup(<p>One <b>{'⁨'}two{'⁩'}</b> &gt; three</p>);
    expect(html).toBe('<p>One <b>⁨two⁩</b> &gt; three</p>');
    expect(words(html)).toBe(' One two &gt; three ');
    expect(words(html, { keepIsolates: true })).toBe(' One ⁨two⁩ &gt; three ');
    expect(words(html, { decodeGt: true })).toBe(' One two > three ');
  });
});

describe('setupFormatLocale', () => {
  setupFormatLocale('de-DE');

  it('pins the formatter locale for the case', () => {
    expect(formatterLocale()).toBe('de-DE');
  });
});

describe('the narrowing assertions', () => {
  it('narrow a result and fail with the value that was refused', () => {
    type Result = { ok: true; value: number } | { ok: false; reason: string };
    const passed = { ok: true, value: 3 } as Result;
    expectOk(passed);
    expect(passed.value).toBe(3);
    const refused = { ok: false, reason: 'busy' } as Result;
    expect(() => expectOk(refused)).toThrow('Expected ok, got {"ok":false,"reason":"busy"}');
    expect(() => expectOk(refused, 'The fixture must open.')).toThrow('The fixture must open.');
    type Read = { kind: 'twine'; count: number } | { kind: 'ink' };
    const read = { kind: 'twine', count: 2 } as Read;
    expect(() => expectKind(read, 'ink')).toThrow('Expected kind ink, got {"kind":"twine","count":2}');
    expectKind(read, 'twine');
    expect(read.count).toBe(2);
  });
});

describe('the stand-ins', () => {
  it('keep storage and app rows the way the copies did', async () => {
    const storage = memoryStorage({ a: '1' });
    storage.setItem('b', '2');
    expect([storage.length, storage.key(1), storage.getItem('a'), storage.getItem('c')]).toEqual([2, 'b', '1', null]);
    storage.removeItem('a');
    expect([...storage.data]).toEqual([['b', '2']]);

    const db = memoryDb({ rows: [['task:1', { n: 1 }]], taskTables: true });
    const value = { n: 2 };
    await db.put('task:2', value);
    value.n = 3;
    expect(await db.list('task:')).toEqual([{ key: 'task:1', value: { n: 1 } }, { key: 'task:2', value: { n: 2 } }]);
    await db.taskRuns?.put({ key: 'r', projectId: 'p' } as never);
    expect(await db.taskRuns?.list('p')).toEqual([{ key: 'r', projectId: 'p' }]);
    expect(memoryDb().taskRuns).toBeUndefined();
  });

  it('settle a deferred from outside', async () => {
    const gate = deferred<string>();
    gate.resolve('open');
    expect(await gate.promise).toBe('open');
    const failed = deferred();
    failed.reject(new Error('closed'));
    await expect(failed.promise).rejects.toThrow('closed');
  });
});

describe('the PNG builder', () => {
  it('writes a valid greyscale PNG with the given image data, and a bare header for a sniff', () => {
    const bytes = png({ width: 4, height: 3, colorType: 0, idat: Uint8Array.from([1, 2, 3]) });
    expect(pngCrcsValid(bytes)).toBe(true);
    const view = new DataView(bytes.buffer);
    expect([view.getUint32(16), view.getUint32(20), bytes[24], bytes[25]]).toEqual([4, 3, 8, 0]);
    expect([...bytes.subarray(41, 44)]).toEqual([1, 2, 3]);

    const header = pngHeader(6001, 5000, 64);
    const headerView = new DataView(header.buffer);
    expect(header.length).toBe(64);
    expect([headerView.getUint32(8), headerView.getUint32(16), headerView.getUint32(20), header[25]]).toEqual([13, 6001, 5000, 6]);
    expect(pngHeader().length).toBe(29);
  });
});

describe('the in-process reader Worker', () => {
  setupImportPreview();

  it('answers in the Worker protocol and counts the reads it is sent', async () => {
    const worker = new Worker('reader.js') as unknown as InProcessWorker;
    const replies: unknown[] = [];
    const answered = new Promise<void>((resolve) => {
      worker.onmessage = (event) => {
        replies.push(event.data);
        if (replies.length === 2) resolve();
      };
    });
    worker.postMessage({ id: 1, kind: 'open', reader: 'text', bytes: new TextEncoder().encode('One.') });
    worker.postMessage({ id: 2, kind: 'read', reader: 'text' });
    await answered;
    expect(InProcessWorker.reads).toBe(1);
    expect(replies).toMatchObject([{ id: 1, ok: true }, { id: 2, ok: true }]);
  });
});
