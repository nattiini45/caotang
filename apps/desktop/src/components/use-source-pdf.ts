/**
 * Loading a source's PDF and the stored projection of its pages, and drawing the one page the reader is showing. The reader
 * (SourceReader.tsx) owns the page, zoom and canvas element; this hook owns the opened document, its projection and the drawn
 * page's viewport, and reports an unreadable file the same way the reader reports any other failure.
 */

import { useEffect, useState, type RefObject } from 'react';
import { t } from '@lingui/core/macro';

import { sourceProjectionArtifactPath, type Source } from '@caotang/sources';
import { readSourceFile } from '@caotang/store';

import type { ProjectSession } from '../app/session.js';
import { openSourcePdf, renderSourcePdfPage, type SourcePdfDocument, type SourcePdfViewport } from '../source-pdf/render.js';
import type { useReport } from './shared.js';
import { errorText } from './source-shelf-format.js';
import { readableProjection } from './source-shelf-model.js';

/* lingui-set comment="The Sources shelf's PDF reader." */

/** The stored projection of a source's pages, as the reader reads them. */
export type LoadedProjection = ReturnType<typeof readableProjection>;

export interface SourcePdfState {
  readonly pdfDocument: SourcePdfDocument | null;
  readonly projection: LoadedProjection | null;
  /** The projection hash of the source record whose PDF and projection were loaded together; null until a load lands. */
  readonly loadedSha: string | null;
  readonly viewport: SourcePdfViewport | null;
  readonly loading: boolean;
}

function projectionPath(source: Source): string | undefined {
  if (source.file === undefined || source.text === undefined) return undefined;
  return sourceProjectionArtifactPath(source);
}

export function useSourcePdf({
  source,
  session,
  report,
  page,
  zoom,
  canvas,
}: {
  readonly source: Source;
  readonly session: ProjectSession;
  readonly report: ReturnType<typeof useReport>;
  readonly page: number;
  readonly zoom: number;
  readonly canvas: RefObject<HTMLCanvasElement | null>;
}): SourcePdfState {
  // The document, its projection and the hash of the record that projection was read for land in one state update: a
  // reader comparing a citation span against the loaded text must never pair one record's hash with another projection.
  const [loadedPdf, setLoadedPdf] = useState<{ readonly source: Source | null; readonly pdfDocument: SourcePdfDocument; readonly projection: LoadedProjection | null; readonly sha: string | null } | null>(null);
  const [viewport, setViewport] = useState<SourcePdfViewport | null>(null);
  const [loading, setLoading] = useState(true);
  const pdfDocument = loadedPdf?.pdfDocument ?? null;
  const projection = loadedPdf?.projection ?? null;
  const loadedSha = loadedPdf?.sha ?? null;
  // A changed record closes the loaded file while its replacement loads, so no page is drawn until that one lands.
  const openDocument = loadedPdf?.source === source ? loadedPdf.pdfDocument : null;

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
        setLoadedPdf({ source, pdfDocument: opened, projection: loaded, sha: source.text?.sha256 ?? null });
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
      // The file closed here must not be drawn again if the same record returns before the next load lands (an undone rename).
      setLoadedPdf((held) => (held === null ? null : { ...held, source: null }));
      void opened?.destroy().catch(() => undefined);
    };
  }, [report, session, source]);

  useEffect(() => {
    const target = canvas.current;
    if (openDocument === null || target === null) return;
    let stale = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const box = await renderSourcePdfPage(openDocument, page, target, zoom);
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
  }, [page, openDocument, report, zoom, canvas]);

  return { pdfDocument, projection, loadedSha, viewport, loading };
}
