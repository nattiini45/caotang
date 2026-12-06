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
import type { DropEntryLike, manuscriptImportOpeners } from './manuscript-import-open.js';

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

  const openers = (): Promise<ReturnType<typeof manuscriptImportOpeners>> =>
    import('./manuscript-import-open.js').then(({ manuscriptImportOpeners }) => manuscriptImportOpeners({ report, scriptBridge }));
  const later =
    <A extends unknown[]>(pick: (opened: ReturnType<typeof manuscriptImportOpeners>) => (...args: A) => Promise<void>) =>
    async (...args: A): Promise<void> => pick(await openers())(...args);
  const openText = later((opened) => opened.openText);
  const openRtf = later((opened) => opened.openRtf);
  const openCaptions = later((opened) => opened.openCaptions);
  const openRtfd = later((opened) => opened.openRtfd);
  const openHtml = later((opened) => opened.openHtml);
  const openEpub = later((opened) => opened.openEpub);
  const openKanka = later((opened) => opened.openKanka);
  const openDocx = later((opened) => opened.openDocx);
  const openOdt = later((opened) => opened.openOdt);
  const openTable = later((opened) => opened.openTable);
  const openYw7 = later((opened) => opened.openYw7);
  const openPlottr = later((opened) => opened.openPlottr);
  const openScapple = later((opened) => opened.openScapple);
  const openNovelWriterZip = later((opened) => opened.openNovelWriterZip);
  const openNovelWriterFolder = later((opened) => opened.openNovelWriterFolder);
  const pickNovelWriterFolder = async (): Promise<void> => {
    if (!folderAccessSupported()) {
      novelWriterFolder.current?.click();
      return;
    }
    await later((opened) => opened.pickNovelWriterFolder)();
  };
  const openNovelCrafterZip = later((opened) => opened.openNovelCrafterZip);
  const openNovelCrafterFolder = later((opened) => opened.openNovelCrafterFolder);
  const pickNovelCrafterFolder = async (): Promise<void> => {
    if (!folderAccessSupported()) {
      novelcrafterFolder.current?.click();
      return;
    }
    await later((opened) => opened.pickNovelCrafterFolder)();
  };
  const openMarkdown = later((opened) => opened.openMarkdown);
  const openMarkdownFolder = later((opened) => opened.openMarkdownFolder);
  const pickMarkdownFolder = async (): Promise<void> => {
    if (!folderAccessSupported()) {
      markdownFolder.current?.click();
      return;
    }
    await later((opened) => opened.pickMarkdownFolder)();
  };
  const openObsidianZip = later((opened) => opened.openObsidianZip);
  const openObsidianFolder = later((opened) => opened.openObsidianFolder);
  const pickObsidianFolder = async (): Promise<void> => {
    if (!folderAccessSupported()) {
      obsidianFolder.current?.click();
      return;
    }
    await later((opened) => opened.pickObsidianFolder)();
  };
  const openTextPack = later((opened) => opened.openTextPack);
  const openTextBundleFolder = later((opened) => opened.openTextBundleFolder);
  const pickTextBundleFolder = async (): Promise<void> => {
    if (!folderAccessSupported()) {
      textbundleFolder.current?.click();
      return;
    }
    await later((opened) => opened.pickTextBundleFolder)();
  };
  const openScrivenerZip = later((opened) => opened.openScrivenerZip);
  const openScrivenerFolder = later((opened) => opened.openScrivenerFolder);
  const pickScrivenerFolder = async (): Promise<void> => {
    if (!folderAccessSupported()) {
      scrivenerFolder.current?.click();
      return;
    }
    await later((opened) => opened.pickScrivenerFolder)();
  };
  const dropScrivener = async (event: DragEvent<HTMLElement>): Promise<void> => {
    event.preventDefault();
    const items = [...event.dataTransfer.items];
    const entries = items.flatMap((item) => {
      const raw = (item as unknown as { webkitGetAsEntry?: () => unknown }).webkitGetAsEntry?.();
      const entry = raw as DropEntryLike | null | undefined;
      return entry === null || entry === undefined ? [] : [entry];
    });
    await later((opened) => opened.dropScrivener)(entries, event.dataTransfer.files[0]);
  };
  const openAo3 = later((opened) => opened.openAo3);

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
