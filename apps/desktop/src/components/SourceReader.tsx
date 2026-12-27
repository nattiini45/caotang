/**
 * The Sources shelf's PDF reader: one page canvas, its selectable projection text, and the writer's highlights and notes.
 * It loads after the shelf list, when a source is chosen.
 */

import { Button } from '@ui-sdk/react/button';
import { Field, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { Menu, MenuContent, MenuContextTrigger, MenuItem } from '@ui-sdk/react/menu';
import type { SourcePassageAttachment } from '@caotang/harness';
import { validSourceAddress } from '@caotang/bus/source-url';
import { Textarea } from '@ui-sdk/react/textarea';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';

import { joined, type Source, type SourceAnnotation, type SourceRect } from '@caotang/sources';

import type { ProjectSession } from '../app/session.js';
import { isImeEnter } from '../app/keymap.js';
import { rotateRect, unrotateRect } from '../source-pdf/rotation.js';
import { chooseOccurrence, itemLineOffsets, itemsInSpan, paddedItemText } from '../source-pdf/text-items.js';
import { explain } from './actions.js';
import { useReport } from './shared.js';
import { countAnnotations, countPages, metadataLine, pageCount } from './source-shelf-format.js';
import { capturePassage } from './source-selection.js';
import { SourceAnnotationItem } from './SourceAnnotationItem.js';
import { useSourcePdf } from './use-source-pdf.js';

/* lingui-set comment="The Sources shelf and PDF reader. count is a number of sources, pages or annotations." */

/** Where the shelf is asked to open a source: a page or a block of it, as the source is read. */
export type SourcePassageTarget = {
  readonly sourceId: string;
  /** The span of the page's joined projection the request highlights, when the caller knows it — a citation's span (sources-and-evidence.md §5.2); page requests only. */
  readonly span?: { readonly from: number; readonly to: number };
  /** The projection hash the span's offsets were measured in: a re-extraction replaces the projection's hash and the text under those offsets, and the reader then marks nothing (sources-and-evidence.md §5.6). */
  readonly textSha?: string;
  /** The manuscript citation lookup landed here because the page carries no annotation (sources-and-evidence.md §5.6). */
  readonly emptyNote?: boolean;
  /** The lookup landed on a highlight whose text a re-extraction changed, so nothing is marked (§5.6). */
  readonly staleNote?: boolean;
} & ({ readonly page: number } | { readonly block: string });

export type SourcePassageRequest = SourcePassageTarget & { readonly serial: number };

/** The passage span the reader marks, and the projection hash its offsets were measured in when the request named one. */
interface ReaderFocusSpan {
  readonly page: number;
  readonly span: { readonly from: number; readonly to: number };
  readonly textSha?: string;
}

function focusSpanOf(request: SourcePassageRequest | undefined, sourceId: string): ReaderFocusSpan | null {
  if (request?.sourceId !== sourceId || !('page' in request) || request.span === undefined) return null;
  return { page: request.page, span: request.span, ...(request.textSha === undefined ? {} : { textSha: request.textSha }) };
}

export function SourceReader({ session, source, annotations, passageRequest, onDiscussPassage }: { readonly session: ProjectSession; readonly source: Source; readonly annotations: readonly SourceAnnotation[]; readonly passageRequest?: SourcePassageRequest; readonly onDiscussPassage?: (attachment: SourcePassageAttachment) => void }): ReactNode {
  useLingui();
  const report = useReport();
  const canvas = useRef<HTMLCanvasElement | null>(null);
  // A remount for another source opens on the passage the shelf asked for, if the request names this source;
  // a mounted reader answers later requests through the adjust-during-render below.
  const [page, setPage] = useState(() => passageRequest?.sourceId === source.id && 'page' in passageRequest ? passageRequest.page : 1);
  const [zoom, setZoom] = useState(1);
  const { pdfDocument, projection, loadedSha, viewport, loading } = useSourcePdf({ source, session, report, page, zoom, canvas });
  const [find, setFind] = useState('');
  const textLayer = useRef<HTMLDivElement | null>(null);
  const [passage, setPassage] = useState<{ readonly exact: string; readonly rects: readonly SourceRect[]; readonly approximateStart?: number } | null>(null);
  const [editingNote, setEditingNote] = useState<{ readonly id: string; readonly text: string } | null>(null);
  const [annotationBusy, setAnnotationBusy] = useState(false);
  const [passageMenuOpen, setPassageMenuOpen] = useState(false);
  const [focusSpan, setFocusSpan] = useState<ReaderFocusSpan | null>(() => focusSpanOf(passageRequest, source.id));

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

  const recordSha = source.text?.sha256 ?? null;
  const focusedItems = useMemo(() => {
    if (focusSpan === null || focusSpan.page !== page || selectionModel === undefined) return undefined;
    // The offsets were measured in one projection's text. The current record's hash is not enough: after a re-extraction or
    // its undo the projection loaded here can still be the other text until the new load lands (or when it fails), where the
    // same offsets sit on other words (sources-and-evidence.md §5.6).
    if (loadedSha !== recordSha) return undefined;
    if (focusSpan.textSha !== undefined && focusSpan.textSha !== recordSha) return undefined;
    return new Set(itemsInSpan(selectionModel.lines, selectionModel.items, selectionModel.offsets, focusSpan.span.from, focusSpan.span.to));
  }, [focusSpan, page, selectionModel, loadedSha, recordSha]);

  useEffect(() => {
    const capture = (): void => {
      const result = capturePassage(textLayer.current, globalThis.getSelection(), selectionModel);
      if (result.action === 'keep') return;
      setPassage(result.action === 'clear' ? null : result.passage);
    };
    document.addEventListener('selectionchange', capture);
    return () => document.removeEventListener('selectionchange', capture);
  }, [selectionModel]);

  const viewportReady = viewport !== null;
  useEffect(() => {
    // The viewport arriving can be the last stage of a fresh reader: the text layer exists only once it is ready, so
    // focus runs again when the viewport becomes ready as well as when the passage's items change.
    if (!viewportReady || focusedItems === undefined || focusedItems.size === 0) return;
    const layer = textLayer.current;
    if (layer === null) return;
    // Landing focus in the page is part of the navigation (sources-and-evidence.md §5.2): the writer's next
    // keystroke and the screen reader's next announcement start at the passage the citation named.
    layer.querySelector('[data-focus-passage]')?.scrollIntoView({ block: 'center' });
    layer.focus();
  }, [focusedItems, viewportReady]);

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
      setFocusSpan(focusSpanOf(passageRequest, source.id));
      setPage(passageRequest.page);
    }
  }

  // The manuscript lookup's empty landing (§5.6): the note is a report, not shelf state, because it belongs to the
  // navigation — the writer who turns to the same page by hand is not asked anything.
  useEffect(() => {
    if (passageRequest?.sourceId === source.id && passageRequest.emptyNote === true) {
      report({ text: t`Nothing is highlighted on this page yet.`, tone: 'info' });
    }
    if (passageRequest?.sourceId === source.id && passageRequest.staleNote === true) {
      report({ text: t`The text of this page has changed since the passage was highlighted, so nothing is marked.`, tone: 'info' });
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
          {source.origin.url === undefined || !validSourceAddress(source.origin.url) ? null : (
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
              <SourceAnnotationItem
                key={annotation.id}
                annotation={annotation}
                actions={
                  <>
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
                  </>
                }
              >
                {editingNote?.id !== annotation.id ? null : (
                  <form onSubmit={(event) => { event.preventDefault(); void saveNote(); }}>
                    <Field>
                      <FieldLabel><Trans>Annotation note</Trans></FieldLabel>
                      <Textarea rows={3} maxLength={4000} name="annotation-note" value={editingNote.text} onValueChange={(value) => setEditingNote({ id: annotation.id, text: value })} />
                    </Field>
                    <Button type="submit" disabled={annotationBusy}><Trans>Save note</Trans></Button>
                  </form>
                )}
              </SourceAnnotationItem>
            ))}
          </ol>
        )}
      </section>
    </section>
  );
}
