/**
 * The Sources centre view: the shelf list, PDF import and the page reader. The import itself stays on the command bus; this view only
 * stages the writer's chosen files, dispatches the command and reads back the records the command published.
 */

import { Button } from '@ui-sdk/react/button';
import { Field, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { Listbox, ListboxItem } from '@ui-sdk/react/listbox';
import { plural, t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { SOURCE_LIMITS, type Source } from '@caotang/sources';
import { readSourceFile } from '@caotang/store';

import type { ProjectSession } from '../app/session.js';
import { formatBytes } from '../app/storage.js';
import { openSourcePdf, renderSourcePdfPage, type SourcePdfDocument } from '../source-pdf/render.js';
import { isImeEnter } from '../app/keymap.js';
import { explain } from './actions.js';
import { EmptyState, useReport, useSession } from './shared.js';
import { importedSourceRows, readableProjection, sourceShelfRows } from './source-shelf-model.js';

import './source-shelf.css';

/* lingui-set comment="The Sources shelf and PDF reader. count is a number of sources, pages or annotations." */

type Via = 'file' | 'drop' | 'import';

interface StagedItem {
  readonly stagingId: string;
  readonly fileName: string;
  readonly via: Via;
}

interface LoadedProjection {
  readonly pages?: readonly {
    readonly width: number;
    readonly height: number;
    readonly lines: readonly string[];
    readonly items?: readonly { readonly line: number; readonly text: string; readonly x: number; readonly y: number; readonly w: number; readonly h: number }[];
  }[];
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function countPages(count: number): string {
  return t`${plural(count, { one: '# page', other: '# pages' })}`;
}

function countAnnotations(count: number): string {
  return t`${plural(count, { one: '# annotation', other: '# annotations' })}`;
}

function outcomeText(rows: readonly { readonly outcome: string; readonly scan: boolean }[]): string {
  const imported = rows.filter((row) => row.outcome === 'imported').length;
  const existing = rows.length - imported;
  const scans = rows.filter((row) => row.scan).length;
  const parts: string[] = [];
  if (imported > 0) parts.push(t`${plural(imported, { one: 'Imported # source.', other: 'Imported # sources.' })}`);
  if (existing > 0) parts.push(t`${plural(existing, { one: '# file was already on the shelf.', other: '# files were already on the shelf.' })}`);
  if (scans > 0) parts.push(t`${plural(scans, { one: '# PDF has no selectable text.', other: '# PDFs have no selectable text.' })}`);
  return parts.join(' ');
}

function metadataLine(source: Source): string {
  const parts = [...(source.authors ?? [])];
  if (source.year !== undefined) parts.push(String(source.year));
  return parts.join(' · ');
}

function pageCount(source: Source): number | undefined {
  return source.text?.pages;
}

function projectionPath(source: Source): string | undefined {
  if (source.file === undefined || source.text === undefined) return undefined;
  return source.file.replace(/\.pdf$/u, '.text.json');
}

export interface SourceShelfProps {
  readonly session: ProjectSession;
}

export function SourceShelf({ session }: SourceShelfProps): ReactNode {
  useLingui();
  useSession(session);
  const report = useReport();
  const shelf = session.state.sources;
  const sources = useMemo(() => shelf?.sources ?? [], [shelf]);
  const annotations = useMemo(() => shelf?.annotations ?? [], [shelf]);
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [retryItems, setRetryItems] = useState<readonly StagedItem[] | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const rows = sourceShelfRows(sources, annotations, query);
  const totalBytes = sources.reduce((total, source) => total + (source.bytes ?? 0), 0);
  const selected = sources.find((source) => source.id === selectedId) ?? rows[0]?.source;
  const selectedRow = selected === undefined ? undefined : rows.find((row) => row.source.id === selected.id);

  const finishImport = useCallback(async (items: readonly StagedItem[]): Promise<void> => {
    const outcome = await session.importStagedSources(items);
    if (!outcome.ok) {
      setRetryItems(items);
      report({ text: explain(outcome.error), tone: 'error' });
      return;
    }
    setRetryItems(null);
    const imported = importedSourceRows(outcome.value.result);
    if (imported[0] !== undefined) setSelectedId(imported[0].sourceId);
    report({ text: outcomeText(imported), tone: 'info' });
  }, [report, session]);

  const importFiles = useCallback(async (files: readonly File[], via: Via): Promise<void> => {
    if (files.length === 0 || busy !== null) return;
    if (files.length > SOURCE_LIMITS.importBatchFiles || files.some((file) => file.size > SOURCE_LIMITS.originalBytes || (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf'))) {
      report({ text: t`Choose PDF files, up to 20 at once and 32 MB each.`, tone: 'error' });
      return;
    }
    const staged: StagedItem[] = [];
    setBusy(files[0]?.name ?? null);
    try {
      for (const file of files) {
        setBusy(file.name);
        const bytes = new Uint8Array(await file.arrayBuffer());
        staged.push({ stagingId: await session.stageSourcePdf(bytes), fileName: file.name, via });
      }
      await finishImport(staged);
    } catch (error) {
      session.discardStagedSources(staged.map((item) => item.stagingId));
      report({ text: errorText(error), tone: 'error' });
    } finally {
      setBusy(null);
    }
  }, [busy, finishImport, report, session]);

  const discardRetry = (): void => {
    if (retryItems !== null) session.discardStagedSources(retryItems.map((item) => item.stagingId));
    setRetryItems(null);
  };

  const importControl = (
    <div
      className="source-dropzone"
      data-testid="sources-file-input"
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault();
        void importFiles([...event.dataTransfer.files], 'drop');
      }}
    >
      <input
        ref={fileInput}
        type="file"
        multiple
        accept=".pdf,application/pdf"
        hidden
        onChange={(event) => {
          const files = [...(event.currentTarget.files ?? [])];
          event.currentTarget.value = '';
          void importFiles(files, 'file');
        }}
      />
      <Trans>Drop a PDF here, or choose <Button onClick={() => fileInput.current?.click()}>Import a PDF</Button>.</Trans>
    </div>
  );

  return (
    <section className="source-shelf-view" aria-label={t`Sources`}>
      <header className="source-shelf-head">
        <div>
          <h2><Trans>Sources</Trans></h2>
          <p><Trans>Original PDFs stay byte-for-byte on this machine. Nothing is uploaded.</Trans></p>
        </div>
        <span>{t`about ${{ size: formatBytes(totalBytes) }}`}</span>
        {busy === null ? null : <span role="status">{t`Reading ${{ file: busy }}…`}</span>}
      </header>
      <div className="source-shelf-body">
        <aside className="source-list-pane">
          {importControl}
          {retryItems === null ? null : (
            <div className="source-retry" role="status">
              <p><Trans>The import did not finish. The PDFs are still ready to try again.</Trans></p>
              <Button onClick={() => void finishImport(retryItems)} pendingAnnouncement={t`Importing`}><Trans>Try again</Trans></Button>
              <Button onClick={discardRetry}><Trans>Discard</Trans></Button>
            </div>
          )}
          <Field className="source-search">
            <FieldLabel><Trans>Search sources</Trans></FieldLabel>
            <Input value={query} onChange={(event) => setQuery(event.currentTarget.value)} />
          </Field>
          {rows.length === 0 ? (
            sources.length === 0 ? (
              <EmptyState title={t`Nothing on the shelf yet.`}>
                <Trans>Import a PDF to keep its original file beside your project.</Trans>
              </EmptyState>
            ) : (
              <EmptyState title={t`No sources match.`}>
                <Trans>Try another title, author, year or tag.</Trans>
              </EmptyState>
            )
          ) : (
            <Listbox
              aria-label={t`Sources`}
              activation="automatic"
              value={selected?.id ?? null}
              onValueChange={(value) => setSelectedId(typeof value === 'string' ? value : null)}
              className="source-list"
            >
              {rows.map((row) => (
                <ListboxItem key={row.source.id} value={row.source.id} className="source-row">
                  <span className="source-row-title">{row.source.title}</span>
                  <span className="source-row-meta">{metadataLine(row.source)}</span>
                  <span className="source-row-facts">
                    <span className="source-kind">{row.source.kind}</span>
                    {pageCount(row.source) === undefined ? null : <span>{countPages(pageCount(row.source) ?? 0)}</span>}
                    {row.annotations === 0 ? null : <span>{countAnnotations(row.annotations)}</span>}
                  </span>
                </ListboxItem>
              ))}
            </Listbox>
          )}
        </aside>
        {selected === undefined ? (
          <div className="source-reader-pane source-reader-empty" />
        ) : (
          <SourceReader key={selected.id} session={session} source={selected} annotations={selectedRow?.annotations ?? 0} />
        )}
      </div>
    </section>
  );
}

function SourceReader({ session, source, annotations }: { readonly session: ProjectSession; readonly source: Source; readonly annotations: number }): ReactNode {
  useLingui();
  const report = useReport();
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const [pdfDocument, setPdfDocument] = useState<SourcePdfDocument | null>(null);
  const [projection, setProjection] = useState<LoadedProjection | null>(null);
  const [viewport, setViewport] = useState<{ readonly width: number; readonly height: number } | null>(null);
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [loading, setLoading] = useState(true);
  const [find, setFind] = useState('');

  useEffect(() => {
    let cancelled = false;
    let opened: SourcePdfDocument | null = null;
    void (async () => {
      try {
        if (source.file === undefined) throw new Error(t`This source has no stored file.`);
        const bytes = await readSourceFile(session.runtimeStore(), session.projectId, source.file);
        if (bytes === undefined) throw new Error(t`The stored PDF file is missing.`);
        opened = await openSourcePdf(bytes);
        let loaded: LoadedProjection | null = null;
        const path = projectionPath(source);
        if (path !== undefined) {
          const projectionBytes = await readSourceFile(session.runtimeStore(), session.projectId, path);
          if (projectionBytes !== undefined) {
            try {
              loaded = readableProjection(JSON.parse(new TextDecoder().decode(projectionBytes)));
            } catch {
              loaded = null;
            }
          }
        }
        if (cancelled) {
          await opened.destroy().catch(() => undefined);
          return;
        }
        setPdfDocument(opened);
        setProjection(loaded);
        setLoading(false);
      } catch (error) {
        await opened?.destroy().catch(() => undefined);
        opened = null;
        if (!cancelled) {
          setLoading(false);
          report({ text: errorText(error), tone: 'error' });
        }
      }
    })();
    return () => {
      cancelled = true;
      void opened?.destroy().catch(() => undefined);
    };
  }, [report, session, source]);

  useEffect(() => {
    const target = canvas.current;
    if (pdfDocument === null || target === null) return;
    let stale = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const box = await renderSourcePdfPage(pdfDocument, page, target, zoom);
          if (!stale) setViewport(box);
        } catch (error) {
          if (!stale) report({ text: errorText(error), tone: 'error' });
        }
      })();
    }, 80);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [page, pdfDocument, report, zoom]);

  const pages = pdfDocument?.numPages ?? pageCount(source) ?? 0;
  const currentProjection = projection?.pages?.[page - 1];
  const matches = useMemo(() => {
    const wanted = find.trim().toLocaleLowerCase();
    if (wanted === '' || projection?.pages === undefined) return [];
    return projection.pages.flatMap((candidate, index) => {
      const text = candidate.lines.join('\n').toLocaleLowerCase();
      return text.includes(wanted) || text.replace(/-\n/gu, '').includes(wanted) ? [index + 1] : [];
    });
  }, [find, projection]);

  const goToMatch = (): void => {
    const next = matches.find((candidate) => candidate > page) ?? matches[0];
    if (next !== undefined) setPage(next);
  };

  return (
    <section className="source-reader-pane" aria-label={t`Source reader`}>
      <header className="source-reader-head">
        <div>
          <h3>{source.title}</h3>
          <p>{metadataLine(source)}</p>
          {source.limitation === undefined ? null : <p className="source-limitation">{source.limitation}</p>}
        </div>
        <div className="source-reader-counts">
          {annotations === 0 ? null : <span>{countAnnotations(annotations)}</span>}
          <span>{source.origin.fileName}</span>
        </div>
      </header>
      <div className="source-reader-tools">
        <Button disabled={page <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))} aria-label={t`Previous page`}><Trans>Previous</Trans></Button>
        <span>{pages === 0 ? t`Page ${page}` : t`Page ${page} of ${pages}`}</span>
        <Button disabled={pages !== 0 && page >= pages} onClick={() => setPage((value) => Math.min(pages || value + 1, value + 1))} aria-label={t`Next page`}><Trans>Next</Trans></Button>
        <Button onClick={() => setZoom((value) => Math.max(0.5, Number((value - 0.1).toFixed(2))))} aria-label={t`Zoom out`}><Trans>−</Trans></Button>
        <span>{Math.round(zoom * 100)}%</span>
        <Button onClick={() => setZoom((value) => Math.min(3, Number((value + 0.1).toFixed(2))))} aria-label={t`Zoom in`}><Trans>+</Trans></Button>
        <Field className="source-find">
          <FieldLabel><Trans>Find in source</Trans></FieldLabel>
          <Input value={find} onChange={(event) => setFind(event.currentTarget.value)} onKeyDown={(event) => { if (event.key === 'Enter' && !isImeEnter(event)) { event.preventDefault(); goToMatch(); } }} />
        </Field>
        {find.trim() === '' ? null : <span>{matches.length === 0 ? t`No matches` : countPages(matches.length)}</span>}
      </div>
      <div className="source-page-scroll">
        {loading ? <p role="status"><Trans>Opening the PDF…</Trans></p> : null}
        <div className="source-page" style={viewport === null ? undefined : { width: viewport.width, height: viewport.height }}>
          <canvas ref={canvas} aria-label={t`Page ${page}`} />
          {viewport === null || currentProjection?.items === undefined ? null : (
            <div className="source-text-layer">
              {currentProjection.items.map((item, index) => (
                <span
                  key={`${item.line}-${index}`}
                  style={{
                    insetInlineStart: `${item.x * 100}%`,
                    top: `${item.y * 100}%`,
                    width: `${item.w * 100}%`,
                    height: `${item.h * 100}%`,
                    fontSize: Math.max(1, item.h * viewport.height * 0.82),
                  }}
                >
                  {item.text}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
