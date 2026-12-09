/**
 * The Sources shelf's PDF reader: one page canvas, its selectable projection text, and the writer's highlights and notes.
 * It loads after the shelf list, when a source is chosen.
 */

import { Button } from '@ui-sdk/react/button';
import { Field, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { Menu, MenuContent, MenuContextTrigger, MenuItem } from '@ui-sdk/react/menu';
import type { SourcePassageAttachment } from '@caotang/harness';
import { Textarea } from '@ui-sdk/react/textarea';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';

import { joined, sourceProjectionArtifactPath, type Source, type SourceAnnotation, type SourceRect } from '@caotang/sources';
import { readSourceFile } from '@caotang/store';

import type { ProjectSession } from '../app/session.js';
import { isImeEnter } from '../app/keymap.js';
import { openSourcePdf, renderSourcePdfPage, type SourcePdfDocument, type SourcePdfViewport } from '../source-pdf/render.js';
import { rotateRect, unrotateRect } from '../source-pdf/rotation.js';
import { chooseOccurrence, itemLineOffsets, itemsInSpan, paddedItemText, projectionOffset } from '../source-pdf/text-items.js';
import { explain } from './actions.js';
import { useReport } from './shared.js';
import { countAnnotations, countPages, errorText, metadataLine, pageCount } from './source-shelf-format.js';
import { readableProjection } from './source-shelf-model.js';

/* lingui-set comment="The Sources shelf and PDF reader. count is a number of sources, pages or annotations." */

interface LoadedProjection {
  readonly pages?: readonly {
    readonly width: number;
    readonly height: number;
    readonly lines: readonly string[];
    readonly items?: readonly { readonly line: number; readonly text: string; readonly x: number; readonly y: number; readonly w: number; readonly h: number }[];
  }[];
}

function projectionPath(source: Source): string | undefined {
  if (source.file === undefined || source.text === undefined) return undefined;
  return sourceProjectionArtifactPath(source);
}

export type SourcePassageRequest = {
  readonly serial: number;
  readonly sourceId: string;
  /** The span of the page's joined projection the request highlights, when the caller knows it — a citation's span (sources-and-evidence.md §5.2); page requests only. */
  readonly span?: { readonly from: number; readonly to: number };

  /** The manuscript citation lookup landed here because the page carries no annotation (sources-and-evidence.md §5.6). */
  readonly emptyNote?: boolean;
} & ({ readonly page: number } | { readonly block: string });

export function SourceReader({ session, source, annotations, passageRequest, onDiscussPassage }: { readonly session: ProjectSession; readonly source: Source; readonly annotations: readonly SourceAnnotation[]; readonly passageRequest?: SourcePassageRequest; readonly onDiscussPassage?: (attachment: SourcePassageAttachment) => void }): ReactNode {
  useLingui();
  const report = useReport();
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const [pdfDocument, setPdfDocument] = useState<SourcePdfDocument | null>(null);
  const [projection, setProjection] = useState<LoadedProjection | null>(null);
  const [viewport, setViewport] = useState<SourcePdfViewport | null>(null);
  // A remount for another source opens on the passage the shelf asked for, if the request names this source;
  // a mounted reader answers later requests through the adjust-during-render below.
  const [page, setPage] = useState(() => passageRequest?.sourceId === source.id && 'page' in passageRequest ? passageRequest.page : 1);
  const [zoom, setZoom] = useState(1);
  const [loading, setLoading] = useState(true);
  const [find, setFind] = useState('');
  const textLayer = useRef<HTMLDivElement | null>(null);
  const [passage, setPassage] = useState<{ readonly exact: string; readonly rects: readonly SourceRect[]; readonly approximateStart?: number } | null>(null);
  const [editingNote, setEditingNote] = useState<{ readonly id: string; readonly text: string } | null>(null);
  const [annotationBusy, setAnnotationBusy] = useState(false);
  const [passageMenuOpen, setPassageMenuOpen] = useState(false);
  const [focusSpan, setFocusSpan] = useState<{ readonly page: number; readonly span: { readonly from: number; readonly to: number } } | null>(
    () => passageRequest?.sourceId === source.id && 'page' in passageRequest && passageRequest.span !== undefined ? { page: passageRequest.page, span: passageRequest.span } : null,
  );

  const currentProjection = projection?.pages?.[page - 1];
  const selectionModel = useMemo(() => {
    const items = currentProjection?.items;
    if (currentProjection === undefined || items === undefined) return undefined;
    return {
      lines: currentProjection.lines,
      items,
      offsets: itemLineOffsets(currentProjection.lines, items),
      raw: currentProjection.lines.join(' '),
    };
  }, [currentProjection]);

  const focusedItems = useMemo(() => {
    if (focusSpan === null || focusSpan.page !== page || selectionModel === undefined) return undefined;
    return new Set(itemsInSpan(selectionModel.lines, selectionModel.items, selectionModel.offsets, focusSpan.span.from, focusSpan.span.to));
  }, [focusSpan, page, selectionModel]);

  useEffect(() => {
    const capture = (): void => {
      const layer = textLayer.current;
      const selection = globalThis.getSelection();
      if (layer === null || selection === null || selection.rangeCount === 0) return;
      // Opening the passage menu or pressing Highlight can collapse the browser selection before the action runs. A collapsed
      // selection therefore does not erase the last passage the writer chose; the next non-empty selection outside this layer does.
      if (selection.isCollapsed) return;
      const range = selection.getRangeAt(0);
      if (!layer.contains(range.commonAncestorContainer)) { setPassage(null); return; }
      const exact = selection.toString().replace(/\s+/gu, ' ').trim().normalize('NFC');
      if (exact === '') { setPassage(null); return; }
      const endpointOffset = (container: Node, offset: number): number | undefined => {
        if (selectionModel === undefined) return undefined;
        const itemSpan = container.nodeType === Node.TEXT_NODE
          ? container.parentElement?.closest<HTMLElement>('[data-source-item]')
          : container instanceof HTMLElement ? container.closest<HTMLElement>('[data-source-item]') : null;
        const itemIndex = Number(itemSpan?.dataset.sourceItem);
        const item = selectionModel.items[itemIndex];
        const itemOffset = selectionModel.offsets[itemIndex];
        if (itemSpan === null || itemSpan === undefined || item === undefined || itemOffset === undefined) return undefined;
        let characterOffset = 0;
        if (container.nodeType === Node.TEXT_NODE) characterOffset = offset;
        else if (container instanceof HTMLElement) {
          for (let index = 0; index < offset; index += 1) characterOffset += container.childNodes[index]?.textContent?.length ?? 0;
        }
        const lineStart = selectionModel.lines.slice(0, item.line).reduce((sum, line) => sum + line.length + 1, 0);
        return projectionOffset(selectionModel.raw, lineStart + itemOffset.start + characterOffset);
      };
      const approximateStart = endpointOffset(range.startContainer, range.startOffset);
      const box = layer.getBoundingClientRect();
      const rects = [...range.getClientRects()].flatMap((rect) => {
        const x = (rect.left - box.left) / box.width, y = (rect.top - box.top) / box.height, w = rect.width / box.width, h = rect.height / box.height;
        return Number.isFinite(x + y + w + h) && w > 0 && h > 0 ? [{ x: Math.max(0, Math.min(1, x)), y: Math.max(0, Math.min(1, y)), w: Math.max(0, Math.min(1, w)), h: Math.max(0, Math.min(1, h)) }] : [];
      });
      setPassage({ exact, rects, ...(approximateStart === undefined ? {} : { approximateStart }) });
    };
    document.addEventListener('selectionchange', capture);
    return () => document.removeEventListener('selectionchange', capture);
  }, [selectionModel]);

  useEffect(() => {
    if (focusedItems === undefined || focusedItems.size === 0) return;
    const layer = textLayer.current;
    if (layer === null) return;
    // Landing focus in the page is part of the navigation (sources-and-evidence.md §5.2): the writer's next
    // keystroke and the screen reader's next announcement start at the passage the citation named.
    layer.querySelector('[data-focus-passage]')?.scrollIntoView({ block: 'center' });
    layer.focus();
  }, [focusedItems]);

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
  const matches = useMemo(() => {
    const wanted = find.trim().toLocaleLowerCase();
    if (wanted === '' || projection?.pages === undefined) return [];
    return projection.pages.flatMap((candidate, index) => {
      const text = candidate.lines.join('\n').toLocaleLowerCase();
      return text.includes(wanted) || text.replace(/-\n/gu, '').includes(wanted) ? [index + 1] : [];
    });
  }, [find, projection]);

  const showPage = (next: number): void => {
    if (next === page) return;
    setPassage(null);
    setPassageMenuOpen(false);
    setFocusSpan(null);
    setPage(next);
  };

  // A passage request is a prop change the reader answers during render (react.dev's adjust-state-when-props-change
  // pattern): each click carries a new serial, so answering the same annotation twice still navigates.
  const [seenPassageRequest, setSeenPassageRequest] = useState(passageRequest);
  if (passageRequest !== seenPassageRequest) {
    setSeenPassageRequest(passageRequest);
    if (passageRequest?.sourceId === source.id && 'page' in passageRequest) {
      setPassage(null);
      setPassageMenuOpen(false);
      setFocusSpan(passageRequest.span === undefined ? null : { page: passageRequest.page, span: passageRequest.span });
      setPage(passageRequest.page);
    }
  }

  // The manuscript lookup's empty landing (§5.6): the note is a report, not shelf state, because it belongs to the
  // navigation — the writer who turns to the same page by hand is not asked anything.
  useEffect(() => {
    if (passageRequest?.sourceId === source.id && passageRequest.emptyNote === true) {
      report({ text: t`Nothing is highlighted on this page yet.`, tone: 'info' });
    }
    // The request object is the whole signal: a repeat navigation is a new object, so the note answers each landing.
  }, [passageRequest, source.id, report]);

  const goToMatch = (): void => {
    const next = matches.find((candidate) => candidate > page) ?? matches[0];
    if (next !== undefined) showPage(next);
  };

  const highlight = async (): Promise<void> => {
    if (annotationBusy || passage === null || currentProjection === undefined || source.sha256 === undefined || source.text === undefined) return;
    const text = joined(currentProjection.lines);
    const occurrence = chooseOccurrence(text, passage.exact, passage.approximateStart);
    if (typeof occurrence !== 'number') {
      report({ text: t`This passage is repeated or does not match the stored page text. Select more of it so Caotang knows which one you mean.`, tone: 'error' });
      return;
    }
    setAnnotationBusy(true);
    try {
      const from = occurrence;
      const to = from + passage.exact.length;
      const outcome = await session.annotateSource({ ops: [{ action: 'create', sourceId: source.id, kind: 'highlight', anchor: { address: { page: page - 1 }, from, to, exact: passage.exact, prefix: text.slice(Math.max(0, from - 32), from), suffix: text.slice(to, to + 32), ...(passage.rects.length === 0 ? {} : { rects: passage.rects.map((rect) => unrotateRect(rect, rotation)) }), sourceSha: source.sha256, textSha: source.text.sha256 } }] });
      if (!outcome.ok) { report({ text: explain(outcome.error), tone: 'error' }); return; }
      globalThis.getSelection()?.removeAllRanges();
      setPassage(null);
    } finally {
      setAnnotationBusy(false);
    }
  };

  const saveNote = async (): Promise<void> => {
    if (annotationBusy || editingNote === null) return;
    setAnnotationBusy(true);
    try {
      const outcome = await session.annotateSource({ ops: [{ action: 'update', annotationId: editingNote.id, note: editingNote.text.trim() === '' ? null : editingNote.text }] });
      if (!outcome.ok) { report({ text: explain(outcome.error), tone: 'error' }); return; }
      setEditingNote(null);
    } finally {
      setAnnotationBusy(false);
    }
  };

  const removeAnnotation = async (annotationId: string): Promise<void> => {
    if (annotationBusy) return;
    setAnnotationBusy(true);
    try {
      const outcome = await session.annotateSource({ ops: [{ action: 'delete', annotationId }] });
      if (!outcome.ok) report({ text: explain(outcome.error), tone: 'error' });
    } finally {
      setAnnotationBusy(false);
    }
  };

  const generatedId = useId();
  const canSearch = source.text !== undefined;
  const limitationId = source.limitation === undefined ? undefined : `${generatedId}-limitation`;
  const rotation = viewport?.rotation ?? 0;
  const firstPassageRect = passage?.rects[0];
  const passageAnchor = useMemo(() => firstPassageRect === undefined ? undefined : ({
    getBoundingClientRect: () => {
      const box = textLayer.current?.getBoundingClientRect() ?? new DOMRect();
      return new DOMRect(
        box.left + firstPassageRect.x * box.width,
        box.top + firstPassageRect.y * box.height,
        Math.max(1, firstPassageRect.w * box.width),
        Math.max(1, firstPassageRect.h * box.height),
      );
    },
  }), [firstPassageRect]);
  const pageAnnotations = annotations.filter((annotation) => 'page' in annotation.anchor.address && annotation.anchor.address.page === page - 1);

  return (
    <section className="source-reader-pane" aria-label={t`Source reader`}>
      <header className="source-reader-head">
        <div>
          <h3>{source.title}</h3>
          <p>{metadataLine(source)}</p>
          {source.limitation === undefined ? null : <p id={limitationId} className="source-limitation">{source.limitation}</p>}
        </div>
        <div className="source-reader-counts">
          {annotations.length === 0 ? null : <span>{countAnnotations(annotations.length)}</span>}
          <span>{source.origin.fileName}</span>
          {source.origin.url === undefined ? null : (
            <a className="source-origin-link" href={source.origin.url} target="_blank" rel="noreferrer" title={t`Caotang keeps the file you imported; it does not open the address later.`}><Trans>Open the saved address</Trans></a>
          )}
        </div>
      </header>
      <div className="source-reader-tools">
        <Button disabled={page <= 1} onClick={() => showPage(Math.max(1, page - 1))} aria-label={t`Previous page`}><Trans>Previous</Trans></Button>
        <span>{pages === 0 ? t`Page ${page}` : t`Page ${page} of ${pages}`}</span>
        <Button disabled={pages !== 0 && page >= pages} onClick={() => showPage(Math.min(pages || page + 1, page + 1))} aria-label={t`Next page`}><Trans>Next</Trans></Button>
        <Button onClick={() => setZoom((value) => Math.max(0.5, Number((value - 0.1).toFixed(2))))} aria-label={t`Zoom out`}><Trans>−</Trans></Button>
        <span>{Math.round(zoom * 100)}%</span>
        <Button onClick={() => setZoom((value) => Math.min(3, Number((value + 0.1).toFixed(2))))} aria-label={t`Zoom in`}><Trans>+</Trans></Button>
        <Field className="source-find">
          <FieldLabel><Trans>Find in source</Trans></FieldLabel>
          <Input value={find} disabled={!canSearch} aria-describedby={limitationId} onChange={(event) => setFind(event.currentTarget.value)} onKeyDown={(event) => { if (event.key === 'Enter' && !isImeEnter(event)) { event.preventDefault(); goToMatch(); } }} />
        </Field>
        {find.trim() === '' ? null : <span>{matches.length === 0 ? t`No matches` : countPages(matches.length)}</span>}
        <Button disabled={annotationBusy || passage === null || currentProjection === undefined || !canSearch} focusableWhenDisabled={!canSearch} aria-describedby={canSearch ? undefined : limitationId} onClick={() => void highlight()}><Trans>Highlight</Trans></Button>
      </div>
      <div className="source-page-scroll">
        {loading ? <p role="status"><Trans>Opening the PDF…</Trans></p> : null}
        <div className="source-page" style={viewport === null ? undefined : { width: viewport.width, height: viewport.height }}>
          <canvas ref={canvas} aria-label={t`Page ${page}`} />
          <div className="source-highlight-layer" aria-hidden="true">
            {pageAnnotations.flatMap((annotation) => (annotation.anchor.rects ?? []).map((stored, index) => {
              const rect = rotateRect(stored, rotation);
              return <span key={`${annotation.id}-${index}`} style={{ insetInlineStart: `${rect.x * 100}%`, top: `${rect.y * 100}%`, width: `${rect.w * 100}%`, height: `${rect.h * 100}%` }} />;
            }))}
          </div>
          {viewport === null || selectionModel === undefined ? null : (
            <Menu open={passageMenuOpen} onOpenChange={setPassageMenuOpen} onAction={(value) => {
                if (value === 'highlight') void highlight();
                // The reader's page is the 1-based page it shows, and the attachment carries it as the writer and the
                // read tools count pages (sources-and-evidence.md §4.1); the projection's 0-based index stays inside the tools.
                if (value === 'discuss' && passage !== null) onDiscussPassage?.({ kind: 'source-passage', sourceId: source.id, address: { page }, quote: passage.exact });
              }}>
              <MenuContextTrigger
                ref={textLayer}
                className="source-text-layer"
                disabled={passage === null}
                tabIndex={0}
                role="document"
                aria-label={t`Page text`}
                onKeyDown={(event) => {
                  if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
                  if (passage === null) return;
                  event.preventDefault();
                  setPassageMenuOpen(true);
                }}
              >
                {selectionModel.items.map((item, index) => {
                  const rect = rotateRect(item, rotation);
                  return (
                    <span
                      key={`${item.line}-${index}`}
                      data-source-item={index}
                      {...(focusedItems?.has(index) === true ? { 'data-focus-passage': '' } : {})}
                      style={{
                        insetInlineStart: `${rect.x * 100}%`,
                        top: `${rect.y * 100}%`,
                        width: `${rect.w * 100}%`,
                        height: `${rect.h * 100}%`,
                        fontSize: Math.max(1, rect.h * viewport.height * 0.82),
                      }}
                    >
                      {paddedItemText(selectionModel.lines, selectionModel.items, index, selectionModel.offsets)}
                    </span>
                  );
                })}
              </MenuContextTrigger>
              <MenuContent className="source-passage-menu" aria-label={t`Selected passage`} anchor={passageAnchor}>
                <MenuItem value="highlight" disabled={annotationBusy}><Trans>Highlight</Trans></MenuItem>
                {onDiscussPassage === undefined ? null : <MenuItem value="discuss"><Trans>Discuss selection</Trans></MenuItem>}
              </MenuContent>
            </Menu>
          )}
        </div>
      </div>
      <section className="source-annotations" aria-label={t`Source annotations`}>
        <h3><Trans>Annotations</Trans></h3>
        {annotations.length === 0 ? <p><Trans>No annotations yet.</Trans></p> : (
          <ol aria-label={t`Annotations`}>
            {annotations.map((annotation) => (
              <li key={annotation.id}>
                <blockquote>{annotation.anchor.exact}</blockquote>
                <div className="source-annotation-meta">
                  {'page' in annotation.anchor.address ? <span>{t`Page ${{ number: annotation.anchor.address.page + 1 }}`}</span> : null}
                  <Button onClick={() => { if ('page' in annotation.anchor.address) showPage(annotation.anchor.address.page + 1); }}><Trans>Go to passage</Trans></Button>
                  {onDiscussPassage === undefined || !('page' in annotation.anchor.address) ? null : (
                    // The attachment's page counts as the reader shows it, 1-based; the anchor stores the 0-based index
                    // (sources-and-evidence.md §4.1). The quote is the stored exact passage, so no selection is needed.
                    <Button onClick={() => {
                      const address = annotation.anchor.address;
                      if ('page' in address) onDiscussPassage({ kind: 'source-passage', sourceId: source.id, address: { page: address.page + 1 }, quote: annotation.anchor.exact });
                    }}><Trans>Discuss this passage</Trans></Button>
                  )}
                  <Button onClick={() => setEditingNote({ id: annotation.id, text: annotation.note ?? '' })}><Trans>Note</Trans></Button>
                  <Button disabled={annotationBusy} onClick={() => void removeAnnotation(annotation.id)}><Trans>Delete</Trans></Button>
                </div>
                {annotation.note === undefined ? null : <p>{annotation.note}</p>}
                {editingNote?.id !== annotation.id ? null : (
                  <form onSubmit={(event) => { event.preventDefault(); void saveNote(); }}>
                    <Field>
                      <FieldLabel><Trans>Annotation note</Trans></FieldLabel>
                      <Textarea rows={3} maxLength={4000} name="annotation-note" value={editingNote.text} onValueChange={(value) => setEditingNote({ id: annotation.id, text: value })} />
                    </Field>
                    <Button type="submit" disabled={annotationBusy}><Trans>Save note</Trans></Button>
                  </form>
                )}
              </li>
            ))}
          </ol>
        )}
      </section>
    </section>
  );
}
