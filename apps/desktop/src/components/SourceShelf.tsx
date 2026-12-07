/**
 * The Sources centre view: the shelf list, PDF import and the reader's host. The import itself stays on the command bus; this view only
 * stages the writer's chosen files, dispatches the command and reads back the records the command published.
 */

import { Button } from '@ui-sdk/react/button';
import { Field, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { Listbox, ListboxItem } from '@ui-sdk/react/listbox';
import { Select, SelectContent, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@ui-sdk/react/select';
import { plural, t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';

import { SOURCE_LIMITS, type SourceAnnotation } from '@caotang/sources';

import type { ProjectSession } from '../app/session.js';
import { formatBytes } from '../app/storage.js';
import { explain } from './actions.js';
import { lazyView } from './lazy-view.js';
import { EmptyState, useReport, useSession } from './shared.js';
import { countAnnotations, countPages, errorText, metadataLine, pageCount } from './source-shelf-format.js';
import { importedSourceRows, sourceShelfRows, type SourceShelfFilter } from './source-shelf-model.js';
import type { SourcePassageRequest } from './SourceReader.js';

import './source-shelf.css';

/* lingui-set comment="The Sources shelf and PDF reader. count is a number of sources, pages or annotations." */

type Via = 'file' | 'drop' | 'import';

interface StagedItem {
  readonly stagingId: string;
  readonly fileName: string;
  readonly via: Via;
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

export { sourcesCatalogueReady } from './source-shelf-catalogue.js';

const SourceReader = lazyView(async () => ({ default: (await import('./SourceReader.js')).SourceReader }));
const SourceInspector = lazyView(async () => ({ default: (await import('./SourceInspector.js')).SourceInspector }));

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
  const [filter, setFilter] = useState<SourceShelfFilter>({ kind: 'all' });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [retryItems, setRetryItems] = useState<readonly StagedItem[] | null>(null);
  const [passageRequest, setPassageRequest] = useState<SourcePassageRequest | null>(null);
  const passageSerial = useRef(0);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const rows = sourceShelfRows(sources, annotations, query, filter);
  const totalBytes = sources.reduce((total, source) => total + (source.bytes ?? 0), 0);
  const selected = sources.find((source) => source.id === selectedId) ?? rows[0]?.source;
  const selectedAnnotations = selected === undefined ? [] : annotations.filter((annotation) => annotation.sourceId === selected.id);
  const goToPassage = (annotation: SourceAnnotation): void => {
    if (!('page' in annotation.anchor.address) || selected === undefined) return;
    passageSerial.current += 1;
    setPassageRequest({ serial: passageSerial.current, sourceId: selected.id, page: annotation.anchor.address.page + 1 });
  };
  const filterTags = useMemo(() => [...new Set(sources.flatMap((source) => source.tags ?? []))].sort((left, right) => left.localeCompare(right)), [sources]);
  const filterValue = filter.kind === 'tag' ? `tag:${filter.tag}` : filter.kind;
  const filterOptions = filter.kind === 'tag' && !filterTags.includes(filter.tag) ? [filter.tag, ...filterTags] : filterTags;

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
      <div className="source-shelf-body" data-inspector={selected === undefined ? undefined : true}>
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
          <Select
            value={filterValue}
            onValueChange={(value) => {
              if (typeof value !== 'string') return;
              if (value === 'all' || value === 'no-annotations') setFilter({ kind: value });
              else if (value.startsWith('tag:')) setFilter({ kind: 'tag', tag: value.slice(4) });
            }}
          >
            <SelectLabel className="field-label"><Trans>Filter sources</Trans></SelectLabel>
            <SelectTrigger className="source-filter"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all"><Trans>All sources</Trans></SelectItem>
              <SelectItem value="no-annotations"><Trans>No annotations</Trans></SelectItem>
              {filterOptions.map((tag) => <SelectItem key={tag} value={`tag:${tag}`}>{tag}</SelectItem>)}
            </SelectContent>
          </Select>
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
          <SourceReader key={selected.id} session={session} source={selected} annotations={selectedAnnotations} passageRequest={passageRequest ?? undefined} />
        )}
        {selected === undefined ? null : <SourceInspector session={session} source={selected} annotations={selectedAnnotations} onGoToPassage={goToPassage} />}
      </div>
    </section>
  );
}
