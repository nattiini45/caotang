/**
 * The handlers behind the binder's manuscript import buttons (ManuscriptImport.tsx). They load when the writer picks or drops a file,
 * so the first load carries only the buttons and their file inputs.
 */
/* lingui-set comment="The binder's manuscript import buttons. Interpolated values: file (the file's name), problem (why it could not be read)" */

import { t } from '@lingui/core/macro';
import { isolate } from '@caotang/i18n';

import { pickedFolderFiles } from './import-folder-files.js';
import { openImportPreview } from '../import-preview/requests.js';
import type { useReport } from './shared.js';
import type { ScriptImportBridge } from './ScriptImport.js';



interface ScrivenerPickedFile {
  readonly path: string;
  readonly size: number;
  read(): Promise<Uint8Array>;
}

interface DropFileEntryLike {
  readonly isFile: true;
  readonly isDirectory: false;
  readonly fullPath: string;
  file(success: (file: File) => void, failure?: (error: unknown) => void): void;
}

interface DropDirectoryEntryLike {
  readonly isFile: false;
  readonly isDirectory: true;
  readonly fullPath: string;
  createReader(): { readEntries(success: (entries: readonly DropEntryLike[]) => void, failure?: (error: unknown) => void): void };
}

export type DropEntryLike = DropFileEntryLike | DropDirectoryEntryLike;

function entryPath(path: string): string {
  return path.replace(/^\/+/, '');
}

async function droppedEntryFiles(entry: DropEntryLike): Promise<ScrivenerPickedFile[]> {
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => entry.file(resolve, reject));
    return [{ path: entryPath(entry.fullPath || file.name), size: file.size, read: async () => new Uint8Array(await file.arrayBuffer()) }];
  }
  const reader = entry.createReader();
  const entries: DropEntryLike[] = [];
  for (;;) {
    const batch = await new Promise<readonly DropEntryLike[]>((resolve, reject) => reader.readEntries(resolve, reject));
    entries.push(...batch);
    if (batch.length === 0) break;
  }
  const nested = await Promise.all(entries.map(droppedEntryFiles));
  return nested.flat();
}

export interface ManuscriptImportContext {
  readonly report: ReturnType<typeof useReport>;
  readonly scriptBridge: ScriptImportBridge | null | undefined;
}

export function manuscriptImportOpeners({ report, scriptBridge }: ManuscriptImportContext) {
  const archiveLimits = async () => (await import('@caotang/import-read/zip')).ARCHIVE_LIMITS;

  const failed = (file: File, failure: unknown): void => {
    const problem = failure instanceof Error ? failure.message : String(failure);
    report({ text: t`${{ file: isolate(file.name) }} could not be read: ${{ problem }}`, tone: 'error' });
  };

  const openText = async (file: File): Promise<void> => {
    try {
      const { plainTextPreviewSource, plainTextSizeRefusal } = await import('../import-preview/text-source.js');
      // The size is checked before the file is read, so a file past the reader's cap never reaches memory.
      const refusal = plainTextSizeRefusal(file.name, file.size);
      if (refusal !== undefined) {
        report({ text: refusal, tone: 'error' });
        return;
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      const opened = plainTextPreviewSource(file.name, bytes);
      if (!opened.ok) {
        report({ text: opened.message, tone: 'error' });
        return;
      }
      openImportPreview({ source: opened.source });
    } catch (failure) {
      failed(file, failure);
    }
  };

  const openRtf = async (file: File): Promise<void> => {
    try {
      const { rtfPreviewSource, rtfSizeRefusal } = await import('../import-preview/rtf-source.js');
      const refusal = rtfSizeRefusal(file.name, file.size);
      if (refusal !== undefined) {
        report({ text: refusal, tone: 'error' });
        return;
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      openImportPreview({ source: rtfPreviewSource(file.name, bytes) });
    } catch (failure) {
      failed(file, failure);
    }
  };

  const openCaptions = async (file: File): Promise<void> => {
    try {
      const { captionsPreviewSource, captionsSizeRefusal } = await import('../import-preview/captions-source.js');
      const refusal = captionsSizeRefusal(file.name, file.size);
      if (refusal !== undefined) {
        report({ text: refusal, tone: 'error' });
        return;
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      const opened = captionsPreviewSource(file.name, bytes);
      if (!opened.ok) {
        report({ text: opened.message, tone: 'error' });
        return;
      }
      openImportPreview({ source: opened.source });
    } catch (failure) {
      failed(file, failure);
    }
  };

  // An `.rtfd` is a package folder (TXT.rtf plus the pictures it names), so it is picked whole; the browser lists its files with
  // their paths. The bytes are read here (I/O), and the package is unpacked and parsed in the preview's Worker (import-rtf.md §4).
  const openRtfd = async (files: readonly File[]): Promise<void> => {
    const list = [...files];
    if (list.length === 0) return;
    try {
      const { rtfdPreviewSource } = await import('../import-preview/rtf-source.js');
      const ARCHIVE_LIMITS = await archiveLimits();
      const total = list.reduce((sum, file) => sum + file.size, 0);
      if (list.length > ARCHIVE_LIMITS.maxEntries || total > ARCHIVE_LIMITS.maxTotalBytes) {
        report({ text: t`The RTFD package is too large to import.`, tone: 'error' });
        return;
      }
      const top = (list[0]?.webkitRelativePath ?? '').split('/')[0] || t`RTFD package`;
      const read = await Promise.all(
        list.map(async (file) => ({
          path: file.webkitRelativePath === '' ? file.name : file.webkitRelativePath,
          size: file.size,
          bytes: new Uint8Array(await file.arrayBuffer()),
        })),
      );
      openImportPreview({ source: rtfdPreviewSource(top, read) });
    } catch (failure) {
      report({ text: t`The RTFD package could not be read: ${{ problem: failure instanceof Error ? failure.message : String(failure) }}`, tone: 'error' });
    }
  };

  const openHtml = async (file: File): Promise<void> => {
    try {
      const { htmlPreviewSource, htmlZipPreviewSource, htmlSizeRefusal } = await import('../import-preview/html-source.js');
      const zip = /\.zip$/i.test(file.name) || file.type === 'application/zip';
      // The size is checked before the file is loaded into memory, as the plain-text and RTF actions do: a 4 GB pick must be
      // refused with a sentence, not crash the tab on its way to the reader's own cap.
      const { MAX_TEXT_BYTES } = await import('@caotang/import-read/text');
      const ARCHIVE_LIMITS = await archiveLimits();
      const refusal = htmlSizeRefusal(file.name, file.size, zip ? ARCHIVE_LIMITS.maxArchiveBytes : MAX_TEXT_BYTES);
      if (refusal !== undefined) {
        report({ text: refusal, tone: 'error' });
        return;
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      const source = zip ? htmlZipPreviewSource(file.name, bytes) : htmlPreviewSource(file.name, bytes);
      openImportPreview({ source });
    } catch (failure) {
      failed(file, failure);
    }
  };

  const openEpub = async (file: File): Promise<void> => {
    try {
      const { epubPreviewSource, epubSizeRefusal } = await import('../import-preview/epub-source.js');
      const ARCHIVE_LIMITS = await archiveLimits();
      const refusal = epubSizeRefusal(file.name, file.size, ARCHIVE_LIMITS.maxArchiveBytes);
      if (refusal !== undefined) {
        report({ text: refusal, tone: 'error' });
        return;
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      openImportPreview({ source: epubPreviewSource(file.name, bytes) });
    } catch (failure) {
      failed(file, failure);
    }
  };

  const openKanka = async (file: File): Promise<void> => {
    try {
      const { kankaPreviewSource } = await import('../import-preview/kanka-source.js');
      const bytes = new Uint8Array(await file.arrayBuffer());
      openImportPreview({ source: kankaPreviewSource(file.name, bytes) });
    } catch (failure) {
      failed(file, failure);
    }
  };

  const openDocx = async (file: File): Promise<void> => {
    try {
      const { docxPreviewSource, docxSizeRefusal } = await import('../import-preview/docx-source.js');
      const ARCHIVE_LIMITS = await archiveLimits();
      const refusal = docxSizeRefusal(file.name, file.size, ARCHIVE_LIMITS.maxArchiveBytes);
      if (refusal !== undefined) {
        report({ text: refusal, tone: 'error' });
        return;
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      openImportPreview({ source: docxPreviewSource(file.name, bytes) });
    } catch (failure) {
      failed(file, failure);
    }
  };

  const openOdt = async (file: File): Promise<void> => {
    try {
      const { odtPreviewSource, odtSizeRefusal } = await import('../import-preview/odt-source.js');
      const { XML_LIMITS } = await import('@caotang/import-read/xml');
      if (file.size > XML_LIMITS.maxInput) {
        const [first, second] = new Uint8Array(await file.slice(0, 4).arrayBuffer());
        const maxBytes = first === 0x50 && second === 0x4b
          ? (await archiveLimits()).maxArchiveBytes
          : XML_LIMITS.maxInput;
        const refusal = odtSizeRefusal(file.name, file.size, maxBytes);
        if (refusal !== undefined) {
          report({ text: refusal, tone: 'error' });
          return;
        }
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      openImportPreview({ source: odtPreviewSource(file.name, bytes) });
    } catch (failure) {
      failed(file, failure);
    }
  };

  const openTable = async (file: File): Promise<void> => {
    try {
      const { tablePreviewSource, tableSizeRefusal } = await import('../import-preview/table-source.js');
      const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
      const refusal = tableSizeRefusal(file.name, file.size, head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04);
      if (refusal !== undefined) {
        report({ text: refusal, tone: 'error' });
        return;
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      const opened = tablePreviewSource(file.name, bytes);
      if (!opened.ok) {
        report({ text: opened.message, tone: 'error' });
        return;
      }
      openImportPreview({ source: opened.source });
    } catch (failure) {
      failed(file, failure);
    }
  };

  const openYw7 = async (file: File): Promise<void> => {
    try {
      const { MAX_TEXT_BYTES } = await import('@caotang/import-read/text');
      if (file.size > MAX_TEXT_BYTES) {
        report({ text: t`This yWriter file is too large to import.`, tone: 'error' });
        return;
      }
      const { yw7PreviewSource } = await import('../import-preview/yw7-source.js');
      const bytes = new Uint8Array(await file.arrayBuffer());
      openImportPreview({ source: yw7PreviewSource(file.name, bytes) });
    } catch (failure) {
      failed(file, failure);
    }
  };

  const openPlottr = async (file: File): Promise<void> => {
    try {
      if (file.size > 25_000_000) throw new Error(t`${{ file: file.name }} is larger than one import reads: at most 25 MB.`);
      const { plottrPreviewSource } = await import('../import-preview/plottr-source.js');
      const bytes = new Uint8Array(await file.arrayBuffer());
      const opened = plottrPreviewSource(file.name, bytes);
      openImportPreview({ source: opened.source });
    } catch (failure) {
      failed(file, failure);
    }
  };

  const openScapple = async (file: File): Promise<void> => {
    try {
      if (file.size > 64 * 1024 * 1024) {
        report({ text: t`This Scapple board is too large to import.`, tone: 'error' });
        return;
      }
      const { scapplePreviewSource } = await import('../import-preview/scapple-source.js');
      const bytes = new Uint8Array(await file.arrayBuffer());
      openImportPreview({ source: scapplePreviewSource(file.name, bytes) });
    } catch (failure) {
      failed(file, failure);
    }
  };

  const openNovelWriterZip = async (file: File): Promise<void> => {
    try {
      const ARCHIVE_LIMITS = await archiveLimits();
      if (file.size > ARCHIVE_LIMITS.maxArchiveBytes) {
        report({ text: t`This novelWriter zip is too large to import.`, tone: 'error' });
        return;
      }
      const { novelWriterPreviewSource } = await import('../import-preview/novelwriter-source.js');
      const bytes = new Uint8Array(await file.arrayBuffer());
      openImportPreview({ source: novelWriterPreviewSource(file.name, { kind: 'open', reader: 'novelwriter', bytes }) });
    } catch (failure) {
      failed(file, failure);
    }
  };

  const openNovelWriterFiles = async (top: string, list: readonly { path: string; size: number; read(): Promise<Uint8Array> }[]): Promise<void> => {
    if (list.length === 0) return;
    try {
      const ARCHIVE_LIMITS = await archiveLimits();
      const total = list.reduce((sum, file) => sum + file.size, 0);
      if (list.length > ARCHIVE_LIMITS.maxEntries || total > ARCHIVE_LIMITS.maxTotalBytes) {
        report({ text: t`The novelWriter project folder is too large to import.`, tone: 'error' });
        return;
      }
      const { novelWriterPreviewSource } = await import('../import-preview/novelwriter-source.js');
      const read = await Promise.all(list.map(async (file) => ({ path: file.path, size: file.size, bytes: await file.read() })));
      if (read.reduce((sum, file) => sum + file.bytes.length, 0) > ARCHIVE_LIMITS.maxTotalBytes) {
        report({ text: t`The novelWriter project folder is too large to import.`, tone: 'error' });
        return;
      }
      openImportPreview({ source: novelWriterPreviewSource(top, { kind: 'open', reader: 'novelwriter-folder', files: read }) });
    } catch (failure) {
      report({ text: t`The novelWriter project folder could not be read: ${{ problem: failure instanceof Error ? failure.message : String(failure) }}`, tone: 'error' });
    }
  };

  const openNovelWriterFolder = async (files: readonly File[]): Promise<void> => {
    const list = [...files];
    const top = (list[0]?.webkitRelativePath ?? '').split('/')[0] || t`novelWriter project`;
    await openNovelWriterFiles(top, list.map((file) => ({
      path: file.webkitRelativePath === '' ? file.name : file.webkitRelativePath,
      size: file.size,
      read: async () => new Uint8Array(await file.arrayBuffer()),
    })));
  };

  const pickNovelWriterFolder = async (): Promise<void> => {
    try {
      const picked = await pickedFolderFiles();
      if (picked !== null) await openNovelWriterFiles(picked.name, picked.files);
    } catch (failure) {
      report({ text: t`The novelWriter project folder could not be read: ${{ problem: failure instanceof Error ? failure.message : String(failure) }}`, tone: 'error' });
    }
  };

  // The NovelCrafter picker itself is lazy too: the first load carries its buttons, not its cap and archive wiring (#292).
  const openNovelCrafterZip = async (files: readonly File[]): Promise<void> => {
    const picker = await import('./novelcrafter-picker.js');
    await picker.openNovelCrafterZip(files, report, failed);
  };

  const openNovelCrafterFolder = async (files: readonly File[]): Promise<void> => {
    const list = [...files];
    const top = (list[0]?.webkitRelativePath ?? '').split('/')[0] || t`NovelCrafter export`;
    const picker = await import('./novelcrafter-picker.js');
    await picker.openNovelCrafterFiles(top, list.map((file) => ({
      path: file.webkitRelativePath === '' ? file.name : file.webkitRelativePath,
      size: file.size,
      read: async () => new Uint8Array(await file.arrayBuffer()),
    })), report);
  };

  const pickNovelCrafterFolder = async (): Promise<void> => {
    try {
      const picked = await pickedFolderFiles();
      if (picked !== null) {
        const picker = await import('./novelcrafter-picker.js');
        await picker.openNovelCrafterFiles(picked.name, picked.files, report);
      }
    } catch (failure) {
      report({ text: t`The NovelCrafter export could not be read: ${{ problem: failure instanceof Error ? failure.message : String(failure) }}`, tone: 'error' });
    }
  };

  const openMarkdown = async (file: File): Promise<void> => {
    try {
      const zip = /\.zip$/i.test(file.name) || file.type === 'application/zip';
      const { MAX_TEXT_BYTES } = await import('@caotang/import-read/text');
      const ARCHIVE_LIMITS = await archiveLimits();
      if (!zip && file.size > MAX_TEXT_BYTES) {
        report({ text: t`This Markdown file is too large to import.`, tone: 'error' });
        return;
      }
      if (zip && file.size > ARCHIVE_LIMITS.maxArchiveBytes) {
        report({ text: t`This Markdown zip is too large to import.`, tone: 'error' });
        return;
      }
      const { markdownPreviewSource, markdownZipPreviewSource } = await import('../import-preview/markdown-source.js');
      const bytes = new Uint8Array(await file.arrayBuffer());
      openImportPreview({ source: zip ? markdownZipPreviewSource(file.name, bytes) : markdownPreviewSource(file.name, bytes) });
    } catch (failure) {
      failed(file, failure);
    }
  };

  const openMarkdownFiles = async (top: string, list: readonly { path: string; size: number; read(): Promise<Uint8Array> }[]): Promise<void> => {
    if (list.length === 0) return;
    try {
      const ARCHIVE_LIMITS = await archiveLimits();
      const total = list.reduce((sum, file) => sum + file.size, 0);
      if (list.length > ARCHIVE_LIMITS.maxEntries || total > ARCHIVE_LIMITS.maxTotalBytes) {
        report({ text: t`The Markdown folder is too large to import.`, tone: 'error' });
        return;
      }
      const { markdownFolderPreviewSource } = await import('../import-preview/markdown-source.js');
      const read = await Promise.all(list.map(async (file) => ({ path: file.path, size: file.size, bytes: await file.read() })));
      openImportPreview({ source: markdownFolderPreviewSource(top, read) });
    } catch (failure) {
      report({ text: t`The Markdown folder could not be read: ${{ problem: failure instanceof Error ? failure.message : String(failure) }}`, tone: 'error' });
    }
  };

  const openMarkdownFolder = async (files: readonly File[]): Promise<void> => {
    const list = [...files];
    const top = (list[0]?.webkitRelativePath ?? '').split('/')[0] || t`Markdown folder`;
    await openMarkdownFiles(top, list.map((file) => ({
      path: file.webkitRelativePath === '' ? file.name : file.webkitRelativePath,
      size: file.size,
      read: async () => new Uint8Array(await file.arrayBuffer()),
    })));
  };

  const pickMarkdownFolder = async (): Promise<void> => {
    try {
      const picked = await pickedFolderFiles();
      if (picked !== null) await openMarkdownFiles(picked.name, picked.files);
    } catch (failure) {
      report({ text: t`The Markdown folder could not be read: ${{ problem: failure instanceof Error ? failure.message : String(failure) }}`, tone: 'error' });
    }
  };

  const openObsidianZip = async (file: File): Promise<void> => {
    try {
      const { obsidianZipPreviewSource } = await import('../import-preview/obsidian-source.js');
      const ARCHIVE_LIMITS = await archiveLimits();
      if (file.size > ARCHIVE_LIMITS.maxArchiveBytes) {
        report({ text: t`The Obsidian vault is too large to import.`, tone: 'error' });
        return;
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      openImportPreview({ source: obsidianZipPreviewSource(file.name, bytes) });
    } catch (failure) {
      failed(file, failure);
    }
  };

  // An Obsidian vault is a folder of notes (plus .obsidian/ config); it is picked whole, the bytes read here (I/O) and the vault
  // parsed in the preview's Worker (import-obsidian.md).
  const openObsidianFiles = async (top: string, list: readonly { path: string; size: number; read(): Promise<Uint8Array> }[]): Promise<void> => {
    if (list.length === 0) return;
    try {
      const { obsidianPreviewSource } = await import('../import-preview/obsidian-source.js');
      const ARCHIVE_LIMITS = await archiveLimits();
      const total = list.reduce((sum, file) => sum + file.size, 0);
      if (list.length > ARCHIVE_LIMITS.maxEntries || total > ARCHIVE_LIMITS.maxTotalBytes) {
        report({ text: t`The Obsidian vault is too large to import.`, tone: 'error' });
        return;
      }
      const read = await Promise.all(list.map(async (file) => ({ path: file.path, size: file.size, bytes: await file.read() })));
      if (read.reduce((sum, file) => sum + file.bytes.length, 0) > ARCHIVE_LIMITS.maxTotalBytes) {
        report({ text: t`The Obsidian vault is too large to import.`, tone: 'error' });
        return;
      }
      openImportPreview({ source: obsidianPreviewSource(top, read) });
    } catch (failure) {
      report({ text: t`The Obsidian vault could not be read: ${{ problem: failure instanceof Error ? failure.message : String(failure) }}`, tone: 'error' });
    }
  };

  const openObsidianFolder = async (files: readonly File[]): Promise<void> => {
    const list = [...files];
    const top = (list[0]?.webkitRelativePath ?? '').split('/')[0] || t`Obsidian vault`;
    await openObsidianFiles(top, list.map((file) => ({
      path: file.webkitRelativePath === '' ? file.name : file.webkitRelativePath,
      size: file.size,
      read: async () => new Uint8Array(await file.arrayBuffer()),
    })));
  };

  const pickObsidianFolder = async (): Promise<void> => {
    try {
      const picked = await pickedFolderFiles();
      if (picked !== null) await openObsidianFiles(picked.name, picked.files);
    } catch (failure) {
      report({ text: t`The Obsidian vault could not be read: ${{ problem: failure instanceof Error ? failure.message : String(failure) }}`, tone: 'error' });
    }
  };

  const openTextPack = async (file: File): Promise<void> => {
    try {
      const ARCHIVE_LIMITS = await archiveLimits();
      if (file.size > ARCHIVE_LIMITS.maxArchiveBytes) {
        report({ text: t`This TextPack is too large to import.`, tone: 'error' });
        return;
      }
      const { openTextBundleImport } = await import('../import-preview/textbundle-source.js');
      const bytes = new Uint8Array(await file.arrayBuffer());
      const opened = await openTextBundleImport(file.name, { kind: 'open', reader: 'textbundle-zip', bytes });
      if (opened.kind === 'fountain') {
        scriptBridge?.importFountain(file.name, opened.text);
        return;
      }
      openImportPreview({ source: opened.source });
    } catch (failure) {
      failed(file, failure);
    }
  };

  const openTextBundleFiles = async (top: string, list: readonly { path: string; size: number; read(): Promise<Uint8Array> }[]): Promise<void> => {
    if (list.length === 0) return;
    try {
      const ARCHIVE_LIMITS = await archiveLimits();
      const total = list.reduce((sum, file) => sum + file.size, 0);
      if (list.length > ARCHIVE_LIMITS.maxEntries || total > ARCHIVE_LIMITS.maxTotalBytes) {
        report({ text: t`The TextBundle is too large to import.`, tone: 'error' });
        return;
      }
      const { openTextBundleImport } = await import('../import-preview/textbundle-source.js');
      const read = await Promise.all(list.map(async (file) => ({ path: file.path, size: file.size, bytes: await file.read() })));
      if (read.reduce((sum, file) => sum + file.bytes.length, 0) > ARCHIVE_LIMITS.maxTotalBytes) {
        report({ text: t`The TextBundle is too large to import.`, tone: 'error' });
        return;
      }
      const opened = await openTextBundleImport(top, { kind: 'open', reader: 'textbundle-folder', files: read });
      if (opened.kind === 'fountain') {
        scriptBridge?.importFountain(top, opened.text);
        return;
      }
      openImportPreview({ source: opened.source });
    } catch (failure) {
      report({ text: t`The TextBundle could not be read: ${{ problem: failure instanceof Error ? failure.message : String(failure) }}`, tone: 'error' });
    }
  };

  const openTextBundleFolder = async (files: readonly File[]): Promise<void> => {
    const list = [...files];
    const top = (list[0]?.webkitRelativePath ?? '').split('/')[0] || t`TextBundle`;
    await openTextBundleFiles(top, list.map((file) => ({
      path: file.webkitRelativePath === '' ? file.name : file.webkitRelativePath,
      size: file.size,
      read: async () => new Uint8Array(await file.arrayBuffer()),
    })));
  };

  const pickTextBundleFolder = async (): Promise<void> => {
    try {
      const picked = await pickedFolderFiles();
      if (picked !== null) await openTextBundleFiles(picked.name, picked.files);
    } catch (failure) {
      report({ text: t`The TextBundle could not be read: ${{ problem: failure instanceof Error ? failure.message : String(failure) }}`, tone: 'error' });
    }
  };

  const openScrivenerZip = async (file: File): Promise<void> => {
    try {
      const { SCRIVENER_ZIP_LIMITS } = await import('../import-preview/scrivener-members.js');
      if (file.size > SCRIVENER_ZIP_LIMITS.maxArchiveBytes) {
        report({ text: t`This Scrivener zip is too large to import.`, tone: 'error' });
        return;
      }
      const { scrivenerZipPreviewSource } = await import('../import-preview/scrivener-source.js');
      const bytes = new Uint8Array(await file.arrayBuffer());
      openImportPreview({ source: scrivenerZipPreviewSource(file.name, bytes) });
    } catch (failure) {
      failed(file, failure);
    }
  };

  const openScrivenerFiles = async (top: string, list: readonly ScrivenerPickedFile[]): Promise<void> => {
    const { SCRIVENER_ZIP_LIMITS, scrivenerMemberNeeded } = await import('../import-preview/scrivener-members.js');
    const needed = list.filter((file) => scrivenerMemberNeeded(file.path));
    if (needed.length === 0) {
      report({ text: t`This folder or zip does not hold a Scrivener project. Choose the .scriv folder, or a zip of it.`, tone: 'error' });
      return;
    }
    try {
      const { scrivenerFolderPreviewSource } = await import('../import-preview/scrivener-source.js');
      const ARCHIVE_LIMITS = await archiveLimits();
      const total = needed.reduce((sum, file) => sum + file.size, 0);
      if (needed.length > SCRIVENER_ZIP_LIMITS.maxEntries || total > ARCHIVE_LIMITS.maxTotalBytes || needed.some((file) => file.size > ARCHIVE_LIMITS.maxEntryBytes)) {
        report({ text: t`The Scrivener project folder is too large to import.`, tone: 'error' });
        return;
      }
      const read = await Promise.all(needed.map(async (file) => ({ path: file.path, size: file.size, bytes: await file.read() })));
      openImportPreview({ source: scrivenerFolderPreviewSource(top, read) });
    } catch (failure) {
      report({ text: t`The Scrivener project folder could not be read: ${{ problem: failure instanceof Error ? failure.message : String(failure) }}`, tone: 'error' });
    }
  };

  const openScrivenerFolder = async (files: readonly File[]): Promise<void> => {
    const list = [...files];
    const top = (list[0]?.webkitRelativePath ?? '').split('/')[0] || t`Scrivener project`;
    await openScrivenerFiles(top, list.map((file) => ({
      path: file.webkitRelativePath === '' ? file.name : file.webkitRelativePath,
      size: file.size,
      read: async () => new Uint8Array(await file.arrayBuffer()),
    })));
  };

  const pickScrivenerFolder = async (): Promise<void> => {
    try {
      const { SCRIVENER_ZIP_LIMITS, scrivenerMemberNeeded } = await import('../import-preview/scrivener-members.js');
      const picked = await pickedFolderFiles(scrivenerMemberNeeded, { maxEntries: SCRIVENER_ZIP_LIMITS.maxEntries });
      if (picked === null) return;
      if (picked.overLimit) {
        report({ text: t`The Scrivener project folder is too large to import.`, tone: 'error' });
        return;
      }
      await openScrivenerFiles(picked.name, picked.files);
    } catch (failure) {
      report({ text: t`The Scrivener project folder could not be read: ${{ problem: failure instanceof Error ? failure.message : String(failure) }}`, tone: 'error' });
    }
  };

  const dropScrivener = async (entries: readonly DropEntryLike[], file: File | undefined): Promise<void> => {
    try {
      if (entries.length === 0) {
        if (file !== undefined && /\.zip$/i.test(file.name)) await openScrivenerZip(file);
        return;
      }
      if (entries.length === 1 && entries[0]?.isFile === true) {
        if (file !== undefined && /\.zip$/i.test(file.name)) {
          await openScrivenerZip(file);
          return;
        }
      }
      const files = (await Promise.all(entries.map(droppedEntryFiles))).flat();
      const top = entries.length === 1 ? entries[0]?.fullPath.split('/').filter(Boolean).at(-1) ?? t`Scrivener project` : t`Scrivener project`;
      await openScrivenerFiles(top, files);
    } catch (failure) {
      report({ text: t`The Scrivener project could not be read: ${{ problem: failure instanceof Error ? failure.message : String(failure) }}`, tone: 'error' });
    }
  };

  const openAo3 = async (file: File): Promise<void> => {
    try {
      const { ao3PreviewSource, ao3SizeRefusal } = await import('../import-preview/ao3-source.js');
      const epub = /\.epub$/i.test(file.name);
      const { MAX_TEXT_BYTES } = await import('@caotang/import-read/text');
      const ARCHIVE_LIMITS = await archiveLimits();
      const refusal = ao3SizeRefusal(file.name, file.size, epub ? ARCHIVE_LIMITS.maxArchiveBytes : MAX_TEXT_BYTES);
      if (refusal !== undefined) {
        report({ text: refusal, tone: 'error' });
        return;
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      openImportPreview({ source: ao3PreviewSource(file.name, bytes) });
    } catch (failure) {
      failed(file, failure);
    }
  };

  return { openText, openRtf, openCaptions, openRtfd, openHtml, openEpub, openKanka, openDocx, openOdt, openTable, openYw7, openPlottr, openScapple, openNovelWriterZip, openNovelWriterFolder, pickNovelWriterFolder, openNovelCrafterZip, openNovelCrafterFolder, pickNovelCrafterFolder, openMarkdown, openMarkdownFolder, pickMarkdownFolder, openObsidianZip, openObsidianFolder, pickObsidianFolder, openTextPack, openTextBundleFolder, pickTextBundleFolder, openScrivenerZip, openScrivenerFolder, pickScrivenerFolder, dropScrivener, openAo3 };
}
