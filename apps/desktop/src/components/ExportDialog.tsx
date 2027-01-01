/**
 * The export dialog — exporter.md §2 and §5, in a writer's terms: a recipe, a format, a scope, a compile.
 *
 * The compile is `export.compile` (the whole manuscript) or `export.compileSelection` (the item the binder has selected),
 * dispatched through the bus, so it is in the activity log, its undo removes the file (exporter.md §5), and it is one row of
 * the compile log. A recipe supplies the options a compile reads: the title page, the contents, the author, the character limit
 * for the dialogue table, and the scene numbers and continuation marks for the screenplay PDF. Those controls are saved to the recipe (`recipe.save`), so a change is undoable like any other, and
 * the compile names the recipe, for the whole manuscript or for the one item.
 *
 * Every format the exporter ships is offered, the book formats first and the media formats after. A compile that writes more
 * than one file (a prompt pack, or a story per container) is downloaded as one zip; a single file downloads as itself.
 */

import { isolate } from '@caotang/i18n';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import {
  DEFAULT_TEMPLATE_ID,
  EXPORT_MIME,
  recipesOf,
  type ExportCommandDigest,
  type ExportFormat,
  type ExportPreviewRequest,
} from '@caotang/exporter';

import { saveExportFile } from '../app/native-save.js';
import { exportCompileMachine, exportReadinessMachine, type CompileEvent, type CompileState } from '../app/export-dialog-model.js';
import { pictureControlsShownFor } from '../app/export-picture-options.js';
import { comicBookOf } from '../media/comic-model.js';
import { narrowExportAllowed, narrowExportFormat } from '../app/narrow-model.js';
import { useProjectHall } from '../app/hall-model.js';
import { recipeChoicesOf } from '../app/recipe-choices.js';
import type { ProjectSession } from '../app/session.js';
import { compileManuscript, compileSelection, explain, saveRecipe } from './actions.js';
import { ExportPreviewPanel, type PreviewState } from './ExportPreviewPanel.js';
import { useNarrow } from './narrow.js';
import { useReport, useSession, type StatusMessage } from './shared.js';
import { Modal, useModalDialog } from './modal.js';
import { accessibleText } from '../i18n/accessible-text.js';
import { comicPanelCountOf, exportedSentence, fileName, zipFiles, zipStem } from './export/compile-helpers.js';
import { FormatPicker } from './export/format-picker.js';
import { formatGroups, formatLabelOf } from './export/format-groups.js';
import { recipeOptionsOf, shownOptionsOf, vendorOf, type ShownOptions } from './export/recipe-options.js';
import { RecipeSettings } from './export/recipe-settings.js';


/* lingui-set comment="The export dialog. Interpolated values: name, title and file are the writer's own names; reason is a failure message; format is a file format name; counts are numbers grouped for the formatter locale." */
/** What the dialog compiles when the selection is a single item: its id and its title, for the scope's label. */
export { exportDialogCatalogueReady } from './export-dialog-catalogue.js';

export interface ExportSelection {
  readonly id: string;
  readonly title: string;
}

export function ExportDialog({
  session,
  selection,
  onClose,
}: {
  session: ProjectSession;
  selection: ExportSelection | null;
  onClose: () => void;
}): ReactNode {
  useLingui();
  const report = useReport();
  const dialog = useRef<HTMLDialogElement>(null);
  const recipes = recipeChoicesOf(recipesOf(session.state));
  const [recipeName, setRecipeName] = useState<string | null>(recipes[0]?.name ?? null);
  const recipe = recipes.find((candidate) => candidate.name === recipeName);
  const [chosenFormat, setFormat] = useState<ExportFormat>(recipe?.format ?? 'docx');
  // A narrow window compiles Markdown and plain text; the rest say "Open on desktop" (ui-modules §1). Derived, so a rotation to a wide
  // window gives the writer's own choice back.
  const narrow = useNarrow();
  const format = narrow ? narrowExportFormat(chosenFormat) : chosenFormat;
  // The vendor template a prompt pack is written for. Empty until chosen, and a compile of the pack without one is refused.
  const [vendor, setVendor] = useState(vendorOf(recipe));
  // A prompt-pack recipe's templateId is its vendor, so a prose layout chosen while such a recipe is selected is kept
  // here temporarily: it serves prose preview, compile and Save As without overwriting the saved vendor.
  const [layoutOverride, setLayoutOverride] = useState<string | null>(null);
  // The whole manuscript unless the writer chooses a part: a selection is a choice to make, not a default.
  const [scope, setScope] = useState<'manuscript' | 'selection'>('manuscript');
  const [newName, setNewName] = useState('');
  const [compileState, setCompileState] = useState<CompileState>({ kind: 'idle' });
  const compileRef = useRef(compileState);
  const moveCompile = (event: CompileEvent): void => {
    compileRef.current = exportCompileMachine.step(compileRef.current, event);
    setCompileState(compileRef.current);
  };
  const busy = compileState.kind === 'running';
  // What the dialog says about its own work: a refusal, a failed save, or a recipe saved. It is shown inside the dialog, beside Compile,
  // because the status line sits under the dialog and the writer is reading the dialog. A finished compile is said on the status line.
  const [notice, storeNotice] = useState<(StatusMessage & { readonly hookRequest?: string }) | null>(null);
  const setNotice = (next: (StatusMessage & { readonly hookRequest?: string }) | null): void => {
    if (compileRef.current.kind !== 'running') moveCompile({ type: 'reset' });
    storeNotice(next);
  };
  const shown = shownOptionsOf(recipe);
  const packRecipe = recipe !== undefined && recipe.format === 'promptpack';
  const recipeLayout = packRecipe ? DEFAULT_TEMPLATE_ID : recipe?.templateId ?? DEFAULT_TEMPLATE_ID;
  // The layout template (exporter.md §2, Export templates): default when the recipe names none, as the seeded Manuscript
  // recipe does; a prompt-pack recipe's templateId is its vendor, never its prose layout.
  const layoutTemplateId = layoutOverride ?? recipeLayout;
  // A comic compile takes one book, so the format is offered while a comic or one of its pages is the selected item.
  const comicSelected = selection !== null && comicBookOf(session.state.manifest.tree, selection.id) !== undefined;
  // What the compile and the Preview both ask for, so the Preview is of the compile that Compile makes. A part compiles with the recipe's
  // options too. The pack's vendor is sent on the command, never read from the recipe: a recipe's templateId may be a layout template.
  // With none chosen the recipe is left off too, so the refusal is the bus's one about the vendor and not about the layout id.
  const partId = scope === 'selection' && selection !== null ? selection.id : null;
  const pack = format === 'promptpack';
  const bookFormat = format === 'md' || format === 'txt' || format === 'docx' || format === 'epub' || format === 'prose-pdf';
  // The pack's vendor, the chosen prose layout on a prose book format, or nothing for the other formats.
  const templateId = pack ? (vendor !== '' ? vendor : undefined) : bookFormat ? layoutTemplateId : undefined;
  const recipeFor = pack && vendor === '' ? undefined : recipe?.name;
  const requestKey = JSON.stringify({ format, scope, selection: selection?.id, recipe, vendor, templateId });
  const activeNotice = compileState.kind === 'failed' ? { ...compileState.failure, tone: 'error' as const } : notice;
  const currentNotice = activeNotice?.hookRequest === undefined || activeNotice.hookRequest === requestKey ? activeNotice : null;

  // The Preview waits for the same readiness a compile does (the Ink compiler, the image listing), so a media format's gates are the compile's.
  const [readiness, moveReadiness] = useReducer(exportReadinessMachine.step, { kind: 'waiting', request: 0 });
  const readinessRequest = useRef(0);
  const live = useRef(true);
  const ensureReady = useCallback(async (): Promise<void> => {
    const request = ++readinessRequest.current;
    moveReadiness({ type: 'check', request });
    try {
      await session.exportsReady();
      if (live.current) moveReadiness({ type: 'ready', request });
    } catch (error) {
      if (live.current) moveReadiness({ type: 'failed', request, message: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  }, [session]);
  useEffect(() => {
    live.current = true;
    void ensureReady().catch(() => {});
    return () => {
      live.current = false;
    };
  }, [ensureReady]);
  // A recipe saved, a format, scope or vendor chosen, or any change to the project, makes another Draft. Making one is a read of the project.
  const version = useSession(session);
  const preview = useMemo((): PreviewState => {
    // The project is the session's, read in place, so the Draft is made again whenever the session has committed something.
    void version;
    if (readiness.kind === 'failed') return { kind: 'failed', message: readiness.message };
    if (readiness.kind === 'waiting') return { kind: 'waiting' };
    if (pack && vendor === '') return { kind: 'needs-vendor' };
    try {
      return {
        kind: 'ready',
        preview: session.previewExport({
          selection: partId === null ? { kind: 'manuscript' } : { kind: 'nodes', includeRootIds: [partId] },
          format,
          ...(recipeFor === undefined ? {} : { recipeName: recipeFor }),
          ...(templateId === undefined ? {} : { templateId }),
        }),
      };
    } catch (error) {
      return { kind: 'failed', message: error instanceof Error ? error.message : String(error) };
    }
  }, [session, readiness, version, format, pack, vendor, recipeFor, templateId, partId]);
  // The same request, for the Proof, which is made in its own view (ExportProofView) when the writer asks for it.
  const proofRequest: ExportPreviewRequest = {
    selection: partId === null ? { kind: 'manuscript' } : { kind: 'nodes', includeRootIds: [partId] },
    format,
    ...(recipeFor === undefined ? {} : { recipeName: recipeFor }),
    ...(templateId === undefined ? {} : { templateId }),
  };

  useModalDialog(dialog);

  /** The writer picked a recipe: its format and vendor come with it, and a notice about the last compile goes. */
  const pickRecipe = (picked: string): void => {
    const next = recipes.find((candidate) => candidate.name === picked);
    setRecipeName(picked);
    setLayoutOverride(null);
    if (next !== undefined) {
      setFormat(next.format);
      setVendor(vendorOf(next));
    }
    // A refusal was about the compile as it was set; another recipe is another compile.
    setNotice(null);
  };

  /** The writer picked a format: a comic format takes the selection as its scope, and a notice about the last compile goes. */
  const chooseFormat = (next: ExportFormat): void => {
    setFormat(next);
    // The comic formats are the selected book's, never the whole manuscript's.
    if ((next === 'comic-pdf' || next === 'cbz' || next === 'comic-epub') && selection !== null) setScope('selection');
    setNotice(null);
  };

  /** The writer picked the prompt pack's vendor template; a notice about the last compile goes. */
  const pickVendor = (next: string): void => {
    setVendor(next);
    setNotice(null);
  };

  /** Saves the recipe's options (`recipe.save`), keeping its selection and format. A refusal is said in the dialog. */
  const saveOptions = (next: ShownOptions): void => {
    if (recipe === undefined) return;
    const outcome = saveRecipe(session, {
      name: recipe.name,
      includeRootIds: [...recipe.includeRootIds],
      format: recipe.format,
      ...(recipe.templateId === undefined ? {} : { templateId: recipe.templateId }),
      options: recipeOptionsOf(next),
    });
    if (outcome.ok) setNotice(null);
    else setNotice({ text: explain(outcome.error), tone: 'error' });
  };

  /** Saves the recipe's layout template (`recipe.save`), keeping its selection, format and options. A refusal is said in the dialog. */
  const saveTemplate = (templateId: string): void => {
    // A prompt-pack recipe's templateId is its vendor: a prose layout chosen for it is a temporary choice, never saved over it.
    if (packRecipe) {
      setLayoutOverride(templateId);
      setNotice(null);
      return;
    }
    if (recipe === undefined) return;
    const outcome = saveRecipe(session, {
      name: recipe.name,
      includeRootIds: [...recipe.includeRootIds],
      format: recipe.format,
      templateId,
      options: recipeOptionsOf(shown),
    });
    if (outcome.ok) setNotice(null);
    else setNotice({ text: explain(outcome.error), tone: 'error' });
  };

  /** Saves the current settings as a new recipe, and selects it. */
  const saveAsNew = (): void => {
    const name = newName.trim();
    if (name === '') {
      setNotice({ text: t`Name the recipe first.`, tone: 'error' });
      return;
    }
    if (format === 'promptpack' && vendor === '') {
      setNotice({ text: t`Choose a vendor template first: a prompt pack recipe is written for one.`, tone: 'error' });
      return;
    }
    const outcome = saveRecipe(session, {
      name,
      includeRootIds: ['manuscript'],
      format,
      templateId: format === 'promptpack' ? vendor : layoutTemplateId,
      options: recipeOptionsOf(shown),
    });
    if (outcome.ok) {
      setRecipeName(name);
      setLayoutOverride(null);
      setNewName('');
      setNotice({ text: t`Saved the recipe “${{ name: isolate(name) }}”.`, tone: 'info' });
    } else {
      setNotice({ text: explain(outcome.error), tone: 'error' });
    }
  };

  const compile = async (compileAnyway = false): Promise<void> => {
    if (compileRef.current.kind === 'running') return;
    const override = compileAnyway && currentNotice?.hookRequest === requestKey;
    moveCompile({ type: 'start' });
    setNotice(null);
    try {
      await ensureReady();
      if (!live.current) return;
      // A comic compile counts its panels for the status line; the selection is the book or page it compiles.
      const comicPanels = partId !== null ? comicPanelCountOf(session, partId) : undefined;
      const outcome = partId !== null
        ? compileSelection(session, [partId], format, recipeFor, templateId, override)
        : compileManuscript(session, format, recipeFor, templateId, override);
      if (!outcome.ok) {
        // A refusal keeps the dialog open, so the reason is said here, next to Compile, and not on the status line under the dialog.
        moveCompile({ type: 'failed', failure: { text: explain(outcome.error), ...(outcome.error.details?.['hookBlocked'] === true ? { hookRequest: requestKey } : {}) } });
        return;
      }
      const digest = outcome.value.result as ExportCommandDigest;
      const job = await session.exportJobSettled(digest.jobId);
      if (!live.current) return;
      if (job.state.kind === 'failed') {
        moveCompile({ type: 'failed', failure: { text: t`The ${format} file could not be made: ${{ reason: job.state.failures.map((failure) => failure.message).join('; ') }}` } });
        return;
      }
      if (job.state.kind !== 'written') throw new Error(`Export job ${job.id} has not settled.`);
      const paths = job.state.outputs;
      const files: { name: string; bytes: Uint8Array }[] = [];
      for (const path of paths) {
        const bytes = await session.readExport(path);
        if (!live.current) return;
        if (bytes === null) {
          moveCompile({ type: 'failed', failure: { text: t`The ${format} file was not found after it was made.` } });
          return;
        }
        files.push({ name: fileName(path), bytes });
      }
      // One file goes where the writer chooses: the shell's own Save dialog on the desktop, the browser's download on the web
      // (desktop.md §Native save). Cancelling writes nothing and leaves the dialog open, so the made export is not lost to a
      // click that only meant "not here".
      const [only] = files;
      const target = files.length === 1 && only !== undefined
        ? { bytes: only.bytes, name: only.name, mime: EXPORT_MIME[format] }
        : {
            bytes: await zipFiles(files),
            name: `${zipStem(recipe?.name ?? session.state.manifest.project.name)}.zip`,
            mime: 'application/zip',
          };
      if (!live.current) return;
      const saved = await saveExportFile(target.bytes, target.name, target.mime);
      if (!live.current) return;
      if (saved === 'cancelled') {
        moveCompile({ type: 'reset' });
        setNotice({ text: t`Nothing was saved.`, tone: 'info' });
        return;
      }
      // A file the app cannot hold is refused for good, so it is said beside Compile and never announced as exported
      // (mobile.md §6.2).
      if (saved === 'too-large') {
        moveCompile({ type: 'failed', failure: { text: t`The ${format} file is too large for this app to save, so nothing was written. Compile a smaller part of the manuscript, or choose another format, and try again.` } });
        return;
      }
      // Only a file that was written is announced; every other answer is a failure the writer can act on. A write
      // that failed part-way can leave a file behind, so this one does not promise an empty place.
      if (saved !== 'saved') {
        moveCompile({ type: 'failed', failure: { text: t`Caotang could not write the file you chose. An incomplete file may be left where you chose, so check that place and delete it before compiling again.` } });
        return;
      }
      report({ text: exportedSentence(digest, session.exportsToFolder(), comicPanels), tone: 'info' });
      moveCompile({ type: 'succeeded' });
      onClose();
    } catch (error) {
      if (live.current) moveCompile({ type: 'failed', failure: { text: t`The export could not be made: ${{ reason: error instanceof Error ? error.message : String(error) }}` } });
    }
  };

  // The recipe's options apply to a whole manuscript and to a single item alike, so they are on whenever a recipe is chosen.
  const optionsEnabled = recipe !== undefined;
  // Only the formats that place pictures ask about them; the rest of the picture options keep what the recipe stored.
  const pictureControls = pictureControlsShownFor(format, shown.pictures.pictures);
  const hall = useProjectHall(session.state.manifest.hall?.id, session.state.manifest.project.language ?? 'en');
  const offered = formatGroups(comicSelected, hall?.prominence.compileFormats ?? []);
  const groups = narrow
    ? offered.map((group) => ({ ...group, formats: group.formats.filter((option) => narrowExportAllowed(option.format)) })).filter(
        (group) => group.formats.length > 0,
      )
    : offered;

  const selectionLabel = selection === null ? t`The selected item (select one in the binder)` : t`Only “${{ title: isolate(selection.title) }}”`;
  const close = (): void => {
    if (compileRef.current.kind !== 'running') onClose();
  };
  return (
    <Modal
      ref={dialog}
      className="export-dialog"
      aria-labelledby="export-title"
      data-state={compileState.kind}
      data-preview-state={readiness.kind}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <div className="export-body">
        <h2 id="export-title"><Trans>Export</Trans></h2>

        <FormatPicker
          recipes={recipes}
          recipeName={recipeName}
          onPickRecipe={pickRecipe}
          groups={groups}
          format={format}
          onChooseFormat={chooseFormat}
          narrow={narrow}
          vendor={vendor}
          onPickVendor={pickVendor}
        />

        <fieldset className="export-group">
          <legend className="field-label"><Trans>What to export</Trans></legend>
          <label className="export-option">
            <input
              type="radio"
              name="export-scope"
              value="manuscript"
              checked={scope === 'manuscript'}
              onChange={() => { setScope('manuscript'); setNotice(null); }}
            />
            <span className="export-option-label"><Trans>The whole manuscript</Trans></span>
          </label>
          <label className={`export-option${selection === null ? ' is-disabled' : ''}`}>
            <input
              type="radio"
              name="export-scope"
              value="selection"
              aria-label={accessibleText(selectionLabel)}
              disabled={selection === null}
              checked={scope === 'selection' && selection !== null}
              onChange={() => { setScope('selection'); setNotice(null); }}
            />
            <span className="export-option-label">
              {selectionLabel}
            </span>
          </label>
        </fieldset>

        {/* Modern (#363): the recipe's settings and "Save as recipe" fold under one line, so the Preview is near the formats. */}
        <RecipeSettings
          format={format}
          templateId={layoutTemplateId}
          onSaveTemplate={saveTemplate}
          shown={shown}
          recipeName={recipe?.name}
          disabled={!optionsEnabled}
          pictureControls={pictureControls}
          newName={newName}
          onChangeNewName={setNewName}
          onSaveOptions={saveOptions}
          onInvalid={(text) => setNotice({ text, tone: 'error' })}
          onSaveAsNew={saveAsNew}
        />

        <p className="export-note">
          <Trans>Empty documents are left out and listed in the compile log. Undo removes the file again.</Trans>
        </p>

        <ExportPreviewPanel state={preview} session={session} request={proofRequest} version={version} formatLabel={formatLabelOf(format)} />

        <div className="export-footer">
          {currentNotice === null ? null : (
            <p className={`form-message is-${currentNotice.tone}`} role={currentNotice.tone === 'error' ? 'alert' : 'status'}>
              {currentNotice.text}
            </p>
          )}
          <div className="confirm-actions">
            {currentNotice?.tone === 'error' && currentNotice.hookRequest === requestKey ? (
              <button type="button" className="button" onClick={() => void compile(true)} disabled={busy}>
                <Trans>Compile anyway</Trans>
              </button>
            ) : null}
            <button type="button" className="button" onClick={close} disabled={busy}>
              <Trans>Cancel</Trans>
            </button>
            <button type="button" className="button is-primary" onClick={() => void compile()} disabled={busy}>
              {busy ? t`Compiling…` : t`Compile`}
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
}

