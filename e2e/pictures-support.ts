/**
 * Helpers the picture specs share: real PNGs of one colour, a large photograph drawn in the page, the registry as the hook reports it,
 * the synthetic drop and paste, and the Undo of the latest activity row. Not a spec file: it is imported, never run.
 */

import { deflateSync } from 'node:zlib';

import { type Locator, type Page } from '@playwright/test';

import { crc32 } from '../packages/ids/src/index.js';

/** The picture registry as the hook reports it: its records and its placements. */
export { picturesOf as registry } from './support.js';

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, tail]);
}

/** A solid-colour PNG, so two colours are two different pictures and the same colour is the same one. */
export function solidPng([red, green, blue]: readonly [number, number, number], width = 8, height = 6): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => [red, green, blue]).flat())]);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

export const RED = { name: 'red.png', mimeType: 'image/png', buffer: solidPng([200, 30, 30]) };
export const BLUE = { name: 'blue.png', mimeType: 'image/png', buffer: solidPng([30, 30, 200]) };
export const GREEN = { name: 'green.png', mimeType: 'image/png', buffer: solidPng([30, 200, 30]) };

/** A flat-colour JPEG of more than 24 megapixels, drawn on a canvas: small on disk, large for the decision. */
export async function bigPhoto(page: Page, name: string, color: string): Promise<{ name: string; mimeType: string; buffer: Buffer }> {
  const base64 = await page.evaluate(async (fill) => {
    const canvas = document.createElement('canvas');
    canvas.width = 6000;
    canvas.height = 4200;
    const context = canvas.getContext('2d');
    if (context === null) throw new Error('no 2d canvas');
    context.fillStyle = fill;
    context.fillRect(0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.4));
    if (blob === null) throw new Error('the canvas gave no picture');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let text = '';
    for (let index = 0; index < bytes.length; index += 0x8000) text += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
    return btoa(text);
  }, color);
  return { name, mimeType: 'image/jpeg', buffer: Buffer.from(base64, 'base64') };
}

export async function undoLatest(page: Page): Promise<void> {
  await page.getByRole('tab', { name: 'Activity' }).click();
  await page.getByRole('list', { name: 'Activity' }).getByRole('listitem').first().getByRole('button', { name: 'Undo' }).click();
}

/** A file as a drop or a paste hands it to a handler: its name, its type and its bytes. */
export interface Sent {
  readonly name: string;
  readonly type: string;
  readonly bytes: Buffer;
}

export interface ReceivedTransfer {
  readonly types: readonly string[];
  readonly files: readonly { readonly name: string; readonly type: string }[];
  readonly items: readonly { readonly kind: string; readonly type: string; readonly file: string | null }[];
}

/**
 * Builds a `DataTransfer` of the given files, checks that it holds and delivers exactly those files, then dispatches a `drop` (after its
 * `dragover`) or a `paste` on the element. Resolves with whether the handler cancelled the event; for a drop that keeps the tab from opening it.
 */
export async function send(
  target: Locator,
  gesture: 'drop' | 'paste',
  files: readonly Sent[],
): Promise<{ cancelled: boolean; received: ReceivedTransfer | null }> {
  return target.evaluate(
    (element, input) => {
      const data = new DataTransfer();
      for (const file of input.files) data.items.add(new File([Uint8Array.from(file.bytes)], file.name, { type: file.type }));
      const held = Array.from(data.files, (file) => file.name);
      if (held.length !== input.files.length || held.join('|') !== input.files.map((file) => file.name).join('|')) {
        throw new Error(`the DataTransfer holds ${held.length} file(s) (${held.join(', ')}), not the ${input.files.length} sent`);
      }
      const inspect = (event: Event): ReceivedTransfer | null => {
        const transfer = input.gesture === 'paste' ? (event as ClipboardEvent).clipboardData : (event as DragEvent).dataTransfer;
        return transfer === null ? null : {
          types: Array.from(transfer.types),
          files: Array.from(transfer.files, (file) => ({ name: file.name, type: file.type })),
          items: Array.from(transfer.items, (item) => ({ kind: item.kind, type: item.type, file: item.getAsFile()?.name ?? null })),
        };
      };
      if (input.gesture === 'paste') {
        const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true });
        // Firefox ignores ClipboardEventInit.clipboardData; put the prepared payload on the dispatched event explicitly.
        Object.defineProperty(event, 'clipboardData', { configurable: true, value: data });
        let received: ReceivedTransfer | null = null;
        element.addEventListener('paste', (receivedEvent) => { received = inspect(receivedEvent); }, { capture: true, once: true });
        const cancelled = !element.dispatchEvent(event);
        return { cancelled, received };
      }
      element.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: data }));
      let received: ReceivedTransfer | null = null;
      element.addEventListener('drop', (receivedEvent) => { received = inspect(receivedEvent); }, { capture: true, once: true });
      const cancelled = !element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
      return { cancelled, received };
    },
    { gesture, files: files.map((file) => ({ name: file.name, type: file.type, bytes: [...file.bytes] })) },
  );
}

export const asSent = (file: { name: string; mimeType: string; buffer: Buffer }): Sent => ({ name: file.name, type: file.mimeType, bytes: file.buffer });

/** Opens the Pictures board and chooses `files` with its picker. */
export async function choosePictures(page: Page, files: readonly { name: string; mimeType: string; buffer: Buffer }[]): Promise<void> {
  await page.getByRole('radio', { name: 'Pictures', exact: true }).click();
  await page.getByTestId('pictures-file-input').setInputFiles([...files]);
}

/**
 * Has the browser answer whether it keeps this site's storage, before any page script runs: `persisted()` gives `answer`, and so does
 * `persist()` unless `askable` is false (then a request is the browser's own).
 */
export async function storageKept(page: Page, answer: boolean, askable = true): Promise<void> {
  await page.addInitScript(({ answer, askable }) => {
    const storage = (globalThis as unknown as { navigator: { storage?: object } }).navigator.storage;
    if (storage === undefined) return;
    const proto = Object.getPrototypeOf(storage) as Record<string, unknown>;
    proto['persisted'] = async () => answer;
    if (askable) proto['persist'] = async () => answer;
  }, { answer, askable });
}

/** Empties the browser's copy of the pictures, as a cleared site-data store would. */
export async function clearBrowserPictures(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('caotang-assets');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = database.transaction('assets', 'readwrite');
      tx.objectStore('assets').clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    database.close();
  });
}
