/**
 * The picture board (pictures.md §5): every picture the project holds, as a grid the writer filters, sizes, selects from and imports
 * into. Importing is a Choose, a drop or a paste, each one `asset.importBatch`; every edit after that is an `asset.*` command, so it is
 * undoable and logged. The board's own state (the size, the filters, the selection, the open details) is view state and never saved.
 *
 * The board's pictures are read lazily: a tile far from the screen holds no bytes, so a project with hundreds of pictures does not hold
 * hundreds of object URLs.
 */

import { isolate } from '@caotang/i18n';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';

import type { SweepCandidate } from '@caotang/store';
import { useEffect, useId, useRef, useState, type ChangeEvent, type DragEvent, type ReactNode } from 'react';

import type { ZoomLevel } from '../app/corkboard-model.js';

import type { ProjectSession } from '../app/session.js';

import { ConfirmDialog, EmptyState, useReport, useSession } from '../components/shared.js';
import { ZoomControl } from '../components/ZoomControl.js';

import { useAssetListing } from './hooks.js';
import { BatchBar } from './PictureBatch.js';
import { PictureDetails, UseList } from './PictureDetails.js';
import { FilterBar } from './PictureFilters.js';
import { Enlarged, Tile } from './PictureTile.js';
import { deletePicture } from './picture-actions.js';
import {
  NO_FILTERS,
  PICTURE_ACCEPT,
  bytesText,
  dragKindOf,
  entriesOf,
  filterChoicesOf,
  filterEntries,
  filtersActive,
  importSummary,
  liveSelection,
  meterSentence,
  pixelsText,
  sizeMeterOf,
  toggledSelection,
  type BoardFilters,
  type ImportReport,
  type PictureFocusRequest,
} from './picture-board-model.js';
import { ImportNotice, PASTE_SOURCE, usePictureImporter } from './picture-hooks.js';
import {
  RelinkConfirm,
  RelinkNotice,
  SweepConfirm,
  WorkingCopyConfirm,
  beginSweep,
  confirmRelink,
  confirmSweep,
  confirmWorkingCopies,
  useRelinkPairs,
} from './PictureStorage.js';
import { workingCopyLabel } from './picture-storage-model.js';
import { isPictureFile } from './shot-image-model.js';

import './pictures.css';

/* lingui-set comment="The picture board. Interpolated values: title is a picture's caption or file name, a writer's own text; count and total are numbers." */

/** What a thumbnail size shows, as a phrase for the S, M and L buttons. */
function zoomLabels(): Readonly<Record<ZoomLevel, string>> {
  return {
    S: t`Small thumbnails, pictures only`,
    M: t`Medium thumbnails with the caption`,
    L: t`Large thumbnails with the caption, tags and size`,
  };
}

/** The one modal the board has open: the lightbox, or the confirmation of a delete, a sweep, a re-link or the working copies. */
type BoardDialog =
  | { readonly kind: 'lightbox'; readonly id: string; readonly opener: HTMLElement | null }
  | { readonly kind: 'delete'; readonly id: string }
  | { readonly kind: 'sweep'; readonly files: readonly SweepCandidate[] }
  | { readonly kind: 'relink' }
  | { readonly kind: 'copies'; readonly ids: readonly string[] };

export interface PictureBoardProps {
  readonly session: ProjectSession;
  /** Open the details of one picture, from the Inspector's strip. */
  readonly focus: PictureFocusRequest | null;
  readonly onFocusHandled: () => void;
  /** "Go to it" on a placement: select the binder item and show it. */
  readonly onOpenNode: (nodeId: string) => void;
}

export function PictureBoard({ session, focus, onFocusHandled, onOpenNode }: PictureBoardProps): ReactNode {
  useLingui();
  useSession(session);
  const report = useReport();
  const importer = usePictureImporter(session);
  const version = session.assetsVersion();
  const listing = useAssetListing(session.assets.artifactFs(), version);
  const state = session.state;
  const contentLang = state.manifest.project.language;

  const [zoom, setZoom] = useState<ZoomLevel>('M');
  const [wanted, setFilters] = useState<BoardFilters>(NO_FILTERS);
  const [selection, setSelection] = useState<ReadonlySet<string>>(new Set());
  const [openId, setOpenId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<BoardDialog | null>(null);
  const [last, setLast] = useState<ImportReport | null>(null);
  const [dragging, setDragging] = useState(false);

  const [storageBusy, setStorageBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const root = useRef<HTMLElement | null>(null);
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const ids = useId();

  const present = listing.listing === 'listed' ? new Set(listing.records.keys()) : null;
  const entries = entriesOf(state, present);
  const choices = filterChoicesOf(state, entries);
  // A filter whose choice the project no longer has (the last picture with that tag was untagged) would hide everything with no way
  // to see why, so it reads as not set.
  const stale =
    (wanted.tag !== null && !choices.tags.includes(wanted.tag)) ||
    (wanted.source !== null && !choices.sources.includes(wanted.source)) ||
    (wanted.target === 'project' && !choices.project) ||
    (wanted.target !== null && wanted.target !== 'project' && !choices.targets.some((target) => target.id === wanted.target)) ||
    (wanted.transcribed && !choices.transcriptions) ||
    (wanted.text !== '' && !choices.transcriptions);
  const filters = stale ? NO_FILTERS : wanted;
  const shown = filterEntries(entries, filters);
  const meter = sizeMeterOf(entries);
  const chosen = liveSelection(selection, entries);

  const open = entries.find((entry) => entry.id === openId);

  const renamed = useRelinkPairs(session, version, listing.listing === 'listed' && entries.some((entry) => entry.missing));

  // A request from the Inspector opens that picture's details. The request is taken in render, once per serial, so the board shows the
  // picture on the render the request arrives with.
  const [taken, setTaken] = useState<number | null>(null);
  if (focus !== null && focus.serial !== taken) {
    setTaken(focus.serial);
    setOpenId(focus.assetId);
    setFilters(NO_FILTERS);
  }
  useEffect(() => {
    if (focus === null) return;
    onFocusHandled();
    requestAnimationFrame(() => {
      document.querySelector<HTMLElement>(`[data-picture-tile="${CSS.escape(focus.assetId)}"] .pb-thumb`)?.focus();
    });
  }, [focus, onFocusHandled]);

  const focusTile = (id: string): void => {
    requestAnimationFrame(() => {
      const thumb = document.querySelector<HTMLElement>(`[data-picture-tile="${CSS.escape(id)}"] .pb-thumb`);
      (thumb ?? headingRef.current)?.focus();
    });
  };

  const importFiles = async (files: readonly File[], source?: typeof PASTE_SOURCE): Promise<void> => {
    if (files.length === 0) return;
    const done = await importer.importFiles(files, source === undefined ? {} : { source });
    setLast(done);
    if (done.status === 'imported' && done.assetIds[0] !== undefined) {
      setFilters(NO_FILTERS);
    }
  };

  const onChoose = (event: ChangeEvent<HTMLInputElement>): void => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    void importFiles(files);
  };

  // A paste anywhere in the board, outside a text field, imports the pictures on the clipboard.
  const pasteHandler = useRef<(event: ClipboardEvent) => void>(() => {});
  useEffect(() => {
    pasteHandler.current = (event) => {
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || /^(input|textarea|select)$/i.test(target.tagName))) return;
      const files = Array.from(event.clipboardData?.files ?? []).filter(isPictureFile);
      if (files.length === 0) return;
      event.preventDefault();
      void importFiles(files, PASTE_SOURCE);
    };
  });
  useEffect(() => {
    const listener = (event: ClipboardEvent): void => pasteHandler.current(event);
    window.addEventListener('paste', listener);
    return () => window.removeEventListener('paste', listener);
  }, []);

  const onDragOver = (event: DragEvent<HTMLElement>): void => {
    if (dragKindOf(event.dataTransfer.types) !== 'files') return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setDragging(true);
  };
  const onDragLeave = (event: DragEvent<HTMLElement>): void => {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
    setDragging(false);
  };
  const onDrop = (event: DragEvent<HTMLElement>): void => {
    setDragging(false);
    if (dragKindOf(event.dataTransfer.types) !== 'files') return;
    event.preventDefault();
    void importFiles(Array.from(event.dataTransfer.files));
  };

  const retry = (): void => {
    const again = last?.retry;
    if (again === undefined) return;
    void again().then((done) => {
      setLast(done);
      report(importSummary(done));
    });
  };

  const closeDialog = (): void => setDialog(null);
  const doomed = dialog?.kind === 'delete' ? entries.find((entry) => entry.id === dialog.id) : undefined;

  const confirmDelete = (): void => {
    closeDialog();
    if (dialog?.kind !== 'delete') return;
    const id = dialog.id;
    if (!deletePicture(session, report, id)) return;
    setSelection((now) => {
      const next = new Set(now);
      next.delete(id);
      return next;
    });
    if (openId === id) setOpenId(null);
    requestAnimationFrame(() => headingRef.current?.focus());
  };

  // One storage step at a time: a sweep, a re-link and a working-copy batch each read the listing and write the registry, so two
  // running together would read each other half done.
  const storageStep = async (step: () => Promise<unknown>): Promise<void> => {
    if (storageBusy) return;
    setStorageBusy(true);
    try {
      await step();
    } catch (failure) {
      const reason = failure instanceof Error ? failure.message : String(failure);
      report({ text: t`That did not finish: ${{ reason }}`, tone: 'error' });
    } finally {
      setStorageBusy(false);
    }
  };
  const startSweep = (): void => {
    void storageStep(async () => {
      const files = await beginSweep(session, report);
      if (files !== null) setDialog({ kind: 'sweep', files });
    });
  };
  const runSweep = (): void => {
    closeDialog();
    void storageStep(() => confirmSweep(session, report));
  };
  const runRelink = (): void => {
    const pairs = renamed;
    closeDialog();
    if (pairs === null) return;
    void storageStep(() => confirmRelink(session, report, pairs));
  };
  const runCopies = (): void => {
    closeDialog();
    if (dialog?.kind !== 'copies') return;
    const wanted = dialog.ids;
    void storageStep(async () => {
      if (await confirmWorkingCopies(session, report, wanted)) setSelection(new Set());
    });
  };


  const showFilters = choices.tags.length > 0 || choices.sources.length > 0 || choices.targets.length > 0 || choices.project || choices.transcriptions || entries.some((entry) => entry.orphaned) || entries.length > 1;
  const filtered = filtersActive(filters);

  return (
    <section
      ref={root}
      className={`pb-board${dragging ? ' is-dragging' : ''}`}
      aria-labelledby={`${ids}-title`}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <header className="pb-head">
        <h2 id={`${ids}-title`} ref={headingRef} tabIndex={-1} className="pb-title">
          <Trans>Pictures</Trans>
        </h2>
        <div className="pb-head-actions">
          <input ref={fileInput} type="file" accept={PICTURE_ACCEPT} multiple hidden onChange={onChoose} data-testid="pictures-file-input" />
          <button type="button" className="button" disabled={importer.busy} onClick={() => fileInput.current?.click()}>
            <Trans>Choose pictures…</Trans>
          </button>
          <button type="button" className="button is-quiet" disabled={storageBusy} onClick={startSweep}>
            <Trans>Sweep unused files…</Trans>
          </button>
          <ZoomControl zoom={zoom} onZoom={setZoom} labels={zoomLabels()} ariaLabel={t`Thumbnail size`} />
        </div>
      </header>

      {entries.length > 0 ? (
        <p className="pb-meter" data-testid="pictures-meter">
          {meterSentence(meter)}
        </p>
      ) : null}
      <p className="pb-busy" role="status">
        {importer.busy ? t`Importing…` : ''}
      </p>
      {last === null ? null : <ImportNotice report={last} onDismiss={() => setLast(null)} onRetry={retry} />}
      {renamed === null ? null : <RelinkNotice pairs={renamed} busy={storageBusy} onOffer={() => setDialog({ kind: 'relink' })} />}

      {listing.listing === 'failed' ? (
        <p className="field-note" role="status">
          <Trans>The project’s picture files could not be listed, so a missing file cannot be told from one that is only slow to load.</Trans>
        </p>
      ) : null}

      {entries.length === 0 ? (
        <EmptyState
          title={t`No pictures yet`}
          actions={
            <button type="button" className="button" disabled={importer.busy} onClick={() => fileInput.current?.click()}>
              <Trans>Choose pictures…</Trans>
            </button>
          }
        >
          <p>
            <Trans>Choose PNG, JPEG or WebP pictures, drop them here, or paste them. They stay in this project, on your machine.</Trans>
          </p>
        </EmptyState>
      ) : (
        <>
          {showFilters ? (
            <FilterBar idBase={ids} filters={filters} onChange={setFilters} choices={choices} orphans={entries.some((entry) => entry.orphaned)} lang={contentLang} />
          ) : null}
          <p className="pb-count" role="status">
            {filtered ? t`Showing ${{ shown: shown.length }} of ${{ total: entries.length }} pictures.` : ''}
          </p>

          <BatchBar
            session={session}
            entries={entries}
            chosen={chosen}
            shown={shown}
            storageBusy={storageBusy}
            onSelection={setSelection}
            onWorkingCopies={(ids) => setDialog({ kind: 'copies', ids })}
          />

          <div className={`pb-layout${open === undefined ? '' : ' has-details'}`}>
            <div className="pb-main">
              {shown.length === 0 ? (
                <EmptyState
                  title={t`No picture matches these filters`}
                  actions={
                    <button type="button" className="button" onClick={() => setFilters(NO_FILTERS)}>
                      <Trans>Clear filters</Trans>
                    </button>
                  }
                />
              ) : (
                <ul className={`pb-grid zoom-${zoom}`} aria-label={t`Pictures`}>
                  {shown.map((entry) => (
                    <Tile
                      key={entry.id}
                      session={session}
                      entry={entry}
                      zoom={zoom}
                      version={version}
                      lang={contentLang}
                      selected={chosen.has(entry.id)}
                      open={openId === entry.id}
                      onToggle={() => setSelection(toggledSelection(chosen, entry.id))}
                      onOpen={() => setOpenId(openId === entry.id ? null : entry.id)}
                      onEnlarge={(opener) => setDialog({ kind: 'lightbox', id: entry.id, opener })}
                    />
                  ))}
                </ul>
              )}
              {entries.length > 0 ? (
                <details className="pb-largest">
                  <summary>
                    <Trans>Largest pictures</Trans>
                  </summary>
                  <ol className="pb-largest-list">
                    {meter.largest.map((entry) => (
                      <li key={entry.id}>
                        <button
                          type="button"
                          className="button is-quiet"
                          onClick={() => {
                            setOpenId(entry.id);
                            setFilters(NO_FILTERS);
                            focusTile(entry.id);
                          }}
                        >
                          <span lang={contentLang} dir="auto">
                            {entry.label}
                          </span>
                        </button>
                        <span className="muted">
                          {' '}
                          {bytesText(entry.record.bytes)}
                          {pixelsText(entry.record) === undefined ? '' : `, ${pixelsText(entry.record)}`}
                        </span>
                      </li>
                    ))}
                  </ol>
                </details>
              ) : null}
            </div>
            {open === undefined ? null : (
              <PictureDetails
                key={open.id}
                session={session}
                entry={open}
                onClose={() => {
                  setOpenId(null);
                  focusTile(open.id);
                }}
                onAskDelete={() => setDialog({ kind: 'delete', id: open.id })}
                onEnlarge={(opener) => setDialog({ kind: 'lightbox', id: open.id, opener })}
                onOpenNode={onOpenNode}
              />
            )}
          </div>
        </>
      )}

      <p className="pb-drop-hint" aria-hidden={!dragging}>
        {dragging ? t`Drop to add these pictures to the project.` : ''}
      </p>

      {dialog?.kind === 'lightbox' ? (
        <Enlarged session={session} entry={entries.find((entry) => entry.id === dialog.id)} version={version} opener={dialog.opener} onClose={closeDialog} />
      ) : null}

      <ConfirmDialog
        open={doomed !== undefined}
        title={doomed === undefined ? '' : t`Delete ${{ title: isolate(doomed.label) }}?`}
        confirmLabel={t`Delete picture`}
        onCancel={closeDialog}
        onConfirm={confirmDelete}
      >
        {doomed === undefined ? null : (
          <>
            {doomed.links.length === 0 ? null : (
              <>
                <p>
                  <Trans>Its placements go with it:</Trans>
                </p>
                <UseList state={state} uses={doomed.uses.filter((use) => use.kind === 'link')} lang={contentLang} />
              </>
            )}
            <p>
              <Trans>Undo brings the picture back. Its file stays in the project until it is swept.</Trans>
            </p>
          </>
        )}
      </ConfirmDialog>
      <SweepConfirm candidates={dialog?.kind === 'sweep' ? dialog.files : null} onCancel={closeDialog} onConfirm={runSweep} />
      <RelinkConfirm state={state} pairs={dialog?.kind === 'relink' ? renamed : null} onCancel={closeDialog} onConfirm={runRelink} />
      <WorkingCopyConfirm
        ids={dialog?.kind === 'copies' ? dialog.ids : null}
        confirmLabel={workingCopyLabel(dialog?.kind === 'copies' ? dialog.ids.length : 0)}
        onCancel={closeDialog}
        onConfirm={runCopies}
      />
      {importer.dialog}
    </section>
  );
}
