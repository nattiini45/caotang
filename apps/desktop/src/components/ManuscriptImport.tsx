/**
 * **Import plain text…**, **Import RTF…**, **Import RTFD…** and **Import captions…** (import-preview.md §2, issues #283, #274 and #287):
 * a manuscript file opens in the shared import preview, split into chapters and scenes by the splitter (import-core.md), and nothing is
 * written until the writer chooses Import there; the import is one undo step (`binder.importTree`). Captions become one AV script
 * episode instead of chapters (import-captions.md §5).
 *
 * The readers, the splitter and the preview's sources load when a file is chosen (text-source.ts, rtf-source.ts, captions-source.ts), so
 * the first load carries only these buttons and their file inputs. The file is read in the browser and goes nowhere.
 */
/* lingui-set comment="The binder's manuscript import buttons. Interpolated values: file (the file's name), problem (why it could not be read)" */

import { useContext, useRef, type DragEvent, type ReactNode } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { isolate } from '@caotang/i18n';

import { folderAccessSupported } from '../app/fs-access.js';
import { pickedFolderFiles } from './import-folder-files.js';
import { openImportPreview } from '../import-preview/requests.js';
import { useReport } from './shared.js';
import { ScriptImportBridgeContext } from './ScriptImport.js';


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

type DropEntryLike = DropFileEntryLike | DropDirectoryEntryLike;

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

export function ManuscriptImportActions(): ReactNode {
  const report = useReport();
  const scriptBridge = useContext(ScriptImportBridgeContext);
  const textFile = useRef<HTMLInputElement>(null);
  const rtfFile = useRef<HTMLInputElement>(null);
  const rtfdFolder = useRef<HTMLInputElement>(null);
  const captionsFile = useRef<HTMLInputElement>(null);
  const htmlFile = useRef<HTMLInputElement>(null);
  const epubFile = useRef<HTMLInputElement>(null);
  const ao3File = useRef<HTMLInputElement>(null);
  const kankaFile = useRef<HTMLInputElement>(null);
  const docxFile = useRef<HTMLInputElement>(null);
  const odtFile = useRef<HTMLInputElement>(null);
  const tableFile = useRef<HTMLInputElement>(null);
  const yw7File = useRef<HTMLInputElement>(null);
  const plottrFile = useRef<HTMLInputElement>(null);
  const scappleFile = useRef<HTMLInputElement>(null);
  const novelWriterZip = useRef<HTMLInputElement>(null);
  const novelWriterFolder = useRef<HTMLInputElement>(null);
  const novelcrafterZip = useRef<HTMLInputElement>(null);
  const novelcrafterFolder = useRef<HTMLInputElement>(null);
  const markdownFile = useRef<HTMLInputElement>(null);
  const markdownFolder = useRef<HTMLInputElement>(null);
  const textbundleFile = useRef<HTMLInputElement>(null);
  const textbundleFolder = useRef<HTMLInputElement>(null);
  const obsidianFolder = useRef<HTMLInputElement>(null);
  const obsidianZip = useRef<HTMLInputElement>(null);
  const scrivenerZip = useRef<HTMLInputElement>(null);
  const scrivenerFolder = useRef<HTMLInputElement>(null);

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
    if (!folderAccessSupported()) {
      novelWriterFolder.current?.click();
      return;
    }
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
    if (!folderAccessSupported()) {
      novelcrafterFolder.current?.click();
      return;
    }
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
    if (!folderAccessSupported()) {
      markdownFolder.current?.click();
      return;
    }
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
    if (!folderAccessSupported()) {
      obsidianFolder.current?.click();
      return;
    }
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
    if (!folderAccessSupported()) {
      textbundleFolder.current?.click();
      return;
    }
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
    if (!folderAccessSupported()) {
      scrivenerFolder.current?.click();
      return;
    }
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

  const dropScrivener = async (event: DragEvent<HTMLElement>): Promise<void> => {
    event.preventDefault();
    const items = [...event.dataTransfer.items];
    const entries = items.flatMap((item) => {
      const raw = (item as unknown as { webkitGetAsEntry?: () => unknown }).webkitGetAsEntry?.();
      const entry = raw as DropEntryLike | null | undefined;
      return entry === null || entry === undefined ? [] : [entry];
    });
    try {
      if (entries.length === 0) {
        const file = event.dataTransfer.files[0];
        if (file !== undefined && /\.zip$/i.test(file.name)) await openScrivenerZip(file);
        return;
      }
      if (entries.length === 1 && entries[0]?.isFile === true) {
        const file = event.dataTransfer.files[0];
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

  return (
    <div className="script-import" role="group" aria-label={t`Import a manuscript`}>
      <button type="button" className="button is-quiet" onClick={() => textFile.current?.click()}>
        <Trans>Import plain text…</Trans>
      </button>
      <button type="button" className="button is-quiet" onClick={() => rtfFile.current?.click()}>
        <Trans>Import RTF…</Trans>
      </button>
      <button type="button" className="button is-quiet" onClick={() => rtfdFolder.current?.click()}>
        <Trans>Import RTFD…</Trans>
      </button>
      <button type="button" className="button is-quiet" onClick={() => captionsFile.current?.click()}>
        <Trans>Import captions…</Trans>
      </button>
      <button type="button" className="button is-quiet" onClick={() => htmlFile.current?.click()}>
        <Trans>Import HTML…</Trans>
      </button>
      <button type="button" className="button is-quiet" onClick={() => epubFile.current?.click()}>
        <Trans>Import EPUB…</Trans>
      </button>
      <button type="button" className="button is-quiet" onClick={() => ao3File.current?.click()}>
        <Trans>Import AO3…</Trans>
      </button>
      <button type="button" className="button is-quiet" onClick={() => docxFile.current?.click()}>
        <Trans>Import Word…</Trans>
      </button>
      <button type="button" className="button is-quiet" onClick={() => odtFile.current?.click()}>
        <Trans>Import OpenDocument…</Trans>
      </button>
      <button type="button" className="button is-quiet" onClick={() => tableFile.current?.click()}>
        <Trans>Import spreadsheet…</Trans>
      </button>
      <button type="button" className="button is-quiet" onClick={() => plottrFile.current?.click()}>
        <Trans>Import Plottr…</Trans>
      </button>
      <button type="button" className="button is-quiet" onClick={() => scappleFile.current?.click()}>
        <Trans>Import Scapple…</Trans>
      </button>
      <button type="button" className="button is-quiet" onClick={() => kankaFile.current?.click()}>
        <Trans>Import Kanka…</Trans>
      </button>
      <button type="button" className="button is-quiet" onClick={() => yw7File.current?.click()}>
        <Trans>Import yWriter…</Trans>
      </button>
      <button type="button" className="button is-quiet" onClick={() => novelWriterZip.current?.click()}>
        <Trans>Import novelWriter zip…</Trans>
      </button>
      <button type="button" className="button is-quiet" onClick={() => void pickNovelWriterFolder()}>
        <Trans>Import novelWriter folder…</Trans>
      </button>
      <button type="button" className="button is-quiet" onClick={() => novelcrafterZip.current?.click()}>
        <Trans>Import NovelCrafter zip…</Trans>
      </button>
      <button type="button" className="button is-quiet" onClick={() => void pickNovelCrafterFolder()}>
        <Trans>Import NovelCrafter folder…</Trans>
      </button>
      <button type="button" className="button is-quiet" onClick={() => markdownFile.current?.click()}>
        <Trans>Import Markdown…</Trans>
      </button>
      <button type="button" className="button is-quiet" onClick={() => void pickMarkdownFolder()}>
        <Trans>Import Markdown folder…</Trans>
      </button>
      <button type="button" className="button is-quiet" onClick={() => textbundleFile.current?.click()}>
        <Trans>Import TextPack…</Trans>
      </button>
      <button type="button" className="button is-quiet" onClick={() => void pickTextBundleFolder()}>
        <Trans>Import TextBundle…</Trans>
      </button>
      <button type="button" className="button is-quiet" onClick={() => obsidianZip.current?.click()}>
        <Trans>Import Obsidian zip…</Trans>
      </button>
      <button type="button" className="button is-quiet" onClick={() => void pickObsidianFolder()}>
        <Trans>Import Obsidian vault…</Trans>
      </button>
      <section className="scrivener-drop" aria-label={t`Import a Scrivener project`} onDragOver={(event) => event.preventDefault()} onDrop={(event) => void dropScrivener(event)}>
        <strong><Trans>Import Scrivener project…</Trans></strong>
        <p><Trans>Drop a .zip or .scriv folder here.</Trans></p>
        <p><Trans>On a Mac: Control-click the project → Compress, then drop the .zip here</Trans></p>
        <button type="button" className="button is-quiet" onClick={() => scrivenerZip.current?.click()}>
          <Trans>Choose Scrivener zip…</Trans>
        </button>
        <button type="button" className="button is-quiet" onClick={() => void pickScrivenerFolder()}>
          <Trans>Choose Scrivener folder…</Trans>
        </button>
      </section>

      <input
        ref={textFile}
        type="file"
        hidden
        accept=".txt,.text,text/plain"
        aria-label={t`Plain text file`}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file !== undefined) void openText(file);
        }}
      />
      <input
        ref={rtfFile}
        type="file"
        hidden
        accept=".rtf,application/rtf,text/rtf"
        aria-label={t`RTF file`}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file !== undefined) void openRtf(file);
        }}
      />
      <input
        ref={captionsFile}
        type="file"
        hidden
        accept=".srt,.vtt,text/vtt,application/x-subrip"
        aria-label={t`Captions file`}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file !== undefined) void openCaptions(file);
        }}
      />
      <input
        ref={yw7File}
        type="file"
        hidden
        accept=".yw7,text/xml"
        aria-label={t`yWriter file`}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file !== undefined) void openYw7(file);
        }}
      />
      <input
        ref={tableFile}
        type="file"
        hidden
        accept=".csv,.tsv,.txt,.xlsx,text/csv,text/tab-separated-values,text/plain,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        aria-label={t`Spreadsheet file`}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file !== undefined) void openTable(file);
        }}
      />
      <input
        ref={rtfdFolder}
        type="file"
        multiple
        hidden
        aria-label={t`RTFD package folder`}
        // A package folder is picked whole; the browser lists its files with their paths (webkitRelativePath).
        {...{ webkitdirectory: '' }}
        onChange={(event) => {
          // Snapshot the files before clearing the input: a FileList is live, so resetting value empties it.
          const files = event.currentTarget.files;
          const list = files === null ? [] : [...files];
          event.currentTarget.value = '';
          if (list.length > 0) void openRtfd(list);
        }}
      />
      <input
        ref={novelWriterZip}
        type="file"
        hidden
        data-testid="novelwriter-zip-input"
        accept=".zip,application/zip"
        aria-label={t`novelWriter zip`}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file !== undefined) void openNovelWriterZip(file);
        }}
      />
      <input
        ref={novelWriterFolder}
        type="file"
        multiple
        hidden
        aria-label={t`novelWriter project folder`}
        {...{ webkitdirectory: '' }}
        onChange={(event) => {
          const files = event.currentTarget.files;
          const list = files === null ? [] : [...files];
          event.currentTarget.value = '';
          if (list.length > 0) void openNovelWriterFolder(list);
        }}
      />
      <input
        ref={novelcrafterZip}
        type="file"
        multiple
        hidden
        accept=".zip,.md,.markdown,.mdown,.mkd,.txt"
        aria-label={t`NovelCrafter export zip`}
        onChange={(event) => {
          const files = event.currentTarget.files;
          const list = files === null ? [] : [...files];
          event.currentTarget.value = '';
          if (list.length > 0) void openNovelCrafterZip(list);
        }}
      />
      <input
        ref={novelcrafterFolder}
        type="file"
        multiple
        hidden
        aria-label={t`NovelCrafter export folder`}
        {...{ webkitdirectory: '' }}
        onChange={(event) => {
          const files = event.currentTarget.files;
          const list = files === null ? [] : [...files];
          event.currentTarget.value = '';
          if (list.length > 0) void openNovelCrafterFolder(list);
        }}
      />
      <input
        ref={markdownFile}
        type="file"
        hidden
        accept=".md,.markdown,.mdown,.mkd,.zip,text/markdown,application/zip"
        aria-label={t`Markdown file or zip`}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file !== undefined) void openMarkdown(file);
        }}
      />
      <input
        ref={markdownFolder}
        type="file"
        multiple
        hidden
        aria-label={t`Markdown folder`}
        {...{ webkitdirectory: '' }}
        onChange={(event) => {
          const files = event.currentTarget.files;
          const list = files === null ? [] : [...files];
          event.currentTarget.value = '';
          if (list.length > 0) void openMarkdownFolder(list);
        }}
      />
      <input
        ref={scrivenerZip}
        type="file"
        hidden
        accept=".zip,application/zip"
        aria-label={t`Scrivener project zip`}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file !== undefined) void openScrivenerZip(file);
        }}
      />
      <input
        ref={scrivenerFolder}
        type="file"
        multiple
        hidden
        aria-label={t`Scrivener project folder`}
        {...{ webkitdirectory: '' }}
        onChange={(event) => {
          const files = event.currentTarget.files;
          const list = files === null ? [] : [...files];
          event.currentTarget.value = '';
          if (list.length > 0) void openScrivenerFolder(list);
        }}
      />
      <input
        ref={obsidianZip}
        type="file"
        hidden
        accept=".zip,application/zip"
        aria-label={t`Obsidian vault zip`}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file !== undefined) void openObsidianZip(file);
        }}
      />
      <input
        ref={obsidianFolder}
        type="file"
        multiple
        hidden
        aria-label={t`Obsidian vault folder`}
        {...{ webkitdirectory: '' }}
        onChange={(event) => {
          const files = event.currentTarget.files;
          const list = files === null ? [] : [...files];
          event.currentTarget.value = '';
          if (list.length > 0) void openObsidianFolder(list);
        }}
      />
      <input
        ref={textbundleFile}
        type="file"
        hidden
        accept=".textpack,.zip,application/zip"
        aria-label={t`TextPack file`}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file !== undefined) void openTextPack(file);
        }}
      />
      <input
        ref={textbundleFolder}
        type="file"
        multiple
        hidden
        aria-label={t`TextBundle folder`}
        {...{ webkitdirectory: '' }}
        onChange={(event) => {
          const files = event.currentTarget.files;
          const list = files === null ? [] : [...files];
          event.currentTarget.value = '';
          if (list.length > 0) void openTextBundleFolder(list);
        }}
      />
      <input
        ref={htmlFile}
        type="file"
        hidden
        accept=".html,.htm,.xhtml,.zip"
        aria-label={t`HTML file`}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file !== undefined) void openHtml(file);
        }}
      />
      <input
        ref={epubFile}
        type="file"
        hidden
        accept=".epub,application/epub+zip"
        aria-label={t`EPUB file`}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file !== undefined) void openEpub(file);
        }}
      />
      <input
        ref={ao3File}
        type="file"
        hidden
        accept=".html,.htm,.epub"
        aria-label={t`AO3 download`}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file !== undefined) void openAo3(file);
        }}
      />
      <input
        ref={plottrFile}
        type="file"
        hidden
        accept=".pltr,application/json"
        aria-label={t`Plottr file`}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file !== undefined) void openPlottr(file);
        }}
      />
      <input
        ref={scappleFile}
        type="file"
        hidden
        accept=".scap,text/xml"
        aria-label={t`Scapple board`}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file !== undefined) void openScapple(file);
        }}
      />
      <input
        ref={kankaFile}
        type="file"
        hidden
        accept=".zip"
        aria-label={t`Kanka export`}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file !== undefined) void openKanka(file);
        }}
      />
      <input
        ref={docxFile}
        type="file"
        hidden
        accept=".docx,.zip"
        aria-label={t`Word file`}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file !== undefined) void openDocx(file);
        }}
      />
      <input
        ref={odtFile}
        type="file"
        hidden
        accept=".odt,.fodt"
        aria-label={t`OpenDocument file`}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file !== undefined) void openOdt(file);
        }}
      />
    </div>
  );
}
