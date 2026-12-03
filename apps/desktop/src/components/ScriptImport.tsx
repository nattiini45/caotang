/**
 * The import actions for a whole script, a whole Ink story and a Twee story (screenplay.md §2.2, dialogue-narrative.md §4). Fountain
 * and FDX open in the shared import preview and commit as one `binder.importTree`; Ink and Twee still write the containers their
 * planners make through `dialogue.importInk`. Every file is read locally, its reader is loaded on first use, nothing is written until
 * the writer confirms it, and instruction-like passages are named in the preview or on the status line while the text is kept as it is
 * (issue #54).
 */

import { createContext, useRef, useState, type ReactNode } from 'react';
import { plural, t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { isolate } from '@caotang/i18n';

import type { ImportedContainer, TwineStoryImport } from '@caotang/dialogue';
import { importScanSentence, scanImport } from '@caotang/harness';

import { explain } from './actions.js';
import { requestInkCompiler } from '../app/ink-compiler.js';
import { openImportPreview } from '../import-preview/requests.js';
import type { ProjectSession } from '../app/session.js';
import { importLineIdsSentence } from '../media/ink-model.js';
import { More, useReport, useSession } from './shared.js';

/** The FDX and Twee parsers and the Ink planner, fetched when a file is chosen (script-import-readers.ts). */
const loadReaders = () => import('../app/script-import-readers.js');

/* lingui-set comment="Interpolated values: choices, count, entries, file, name, scenes, sections, stripped" */

export interface ScriptImportBridge {
  /** Hand a decoded Fountain body to the shared screenplay preview, as one writer-confirmed file choice. */
  readonly importFountain: (fileName: string, text: string) => void;
}

/** The script importer a manuscript-format import may route to (a Fountain-only TextBundle, #282). */
export const ScriptImportBridgeContext = createContext<ScriptImportBridge | null>(null);

/** The status line's sentence about a file's instruction-like passages, or nothing when the scan finds none. */
function scanSentenceOf(fileName: string, text: string): string[] {
  const sentence = importScanSentence(fileName, scanImport([{ where: 'file', text }]));
  return sentence === undefined ? [] : [sentence];
}

/**
 * `children` are the binder's other import actions (ManuscriptImport.tsx). In Modern every import sits in one **Import…** disclosure
 * (#360); the dialogs an import opens stay outside it, so a closed disclosure never hides a question the import is asking.
 */
export function ScriptImportActions({ session, children }: { session: ProjectSession; children?: ReactNode }): ReactNode {
  useSession(session);
  const report = useReport();
  /**
   * The readers, once, with a failure the writer can act on. A chunk that cannot be fetched (an open tab older than the deploy that
   * renamed it, or a dropped connection) rejects here, and an import that has already picked its file would otherwise do nothing at
   * all: the status line says so and the import stops. The other on-use readers in this file are caught the same way.
   */
  const withReaders = async (): Promise<Awaited<ReturnType<typeof loadReaders>> | null> => {
    try {
      return await loadReaders();
    } catch {
      report({ text: t`The import readers could not be loaded. Reload the page and try again.`, tone: 'error' });
      return null;
    }
  };
  const scriptFile = useRef<HTMLInputElement>(null);
  const inkFile = useRef<HTMLInputElement>(null);
  const tweeFile = useRef<HTMLInputElement>(null);
  const inklewriterFile = useRef<HTMLInputElement>(null);
  const highlandFile = useRef<HTMLInputElement>(null);
  const [addIds, setAddIds] = useState(false);
  const importScript = async (file: File): Promise<void> => {
    const format = /\.fdx$/i.test(file.name) ? 'fdx' as const : 'fountain' as const;
    try {
      const { screenplayPreviewSource, screenplaySizeRefusal } = await import('../import-preview/screenplay-source.js');
      const refusal = screenplaySizeRefusal(file.name, file.size, format);
      if (refusal !== undefined) {
        report({ text: refusal, tone: 'error' });
        return;
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      openImportPreview({ source: screenplayPreviewSource(file.name, bytes, format) });
    } catch {
      report({ text: t`${{ file: isolate(file.name) }} could not be read as a screenplay.`, tone: 'error' });
    }
  };

  const importHighland = async (file: File): Promise<void> => {
    try {
      const { highlandPreviewSource, highlandSizeRefusal } = await import('../import-preview/highland-source.js');
      const refusal = highlandSizeRefusal(file.name, file.size);
      if (refusal !== undefined) {
        report({ text: refusal, tone: 'error' });
        return;
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      openImportPreview({ source: highlandPreviewSource(file.name, bytes) });
    } catch {
      report({ text: t`${{ file: isolate(file.name) }} could not be read as a Highland script.`, tone: 'error' });
    }
  };

  const importInk = async (file: File): Promise<void> => {
    const text = await file.text();
    // The imported containers are read with the Ink compiler, so it loads before they are made (ink-compiler.ts).
    await requestInkCompiler();
    const readers = await withReaders();
    if (readers === null) return;
    const plan = readers.planInkImport(text);
    if (plan.containers.length === 0) {
      report({ text: t`${{ file: isolate(file.name) }} has no knot to import. An Ink story makes one container for each knot.`, tone: 'error' });
      return;
    }
    // The ids are minted here, before the one dispatch, so one undo takes the containers and their ids together (dialogue-narrative.md A3).
    const minted = addIds ? readers.mintImportIds(plan.containers, { compiles: (body) => readers.compileInk(body).ok }) : null;
    const outcome = session.dispatch('dialogue.importInk', {
      containers: (minted?.containers ?? plan.containers).map((container) => ({ title: container.title, body: container.body })),
    });
    if (!outcome.ok) {
      report({ text: explain(outcome.error), tone: 'error' });
      return;
    }
    const containers = plan.containers.length;
    const made = t`Imported ${plural(containers, { one: '# dialogue container', other: '# dialogue containers' })} from ${{ file: isolate(file.name) }}.`;
    // The text above the first knot is the story's entry, and the planner keeps it out of the containers (import-ink.ts): say so.
    const above = plan.preamble.split('\n').filter((line) => line.trim() !== '').length;
    const left =
      above === 0
        ? []
        : [
            above === 1
              ? t`${{ count: above }} line above the first knot was not imported. Copy it by hand if you need it.`
              : t`${{ count: above }} lines above the first knot were not imported. Copy them by hand if you need them.`,
          ];
    const ids = minted === null ? [] : [importLineIdsSentence(minted)];
    report({ text: [made, ...plan.notes, ...left, ...ids, ...scanSentenceOf(file.name, text)].join(' '), tone: 'info' });
  };

  const writeTwee = async (fileName: string, story: TwineStoryImport, targetSession: ProjectSession = session): Promise<{ readonly ok: true; readonly message?: string } | { readonly ok: false; readonly message: string }> => {
    const container = story.plan.container;
    if (container === null) return { ok: false, message: t`${{ file: isolate(fileName) }} has no passage to import.` };
    await requestInkCompiler();
    const colouredTag = Object.keys(story.tagColors).find((tag) => [...tag].length <= 64);
    const outcome = targetSession.dispatch('dialogue.importInk', {
      containers: [
        {
          title: container.title,
          body: container.body,
          ...(story.tags.length > 0 ? { keywords: [...story.tags] } : {}),
          ...(colouredTag === undefined ? {} : { label: colouredTag, labelColor: story.tagColors[colouredTag] }),
        },
      ],
    });
    if (!outcome.ok) return { ok: false, message: explain(outcome.error) };
    const made = story.plan.report;
    const stripped = made.strippedMacros;
    const passages = made.passages;
    const choices = made.choices;
    const text = t`Imported ${{ file: isolate(fileName) }} as one dialogue container: ${plural(passages, { one: '# knot', other: '# knots' })}, ${plural(choices, { one: '# choice', other: '# choices' })}, ${plural(stripped, { one: '# logic block', other: '# logic blocks' })} stripped.`;
    return { ok: true, message: text };
  };

  const openTwee = async (file: File): Promise<void> => {
    try {
      const [{ tweePreviewSource }, { TWINE_LIMITS }] = await Promise.all([import('../import-preview/twee-source.js'), import('@caotang/dialogue')]);
      if (file.size > TWINE_LIMITS.inputChars) throw new Error(t`The file is ${{ count: file.size }} bytes; the limit is ${{ limit: TWINE_LIMITS.inputChars }}.`);
      const bytes = new Uint8Array(await file.arrayBuffer());
      openImportPreview({ source: tweePreviewSource({ fileName: file.name, bytes, write: (story, target) => writeTwee(file.name, story, target) }) });
    } catch (failure) {
      report({ text: t`${{ file: isolate(file.name) }} could not be read: ${{ problem: failure instanceof Error ? failure.message : String(failure) }}`, tone: 'error' });
    }
  };

  // Inklewriter (issue #286): the JSON is converted to Ink in the preview's Worker, and the shared preview shows the containers
  // and what the import does not keep before anything is written. The line-ids option is the preview's own, not the switch above.
  const writeInklewriter = async (
    fileName: string,
    imported: readonly ImportedContainer[],
    addIds: boolean,
    targetSession: ProjectSession = session,
  ): Promise<{ readonly ok: true; readonly message?: string } | { readonly ok: false; readonly message: string }> => {
    await requestInkCompiler();
    const readers = await withReaders();
    if (readers === null) return { ok: false, message: t`The import readers could not be loaded. Reload the page and try again.` };
    const minted = addIds ? readers.mintImportIds(imported, { compiles: (body) => readers.compileInk(body).ok }) : null;
    const outcome = targetSession.dispatch('dialogue.importInk', {
      containers: (minted?.containers ?? imported).map((container) => ({ title: container.title, body: container.body })),
    });
    if (!outcome.ok) return { ok: false, message: explain(outcome.error) };
    const containers = imported.length;
    const made = t`Imported ${plural(containers, { one: '# dialogue container', other: '# dialogue containers' })} from ${{ file: isolate(fileName) }}.`;
    const ids = minted === null ? [] : [importLineIdsSentence(minted)];
    return { ok: true, message: [made, ...ids].join(' ') };
  };

  const openInklewriter = async (file: File): Promise<void> => {
    try {
      const { inklewriterPreviewSource } = await import('../import-preview/inklewriter-source.js');
      const bytes = new Uint8Array(await file.arrayBuffer());
      openImportPreview({
        source: inklewriterPreviewSource({ fileName: file.name, bytes, write: (containers, addIds, target) => writeInklewriter(file.name, containers, addIds, target) }),
      });
    } catch (failure) {
      report({ text: t`${{ file: isolate(file.name) }} could not be read: ${{ problem: failure instanceof Error ? failure.message : String(failure) }}`, tone: 'error' });
    }
  };

  const bridge: ScriptImportBridge = {
    importFountain: (fileName, text) => {
      const bytes = new TextEncoder().encode(text);
      void import('../import-preview/screenplay-source.js').then(({ screenplayPreviewSource }) => {
        openImportPreview({ source: screenplayPreviewSource(fileName, bytes, 'fountain') });
      }).catch(() => report({ text: t`${{ file: isolate(fileName) }} could not be read as a screenplay.`, tone: 'error' }));
    },
  };

  return (
    <ScriptImportBridgeContext.Provider value={bridge}>
      <More summary={t`Import…`} className="binder-import">
        <div className="k-more-body">
          {children}
          <div className="script-import" role="group" aria-label={t`Import a script, an Ink story, a Twee story or a Highland script`}>
            <button type="button" className="button is-quiet" onClick={() => scriptFile.current?.click()}>
              <Trans>Import script</Trans>
            </button>
            <button type="button" className="button is-quiet" onClick={() => inkFile.current?.click()}>
              <Trans>Import Ink</Trans>
            </button>
            <button type="button" className="button is-quiet" onClick={() => tweeFile.current?.click()}>
              <Trans>Import Twee</Trans>
            </button>
            <button type="button" className="button is-quiet" onClick={() => inklewriterFile.current?.click()}>
              <Trans>Import Inklewriter</Trans>
            </button>
            <button type="button" className="button is-quiet" onClick={() => highlandFile.current?.click()}>
              <Trans>Import Highland</Trans>
            </button>
            <label className="script-import-ids">
              <input type="checkbox" role="switch" className="k-switch" checked={addIds} onChange={(event) => setAddIds(event.currentTarget.checked)} />
              <Trans>Add line ids to the imported containers (one time)</Trans>
            </label>
            <input
              ref={scriptFile}
              type="file"
              hidden
              accept=".fountain,.fdx"
              aria-label={t`Script file`}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                if (file !== undefined) void importScript(file);
              }}
            />
            <input
              ref={inkFile}
              type="file"
              hidden
              accept=".ink"
              aria-label={t`Ink file`}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                if (file !== undefined) void importInk(file);
              }}
            />
            <input
              ref={tweeFile}
              type="file"
              hidden
              accept=".twee,.tw,.html,.htm"
              aria-label={t`Twee file`}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                if (file !== undefined) void openTwee(file);
              }}
            />
            <input
              ref={inklewriterFile}
              type="file"
              hidden
              accept=".json,application/json"
              aria-label={t`Inklewriter story file`}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                if (file !== undefined) void openInklewriter(file);
              }}
            />
            <input
              ref={highlandFile}
              type="file"
              hidden
              accept=".highland"
              aria-label={t`Highland script file`}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                if (file !== undefined) void importHighland(file);
              }}
            />
          </div>
        </div>
      </More>
    </ScriptImportBridgeContext.Provider>
  );
}
