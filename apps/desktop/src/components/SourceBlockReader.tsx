/**
 * The Sources shelf's block reader (sources-and-evidence.md §2.5): an imported kind's projection is a block list, so the reader is
 * the text itself — no canvas, no text layer. The DOM the writer reads is the projection, so a selection's offsets in it are the
 * anchor's offsets, with no item geometry in between.
 */

import { Button } from '@ui-sdk/react/button';
import { Field, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { Menu, MenuContent, MenuContextTrigger, MenuItem } from '@ui-sdk/react/menu';
import { Textarea } from '@ui-sdk/react/textarea';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';

import { joined, sourceProjectionArtifactPath, type ProjectionBlock, type Source, type SourceAnnotation } from '@caotang/sources';
import { validSourceAddress } from '@caotang/bus/source-url';
import { readSourceFile } from '@caotang/store';

import type { ProjectSession } from '../app/session.js';
import type { SourcePassageRequest } from './SourceReader.js';
import { isImeEnter } from '../app/keymap.js';
import { inMobileApp } from '../mobile/host.js';
import { chooseOccurrence } from '../source-pdf/text-items.js';
import { explain } from './actions.js';
import { useReport } from './shared.js';
import { countAnnotations, errorText, metadataLine } from './source-shelf-format.js';
import { readableProjection } from './source-shelf-model.js';

/* lingui-set comment="The Sources shelf and PDF reader. count is a number of sources, pages or annotations." */

interface SelectedPassage {
  readonly blockId: string;
  readonly exact: string;
  readonly approximateStart?: number;
}

/** The segments one block renders: plain text and highlight ranges, in reading order. Overlaps paint as the first range only. */
function segments(blockText: string, hits: readonly { readonly id: string; readonly from: number; readonly to: number }[]): readonly { readonly text: string; readonly id?: string }[] {
  const sorted = [...hits].filter((hit) => hit.from < hit.to && hit.to <= blockText.length).sort((a, b) => a.from - b.from);
  const parts: { text: string; id?: string }[] = [];
  let at = 0;
  for (const hit of sorted) {
    if (hit.from < at) continue;
    if (hit.from > at) parts.push({ text: blockText.slice(at, hit.from) });
    parts.push({ text: blockText.slice(hit.from, hit.to), id: hit.id });
    at = hit.to;
  }
  if (at < blockText.length) parts.push({ text: blockText.slice(at) });
  return parts.length === 0 ? [{ text: blockText }] : parts;
}

/** Character offset of a selection endpoint inside its block element's text, measured as the text a range covers. The endpoint
 * can sit on the element itself (offset counts children) or inside a text node, and the range answers both without a walker. */
function offsetInBlock(holder: HTMLElement, container: Node, offset: number): number {
  const probe = document.createRange();
  probe.selectNodeContents(holder);
  probe.setEnd(container, offset);
  return probe.toString().length;
}

/** A CSS attribute selector for a stored block id; the id is project data, so it is escaped rather than interpolated raw. */
function blockSelector(blockId: string): string {
  const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(blockId)
    : blockId.replace(/["\\]/gu, '\\$&');
  return `[data-block-id="${escaped}"]`;
}

export function SourceBlockReader({ session, source, annotations, passageRequest, onDiscussPassage }: { readonly session: ProjectSession; readonly source: Source; readonly annotations: readonly SourceAnnotation[]; readonly passageRequest?: SourcePassageRequest; readonly onDiscussPassage?: (attachment: { readonly kind: 'source-passage'; readonly sourceId: string; readonly address: { readonly block: string }; readonly quote: string }) => void }): ReactNode {
  useLingui();
  const report = useReport();
  /**
   * In the Android app the saved address opens in the platform's browser; the WebView never loads it itself. The link module is
   * asked for only when a link is tapped, so the sources chunks do not preload it — the `SourceShelf` chunk sits at its lazy cap.
   */
  const followOrigin = (event: MouseEvent<HTMLAnchorElement>, href: string): void => {
    if (!inMobileApp()) return;
    event.preventDefault();
    void import('../app/open-external.js').then(async ({ openLink, linkRefusalMessage }) => {
      if ((await openLink(href)) === 'refused') report({ text: linkRefusalMessage(), tone: 'error' });
    });
  };
  const [blocks, setBlocks] = useState<readonly ProjectionBlock[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [find, setFind] = useState('');
  const [passage, setPassage] = useState<SelectedPassage | null>(null);
  const [annotationBusy, setAnnotationBusy] = useState(false);
  const [passageMenuOpen, setPassageMenuOpen] = useState(false);
  const [editingNote, setEditingNote] = useState<{ readonly id: string; readonly text: string } | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        if (source.text === undefined) throw new Error(t`This source has no extracted text.`);
        const path = sourceProjectionArtifactPath(source);
        const bytes = await readSourceFile(session.runtimeStore(), session.projectId, path);
        if (bytes === undefined) throw new Error(t`The stored text is missing.`);
        const parsed = readableProjection(JSON.parse(new TextDecoder().decode(bytes)));
        if (parsed?.blocks === undefined) throw new Error(t`The stored text is not in a form this build can read.`);
        if (cancelled) return;
        setBlocks(parsed.blocks);
        setLoading(false);
      } catch (error) {
        if (!cancelled) {
          setLoading(false);
          report({ text: errorText(error), tone: 'error' });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [report, session, source]);

  const texts = useMemo(() => new Map((blocks ?? []).map((block) => [block.id, joined(block.lines)])), [blocks]);

  useEffect(() => {
    const capture = (): void => {
      const root = scrollRef.current;
      const selection = globalThis.getSelection();
      if (root === null || selection === null || selection.rangeCount === 0) return;
      // A collapsed selection keeps the last passage, so opening the menu or pressing Highlight cannot erase it (the PDF reader's rule).
      if (selection.isCollapsed) return;
      const range = selection.getRangeAt(0);
      if (!root.contains(range.commonAncestorContainer)) { setPassage(null); return; }
      const holderOf = (container: Node): HTMLElement | null => {
        const element = container.nodeType === Node.TEXT_NODE ? container.parentElement : container instanceof HTMLElement ? container : null;
        return element?.closest<HTMLElement>('[data-block-id]') ?? null;
      };
      const start = holderOf(range.startContainer);
      const end = holderOf(range.endContainer);
      // A selection across blocks is no passage: the anchor addresses one block, so a spanning selection is refused by ignoring it.
      if (start === null || end === null || start !== end) { setPassage(null); return; }
      const from = offsetInBlock(start, range.startContainer, range.startOffset);
      const to = offsetInBlock(start, range.endContainer, range.endOffset);
      const text = texts.get(start.dataset.blockId ?? '') ?? '';
      const exact = text.slice(Math.min(from, to), Math.max(from, to));
      if (exact.trim() === '') { setPassage(null); return; }
      setPassage({ blockId: start.dataset.blockId ?? '', exact, approximateStart: Math.min(from, to) });
    };
    document.addEventListener('selectionchange', capture);
    return () => document.removeEventListener('selectionchange', capture);
  }, [texts]);

  const matches = useMemo(() => {
    // The query is normalized as the shelf's is, so it meets the block's joined text.
    const wanted = joined([find.trim()]).toLocaleLowerCase();
    if (wanted === '') return [];
    return (blocks ?? []).flatMap((block) => {
      const text = (texts.get(block.id) ?? '').toLocaleLowerCase();
      return text.includes(wanted) ? [block.id] : [];
    });
  }, [blocks, find, texts]);

  const scrollToBlock = (blockId: string): void => {
    scrollRef.current?.querySelector(blockSelector(blockId))?.scrollIntoView({ block: 'center' });
  };

  useEffect(() => {
    if (passageRequest?.sourceId !== source.id || !('block' in passageRequest) || blocks === null) return;
    scrollToBlock(passageRequest.block);
  }, [passageRequest, source.id, blocks]);

  const lastMatch = useRef<string | null>(null);
  const goToMatch = (): void => {
    // Enter steps forward through the matching blocks, wrapping at the end — the PDF reader's page-stepping rule.
    const after = lastMatch.current === null ? -1 : matches.indexOf(lastMatch.current);
    const next = matches[after + 1] ?? matches[0];
    if (next !== undefined) {
      lastMatch.current = next;
      scrollToBlock(next);
    }
  };

  const highlight = async (): Promise<void> => {
    if (annotationBusy || passage === null || source.sha256 === undefined || source.text === undefined) return;
    const text = texts.get(passage.blockId) ?? '';
    const occurrence = chooseOccurrence(text, passage.exact, passage.approximateStart);
    if (typeof occurrence !== 'number') {
      report({ text: t`This passage is repeated or does not match the stored page text. Select more of it so Caotang knows which one you mean.`, tone: 'error' });
      return;
    }
    setAnnotationBusy(true);
    try {
      const from = occurrence;
      const to = from + passage.exact.length;
      const outcome = await session.annotateSource({ ops: [{ action: 'create', sourceId: source.id, kind: 'highlight', anchor: { address: { block: passage.blockId }, from, to, exact: passage.exact, prefix: text.slice(Math.max(0, from - 32), from), suffix: text.slice(to, to + 32), sourceSha: source.sha256, textSha: source.text.sha256 } }] });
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

  const blockAnnotations = useMemo(() => {
    const byBlock = new Map<string, { readonly id: string; readonly from: number; readonly to: number }[]>();
    for (const annotation of annotations) {
      if (!('block' in annotation.anchor.address)) continue;
      const list = byBlock.get(annotation.anchor.address.block) ?? [];
      list.push({ id: annotation.id, from: annotation.anchor.from, to: annotation.anchor.to });
      byBlock.set(annotation.anchor.address.block, list);
    }
    return byBlock;
  }, [annotations]);

  const passageAnchor = useMemo(() => passage === null ? undefined : ({
    // The ref reads happen inside the closure, at menu-layout time — never during render.
    getBoundingClientRect: () => scrollRef.current?.querySelector(blockSelector(passage.blockId))?.getBoundingClientRect() ?? new DOMRect(),
  }), [passage]);
  const originUrl = source.origin.url !== undefined && validSourceAddress(source.origin.url) ? source.origin.url : undefined;

  return (
    <section className="source-reader-pane source-block-reader" aria-label={t`Source reader`}>
      <header className="source-reader-head">
        <div>
          <h3>{source.title}</h3>
          <p>{metadataLine(source)}</p>
        </div>
        <div className="source-reader-counts">
          {annotations.length === 0 ? null : <span>{countAnnotations(annotations.length)}</span>}
          <span>{source.origin.fileName}</span>
          {originUrl === undefined ? null : (
            <a className="source-origin-link" href={originUrl} target="_blank" rel="noreferrer" title={t`Caotang keeps the file you imported; it does not open the address later.`} onClick={(event) => followOrigin(event, originUrl)}><Trans>Open the saved address</Trans></a>
          )}
        </div>
      </header>
      <div className="source-reader-tools">
        <Field className="source-find">
          <FieldLabel><Trans>Find in source</Trans></FieldLabel>
          <Input value={find} onChange={(event) => setFind(event.currentTarget.value)} onKeyDown={(event) => { if (event.key === 'Enter' && !isImeEnter(event)) { event.preventDefault(); goToMatch(); } }} />
        </Field>
        {find.trim() === '' ? null : <span>{matches.length === 0 ? t`No matches` : t`${{ count: matches.length }} blocks`}</span>}
        <Button disabled={annotationBusy || passage === null} onClick={() => void highlight()}><Trans>Highlight</Trans></Button>
      </div>
      <div className="source-page-scroll source-block-scroll" ref={scrollRef}>
        {loading ? <p role="status"><Trans>Opening the text…</Trans></p> : null}
        <Menu open={passageMenuOpen} onOpenChange={setPassageMenuOpen} onAction={(value) => {
          if (value === 'highlight') void highlight();
          if (value === 'discuss' && passage !== null) onDiscussPassage?.({ kind: 'source-passage', sourceId: source.id, address: { block: passage.blockId }, quote: passage.exact });
        }}>
          <MenuContextTrigger
            className="source-block-list"
            disabled={passage === null}
            tabIndex={0}
            role="document"
            aria-label={t`Source text`}
            data-testid="source-block-list"
            onKeyDown={(event) => {
              if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
              if (passage === null) return;
              event.preventDefault();
              setPassageMenuOpen(true);
            }}
          >
            <div>
              {(blocks ?? []).map((block) => {
                const text = texts.get(block.id) ?? '';
                const hits = blockAnnotations.get(block.id) ?? [];
                const content = segments(text, hits).map((part, index) => part.id === undefined
                  ? <span key={index}>{part.text}</span>
                  : <mark key={index} data-annotation-id={part.id}>{part.text}</mark>);
                return block.heading !== undefined
                  ? <h4 key={block.id} data-block-id={block.id} data-heading={block.heading}>{content}</h4>
                  : <p key={block.id} data-block-id={block.id}>{content}</p>;
              })}
            </div>
          </MenuContextTrigger>
          <MenuContent className="source-passage-menu" aria-label={t`Selected passage`} anchor={passageAnchor}>
            <MenuItem value="highlight" disabled={annotationBusy} data-testid="source-passage-highlight"><Trans>Highlight</Trans></MenuItem>
            {onDiscussPassage === undefined ? null : <MenuItem value="discuss" data-testid="source-passage-discuss"><Trans>Discuss selection</Trans></MenuItem>}
          </MenuContent>
        </Menu>
      </div>
      <section className="source-annotations" aria-label={t`Source annotations`}>
        <h3><Trans>Annotations</Trans></h3>
        {annotations.length === 0 ? <p><Trans>No annotations yet.</Trans></p> : (
          <ol aria-label={t`Annotations`}>
            {annotations.map((annotation) => (
              <li key={annotation.id}>
                <blockquote>{annotation.anchor.exact}</blockquote>
                <div className="source-annotation-meta">
                  {'block' in annotation.anchor.address ? <span>{t`Block ${{ number: annotation.anchor.address.block.replace(/^b_/u, '') }}`}</span> : null}
                  <Button onClick={() => { if ('block' in annotation.anchor.address) scrollToBlock(annotation.anchor.address.block); }}><Trans>Go to passage</Trans></Button>
                  {onDiscussPassage === undefined || !('block' in annotation.anchor.address) ? null : (
                    <Button onClick={() => {
                      const address = annotation.anchor.address;
                      if ('block' in address) onDiscussPassage({ kind: 'source-passage', sourceId: source.id, address: { block: address.block }, quote: annotation.anchor.exact });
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
