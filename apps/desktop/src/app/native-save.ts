/**
 * Where a file the studio has made goes (desktop.md §Native save, mobile.md §6.2). Two paths, and the host says which
 * one a build has: the shell's own Save dialog, which shows the operating system's dialog and writes once, and the
 * browser's download, which the page keeps wherever it works. The exporter makes the bytes and the name; the page
 * decides nothing about the place, and nothing is written when the writer cancels.
 *
 * The bytes are the exporter's own, exactly as the download path takes them: `ProjectSession.readExport` reads each artifact the
 * way `ExportStore` holds it, and that store's `isBinaryPath` list decides text from bytes — a Markdown export is text encoded as
 * UTF-8, and a DOCX, EPUB, XLSX or PDF is the bytes as made.
 */

import type { NativeOsBridge } from '../../../desktop-shell/src/os-contract.cjs';
import { downloadBytes } from './download.js';
import { osBridge } from './native-os.js';

/** What became of the file: written where the writer chose, cancelled at the dialog, or not written for a reason. */
export type SaveOutcome = 'saved' | 'cancelled' | 'too-large' | 'unavailable';

/** One write through the host's own Save dialog. A host that fails to answer is `unavailable`, never a thrown error. */
async function saveThroughHost(bridge: NativeOsBridge, bytes: Uint8Array, name: string): Promise<SaveOutcome> {
  const reply = await bridge.saveFile({ name, bytes }).catch(() => null);
  if (reply === null) return 'unavailable';
  // A file this host cannot hold is refused for good, so it is told apart from one that might write next time.
  if (!reply.ok) return reply.error === 'too-large' ? 'too-large' : 'unavailable';
  return reply.value.saved ? 'saved' : 'cancelled';
}

/** A compiled export: the host's Save dialog where there is a host, the browser's download where there is none. */
export async function saveExportFile(bytes: Uint8Array, name: string, mime: string): Promise<SaveOutcome> {
  const bridge = osBridge();
  if (bridge === undefined) {
    downloadBytes(bytes, name, mime);
    return 'saved';
  }
  return saveThroughHost(bridge, bytes, name);
}

/**
 * A file the studio would hand to the browser's download — a project bundle, which the desktop shell leaves to the
 * download (desktop.md §Native save). The download stands wherever the page can download; a host that reports
 * `downloadsFiles: false` has none (the Android app's WebView), so the host is asked to save the file instead.
 */
export async function saveDownloadedFile(bytes: Uint8Array, name: string, mime = 'application/zip'): Promise<SaveOutcome> {
  const bridge = osBridge();
  if (bridge === undefined || bridge.downloadsFiles !== false) {
    downloadBytes(bytes, name, mime);
    return 'saved';
  }
  return saveThroughHost(bridge, bytes, name);
}
