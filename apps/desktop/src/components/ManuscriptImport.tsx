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

import { folderAccessSupported } from '../app/fs-access.js';
import { useReport } from './shared.js';
import { ScriptImportBridgeContext } from './ScriptImport.js';
import { isolate } from '@caotang/i18n';
import type { DropEntryLike, ManuscriptImportContext, manuscriptImportOpeners } from './manuscript-import-open.js';

type Openers = ReturnType<typeof manuscriptImportOpeners>;

function problemOf(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}

function fileFailure(file: File, failure: unknown): string {
  const problem = problemOf(failure);
  return t`${{ file: isolate(file.name) }} could not be read: ${{ problem }}`;
}

/**
 * The import handlers, each loading its module on first use. When the module itself cannot load, the writer sees the same error
 * the handler reports when its own reader cannot load.
 */
export function manuscriptImportHandlers(
  context: ManuscriptImportContext,
  load: () => Promise<{ manuscriptImportOpeners: typeof manuscriptImportOpeners }> = () => import('./manuscript-import-open.js'),
) {
  const later =
    <A extends unknown[]>(pick: (opened: Openers) => (...args: A) => Promise<void>, failed: (failure: unknown, ...args: A) => string) =>
    async (...args: A): Promise<void> => {
      let opened: Openers;
      try {
        opened = (await load()).manuscriptImportOpeners(context);
      } catch (failure) {
        context.report({ text: failed(failure, ...args), tone: 'error' });
        return;
      }
      await pick(opened)(...args);
    };
  return {
    openNovelCrafterZip: later((opened) => opened.openNovelCrafterZip, (failure) => t`The NovelCrafter export could not be read: ${{ problem: problemOf(failure) }}`),
    openNovelCrafterFolder: later((opened) => opened.openNovelCrafterFolder, (failure) => t`The NovelCrafter export could not be read: ${{ problem: problemOf(failure) }}`),
    openMarkdown: later((opened) => opened.openMarkdown, (failure, file: File) => fileFailure(file, failure)),
    openMarkdownFolder: later((opened) => opened.openMarkdownFolder, (failure) => t`The Markdown folder could not be read: ${{ problem: problemOf(failure) }}`),
    openObsidianZip: later((opened) => opened.openObsidianZip, (failure, file: File) => fileFailure(file, failure)),
    openObsidianFolder: later((opened) => opened.openObsidianFolder, (failure) => t`The Obsidian vault could not be read: ${{ problem: problemOf(failure) }}`),
    openTextPack: later((opened) => opened.openTextPack, (failure, file: File) => fileFailure(file, failure)),
    openTextBundleFolder: later((opened) => opened.openTextBundleFolder, (failure) => t`The TextBundle could not be read: ${{ problem: problemOf(failure) }}`),
    openScrivenerZip: later((opened) => opened.openScrivenerZip, (failure, file: File) => fileFailure(file, failure)),
    openScrivenerFolder: later((opened) => opened.openScrivenerFolder, (failure) => t`The Scrivener project folder could not be read: ${{ problem: problemOf(failure) }}`),
    openAo3: later((opened) => opened.openAo3, (failure, file: File) => fileFailure(file, failure)),
    openText: later((opened) => opened.openText, (failure, file: File) => fileFailure(file, failure)),
    openRtf: later((opened) => opened.openRtf, (failure, file: File) => fileFailure(file, failure)),
    openCaptions: later((opened) => opened.openCaptions, (failure, file: File) => fileFailure(file, failure)),
    openRtfd: later((opened) => opened.openRtfd, (failure) => t`The RTFD package could not be read: ${{ problem: problemOf(failure) }}`),
    openHtml: later((opened) => opened.openHtml, (failure, file: File) => fileFailure(file, failure)),
    openEpub: later((opened) => opened.openEpub, (failure, file: File) => fileFailure(file, failure)),
    openKanka: later((opened) => opened.openKanka, (failure, file: File) => fileFailure(file, failure)),
    openDocx: later((opened) => opened.openDocx, (failure, file: File) => fileFailure(file, failure)),
    openOdt: later((opened) => opened.openOdt, (failure, file: File) => fileFailure(file, failure)),
    openTable: later((opened) => opened.openTable, (failure, file: File) => fileFailure(file, failure)),
    openYw7: later((opened) => opened.openYw7, (failure, file: File) => fileFailure(file, failure)),
    openPlottr: later((opened) => opened.openPlottr, (failure, file: File) => fileFailure(file, failure)),
    openScapple: later((opened) => opened.openScapple, (failure, file: File) => fileFailure(file, failure)),
    openNovelWriterZip: later((opened) => opened.openNovelWriterZip, (failure, file: File) => fileFailure(file, failure)),
    openNovelWriterFolder: later((opened) => opened.openNovelWriterFolder, (failure) => t`The novelWriter project folder could not be read: ${{ problem: problemOf(failure) }}`),
    pickNovelWriterFolder: later((opened) => opened.pickNovelWriterFolder, (failure) => t`The novelWriter project folder could not be read: ${{ problem: problemOf(failure) }}`),
    pickNovelCrafterFolder: later((opened) => opened.pickNovelCrafterFolder, (failure) => t`The NovelCrafter export could not be read: ${{ problem: problemOf(failure) }}`),
    pickMarkdownFolder: later((opened) => opened.pickMarkdownFolder, (failure) => t`The Markdown folder could not be read: ${{ problem: problemOf(failure) }}`),
    pickTextBundleFolder: later((opened) => opened.pickTextBundleFolder, (failure) => t`The TextBundle could not be read: ${{ problem: problemOf(failure) }}`),
    pickObsidianFolder: later((opened) => opened.pickObsidianFolder, (failure) => t`The Obsidian vault could not be read: ${{ problem: problemOf(failure) }}`),
    pickScrivenerFolder: later((opened) => opened.pickScrivenerFolder, (failure) => t`The Scrivener project folder could not be read: ${{ problem: problemOf(failure) }}`),
    dropScrivener: later((opened) => opened.dropScrivener, (failure) => t`The Scrivener project could not be read: ${{ problem: problemOf(failure) }}`),
  };
}

/** A hidden file input: what it accepts, whether it picks a folder whole, and what happens to the files chosen. */
interface ImportInput {
  readonly key: string;
  readonly label: string;
  readonly accept?: string;
  /** A folder is picked whole; the browser lists its files with their paths (webkitRelativePath). */
  readonly directory?: boolean;
  /** Several files at once, not a folder (NovelCrafter's export zip and its loose files). */
  readonly multiple?: boolean;
  readonly testId?: string;
  readonly pick: (files: readonly File[]) => void;
}

/** One button of the bar: opens its hidden input, or asks the browser for a folder where it can, else opens the input. */
interface ImportButton {
  readonly key: string;
  readonly label: ReactNode;
  /** The folder picker to run where the browser has one; without it the button opens its hidden input. */
  readonly folderPick?: () => Promise<void>;
}

export function ManuscriptImportActions(): ReactNode {
  const report = useReport();
  const scriptBridge = useContext(ScriptImportBridgeContext);
  const inputs = useRef<Record<string, HTMLInputElement | null>>({});
  const handlers = manuscriptImportHandlers({ report, scriptBridge });
  const single = (open: (file: File) => Promise<void>) => (files: readonly File[]): void => {
    const file = files[0];
    if (file !== undefined) void open(file);
  };
  const many = (open: (files: readonly File[]) => Promise<void>) => (files: readonly File[]): void => {
    if (files.length > 0) void open(files);
  };

  const buttons: readonly ImportButton[] = [
    { key: 'text', label: <Trans>Import plain text…</Trans> },
    { key: 'rtf', label: <Trans>Import RTF…</Trans> },
    { key: 'rtfd', label: <Trans>Import RTFD…</Trans> },
    { key: 'captions', label: <Trans>Import captions…</Trans> },
    { key: 'html', label: <Trans>Import HTML…</Trans> },
    { key: 'epub', label: <Trans>Import EPUB…</Trans> },
    { key: 'ao3', label: <Trans>Import AO3…</Trans> },
    { key: 'docx', label: <Trans>Import Word…</Trans> },
    { key: 'odt', label: <Trans>Import OpenDocument…</Trans> },
    { key: 'table', label: <Trans>Import spreadsheet…</Trans> },
    { key: 'plottr', label: <Trans>Import Plottr…</Trans> },
    { key: 'scapple', label: <Trans>Import Scapple…</Trans> },
    { key: 'kanka', label: <Trans>Import Kanka…</Trans> },
    { key: 'yw7', label: <Trans>Import yWriter…</Trans> },
    { key: 'novelwriterZip', label: <Trans>Import novelWriter zip…</Trans> },
    { key: 'novelwriterFolder', label: <Trans>Import novelWriter folder…</Trans>, folderPick: handlers.pickNovelWriterFolder },
    { key: 'novelcrafterZip', label: <Trans>Import NovelCrafter zip…</Trans> },
    { key: 'novelcrafterFolder', label: <Trans>Import NovelCrafter folder…</Trans>, folderPick: handlers.pickNovelCrafterFolder },
    { key: 'markdownFile', label: <Trans>Import Markdown…</Trans> },
    { key: 'markdownFolder', label: <Trans>Import Markdown folder…</Trans>, folderPick: handlers.pickMarkdownFolder },
    { key: 'textpack', label: <Trans>Import TextPack…</Trans> },
    { key: 'textbundleFolder', label: <Trans>Import TextBundle…</Trans>, folderPick: handlers.pickTextBundleFolder },
    { key: 'obsidianZip', label: <Trans>Import Obsidian zip…</Trans> },
    { key: 'obsidianFolder', label: <Trans>Import Obsidian vault…</Trans>, folderPick: handlers.pickObsidianFolder },
  ];

  // The inputs keep the order they always had in the DOM; the folder pickers read a package whole, the rest either one file or a zip's files.
  const files: readonly ImportInput[] = [
    { key: 'text', label: t`Plain text file`, accept: '.txt,.text,text/plain', pick: single(handlers.openText) },
    { key: 'rtf', label: t`RTF file`, accept: '.rtf,application/rtf,text/rtf', pick: single(handlers.openRtf) },
    { key: 'captions', label: t`Captions file`, accept: '.srt,.vtt,text/vtt,application/x-subrip', pick: single(handlers.openCaptions) },
    { key: 'yw7', label: t`yWriter file`, accept: '.yw7,text/xml', pick: single(handlers.openYw7) },
    {
      key: 'table',
      label: t`Spreadsheet file`,
      accept: '.csv,.tsv,.txt,.xlsx,text/csv,text/tab-separated-values,text/plain,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      pick: single(handlers.openTable),
    },
    { key: 'rtfd', label: t`RTFD package folder`, directory: true, pick: many(handlers.openRtfd) },
    { key: 'novelwriterZip', label: t`novelWriter zip`, accept: '.zip,application/zip', testId: 'novelwriter-zip-input', pick: single(handlers.openNovelWriterZip) },
    { key: 'novelwriterFolder', label: t`novelWriter project folder`, directory: true, pick: many(handlers.openNovelWriterFolder) },
    { key: 'novelcrafterZip', label: t`NovelCrafter export zip`, accept: '.zip,.md,.markdown,.mdown,.mkd,.txt', multiple: true, pick: many(handlers.openNovelCrafterZip) },
    { key: 'novelcrafterFolder', label: t`NovelCrafter export folder`, directory: true, pick: many(handlers.openNovelCrafterFolder) },
    { key: 'markdownFile', label: t`Markdown file or zip`, accept: '.md,.markdown,.mdown,.mkd,.zip,text/markdown,application/zip', pick: single(handlers.openMarkdown) },
    { key: 'markdownFolder', label: t`Markdown folder`, directory: true, pick: many(handlers.openMarkdownFolder) },
    { key: 'scrivenerZip', label: t`Scrivener project zip`, accept: '.zip,application/zip', pick: single(handlers.openScrivenerZip) },
    { key: 'scrivenerFolder', label: t`Scrivener project folder`, directory: true, pick: many(handlers.openScrivenerFolder) },
    { key: 'obsidianZip', label: t`Obsidian vault zip`, accept: '.zip,application/zip', pick: single(handlers.openObsidianZip) },
    { key: 'obsidianFolder', label: t`Obsidian vault folder`, directory: true, pick: many(handlers.openObsidianFolder) },
    { key: 'textpack', label: t`TextPack file`, accept: '.textpack,.zip,application/zip', pick: single(handlers.openTextPack) },
    { key: 'textbundleFolder', label: t`TextBundle folder`, directory: true, pick: many(handlers.openTextBundleFolder) },
    { key: 'html', label: t`HTML file`, accept: '.html,.htm,.xhtml,.zip', pick: single(handlers.openHtml) },
    { key: 'epub', label: t`EPUB file`, accept: '.epub,application/epub+zip', pick: single(handlers.openEpub) },
    { key: 'ao3', label: t`AO3 download`, accept: '.html,.htm,.epub', pick: single(handlers.openAo3) },
    { key: 'plottr', label: t`Plottr file`, accept: '.pltr,application/json', pick: single(handlers.openPlottr) },
    { key: 'scapple', label: t`Scapple board`, accept: '.scap,text/xml', pick: single(handlers.openScapple) },
    { key: 'kanka', label: t`Kanka export`, accept: '.zip', pick: single(handlers.openKanka) },
    { key: 'docx', label: t`Word file`, accept: '.docx,.zip', pick: single(handlers.openDocx) },
    { key: 'odt', label: t`OpenDocument file`, accept: '.odt,.fodt', pick: single(handlers.openOdt) },
  ];

  const pickFolder = (key: string, pick: () => Promise<void>): void => {
    if (!folderAccessSupported()) {
      inputs.current[key]?.click();
      return;
    }
    void pick();
  };

  const dropScrivener = async (event: DragEvent<HTMLElement>): Promise<void> => {
    event.preventDefault();
    const items = [...event.dataTransfer.items];
    const entries = items.flatMap((item) => {
      const raw = (item as unknown as { webkitGetAsEntry?: () => unknown }).webkitGetAsEntry?.();
      const entry = raw as DropEntryLike | null | undefined;
      return entry === null || entry === undefined ? [] : [entry];
    });
    await handlers.dropScrivener(entries, event.dataTransfer.files[0]);
  };

  return (
    <div className="script-import" role="group" aria-label={t`Import a manuscript`}>
      {buttons.map((button) => (
        <button
          key={button.key}
          type="button"
          className="button is-quiet"
          onClick={() => {
            if (button.folderPick !== undefined) pickFolder(button.key, button.folderPick);
            else inputs.current[button.key]?.click();
          }}
        >
          {button.label}
        </button>
      ))}
      <section className="scrivener-drop" aria-label={t`Import a Scrivener project`} onDragOver={(event) => event.preventDefault()} onDrop={(event) => void dropScrivener(event)}>
        <strong><Trans>Import Scrivener project…</Trans></strong>
        <p><Trans>Drop a .zip or .scriv folder here.</Trans></p>
        <p><Trans>On a Mac: Control-click the project → Compress, then drop the .zip here</Trans></p>
        <button type="button" className="button is-quiet" onClick={() => inputs.current['scrivenerZip']?.click()}>
          <Trans>Choose Scrivener zip…</Trans>
        </button>
        <button type="button" className="button is-quiet" onClick={() => pickFolder('scrivenerFolder', handlers.pickScrivenerFolder)}>
          <Trans>Choose Scrivener folder…</Trans>
        </button>
      </section>

      {files.map((file) => (
        <input
          key={file.key}
          ref={(element) => {
            inputs.current[file.key] = element;
          }}
          type="file"
          hidden
          accept={file.accept}
          multiple={file.directory === true || file.multiple === true ? true : undefined}
          aria-label={file.label}
          data-testid={file.testId}
          // A package folder is picked whole; the browser lists its files with their paths (webkitRelativePath).
          {...(file.directory === true ? { webkitdirectory: '' } : {})}
          onChange={(event) => {
            // Snapshot the files before clearing the input: a FileList is live, so resetting value empties it.
            const input = event.currentTarget;
            const picked = input.files === null ? [] : [...input.files];
            input.value = '';
            file.pick(picked);
          }}
        />
      ))}
    </div>
  );
}
