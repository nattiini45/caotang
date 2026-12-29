/**
 * The Sources centre view: the shelf list, PDF import and the reader's host. The import itself stays on the command bus; this view only
 * stages the writer's chosen files, dispatches the command and reads back the records the command published.
 */

import { Button } from '@ui-sdk/react/button';
import { Field, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { Listbox, ListboxItem } from '@ui-sdk/react/listbox';
import { Select, SelectContent, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@ui-sdk/react/select';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { SOURCE_LIMITS, type SourceAnnotation, sourceProjectionArtifactPath, type ResearchRecord } from '@caotang/sources';
import { readSourceFile } from '@caotang/store';

import type { SourcePassageAttachment } from '@caotang/harness';
import type { ProjectSession } from '../app/session.js';
import { formatBytes } from '../app/storage.js';
import { explain } from './actions.js';
import { lazyView } from './lazy-view.js';
import { EmptyState, useReport, useSession } from './shared.js';
import { countAnnotations, countPages, errorText, importOutcomeText, metadataLine, pageCount, sourceImportErrorText } from './source-shelf-format.js';
import { importedSourceRows, readableProjection, searchProjectionBlocks, searchProjectionPages, sourceKindOfFile, sourceShelfRows, type ShelfPassageHit, type SourceShelfFilter } from './source-shelf-model.js';
import type { SourcePassageRequest, SourcePassageTarget } from './SourceReader.js';
import type { RecordCitationView } from '../app/research-model.js';
import { ResearchRecordPane } from './ResearchRecordPane.js';

import './source-shelf.css';

/* lingui-set comment="The Sources shelf and PDF reader. count is a number of sources, pages or annotations." */

type Via = 'file' | 'drop' | 'import';

interface StagedItem {
  readonly stagingId: string;
  readonly fileName: string;
  readonly via: Via;
}

export { sourcesCatalogueReady } from './source-shelf-catalogue.js';

const SourceReader = lazyView(async () => ({ default: (await import('./SourceReader.js')).SourceReader }));
const SourceBlockReader = lazyView(async () => ({ default: (await import('./SourceBlockReader.js')).SourceBlockReader }));
const SourceInspector = lazyView(async () => ({ default: (await import('./SourceInspector.js')).SourceInspector }));

export interface SourceShelfProps {
  readonly session: ProjectSession;
  /** Hands a selected passage to the agent panel as a Discuss-selection attachment (sources-and-evidence.md §4). Nothing is sent. */
  readonly onDiscussPassage?: (attachment: SourcePassageAttachment) => void;
  /**
   * A citation chip's target from the agent panel (§5.2): the shelf selects the source and the reader opens at the
   * page. Each activation is a fresh object, so repeating the same citation still navigates; a target of a source no longer shelved is dropped.
   */
  readonly passageTarget?: SourcePassageTarget | null;
  /** Clears the accepted target in the workspace once the shelf has landed on it, so a later manual open of the shelf does not replay it. */
  readonly onPassageTargetConsumed?: ((target: SourcePassageTarget) => void) | undefined;
  /** Opens the Research record pane at one record (sources-and-evidence.md §6.3). */
  readonly recordTarget?: { readonly recordId: string; readonly serial: number } | null;
  /** *Continue from here*: hands a record to the agent panel without sending anything (§6.2). */
  readonly onContinueFromRecord?: (record: ResearchRecord) => void;
}

export function SourceShelf({ session, onDiscussPassage, passageTarget, onPassageTargetConsumed, recordTarget = null, onContinueFromRecord }: SourceShelfProps): ReactNode {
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
    if (selected === undefined) return;
    if ('page' in annotation.anchor.address) {
      passageSerial.current += 1;
      setPassageRequest({ serial: passageSerial.current, sourceId: selected.id, page: annotation.anchor.address.page + 1 });
    } else {
      passageSerial.current += 1;
      setPassageRequest({ serial: passageSerial.current, sourceId: selected.id, block: annotation.anchor.address.block });
    }
  };
  // A citation chip's target arrives from outside the shelf: answer it during render (react.dev's
  // adjust-state-when-props-change pattern, the reader's own answer to a passage request), selecting the source so
  // the reader mounts at the page. One the shelf no longer carries is dropped — the chip still renders, named by its id.
  // The state starts empty rather than at the target: the centre switch unmounts the shelf, so a target that arrives
  // while the writer is in the editor meets a fresh mount — and a fresh mount is exactly when the answer must happen.
  const [seenTarget, setSeenTarget] = useState<typeof passageTarget>(null);
  const [acceptedTarget, setAcceptedTarget] = useState<typeof passageTarget>(null);
  const acknowledgedTarget = useRef<typeof passageTarget>(null);
  if (passageTarget !== seenTarget) {
    setSeenTarget(passageTarget);
    if (passageTarget !== null && passageTarget !== undefined && sources.some((source) => source.id === passageTarget.sourceId)) {
      setSelectedId(passageTarget.sourceId);
      setPassageRequest({ ...passageTarget, serial: 0 });
      setAcceptedTarget(passageTarget);
    }
  }
  // Acknowledge an accepted target once, after mount or the prop change that brought it, so the workspace can clear it: the local
  // passage request stays for this landing, while a later manual opening of the shelf finds no target to replay.
  useEffect(() => {
    if (acceptedTarget === null || acceptedTarget === undefined) return;
    if (acknowledgedTarget.current === acceptedTarget) return;
    acknowledgedTarget.current = acceptedTarget;
    onPassageTargetConsumed?.(acceptedTarget);
  }, [acceptedTarget, onPassageTargetConsumed]);
  const [passageQuery, setPassageQuery] = useState('');
  const [passageHits, setPassageHits] = useState<readonly ShelfPassageHit[] | null>(null);
  const [passageTotal, setPassageTotal] = useState(0);
  const [searchingPassages, setSearchingPassages] = useState(false);
  const projectionCache = useRef(new Map<string, { readonly pages?: readonly { readonly lines: readonly string[] }[]; readonly blocks?: readonly { readonly id: string; readonly lines: readonly string[] }[] }>());
  const searchSources = async (): Promise<void> => {
    const wanted = passageQuery.trim();
    if (wanted === '' || searchingPassages) return;
    setSearchingPassages(true);
    try {
      const hits: ShelfPassageHit[] = [];
      let total = 0;
      const keep = (found: readonly ShelfPassageHit[]): void => {
        for (const hit of found) {
          total += 1;
          if (hits.length < 100) hits.push(hit);
        }
      };
      for (const source of sources) {
        if (source.text === undefined || source.file === undefined) continue;
        const key = `${source.id}:${source.text.sha256}`;
        let projection = projectionCache.current.get(key);
        if (projection === undefined) {
          const bytes = await readSourceFile(session.runtimeStore(), session.projectId, sourceProjectionArtifactPath(source));
          if (bytes === undefined) continue;
          try {
            const parsed = readableProjection(JSON.parse(new TextDecoder().decode(bytes)));
            if (parsed === null) continue;
            projection = { pages: parsed.pages ?? [], blocks: parsed.blocks ?? [] };
            projectionCache.current.set(key, projection);
          } catch {
            continue;
          }
        }
        keep(searchProjectionPages(source.id, projection.pages ?? [], wanted));
        keep(searchProjectionBlocks(source.id, projection.blocks ?? [], wanted));
      }
      setPassageTotal(total);
      setPassageHits(hits);
    } catch (error) {
      report({ text: errorText(error), tone: 'error' });
    } finally {
      setSearchingPassages(false);
    }
  };
  // A record's citation opens the same reader at its passage (sources-and-evidence.md §6.1, §6.3).
  const openRecordCitation = (citation: RecordCitationView): void => {
    if (!sources.some((source) => source.id === citation.sourceId)) return;
    setSelectedId(citation.sourceId);
    passageSerial.current += 1;
    if ('page' in citation) setPassageRequest({ serial: passageSerial.current, sourceId: citation.sourceId, page: citation.page, mark: { from: citation.start, to: citation.end, quote: citation.quote } });
    else setPassageRequest({ serial: passageSerial.current, sourceId: citation.sourceId, block: citation.block });
  };
  const openPassageHit = (hit: ShelfPassageHit): void => {
    if (!sources.some((source) => source.id === hit.sourceId)) return;
    setSelectedId(hit.sourceId);
    passageSerial.current += 1;
    if ('page' in hit.address) setPassageRequest({ serial: passageSerial.current, sourceId: hit.sourceId, page: hit.address.page + 1 });
    else setPassageRequest({ serial: passageSerial.current, sourceId: hit.sourceId, block: hit.address.block });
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
    report({ text: importOutcomeText(imported), tone: 'info' });
  }, [report, session]);

  const importFiles = useCallback(async (files: readonly File[], via: Via): Promise<void> => {
    if (files.length === 0 || busy !== null) return;
    const routed = files.flatMap((file) => {
      const kind = sourceKindOfFile(file);
      return kind === undefined ? [] : [{ file, kind }];
    });
    if (files.length > SOURCE_LIMITS.importBatchFiles || routed.length !== files.length || routed.some(({ file }) => file.size > SOURCE_LIMITS.originalBytes)) {
      report({ text: t`Choose PDF, plain-text, saved web page, ebook, RTF, Word or OpenDocument files, up to 20 at once and 32 MB each.`, tone: 'error' });
      return;
    }
    const staged: StagedItem[] = [];
    setBusy(files[0]?.name ?? null);
    try {
      for (const { file, kind } of routed) {
        setBusy(file.name);
        const bytes = new Uint8Array(await file.arrayBuffer());
        // The extension decides the reader the bytes go through, as the writer sees it in the file's name.
        const stagingId =
          kind === 'html' ? await session.stageSourceHtml(bytes)
          : kind === 'text' ? await session.stageSourceText(bytes)
          : kind === 'epub' ? await session.stageSourceEpub(bytes)
          : kind === 'rtf' ? await session.stageSourceRtf(bytes)
          : kind === 'docx' ? await session.stageSourceDocx(bytes)
          : kind === 'odt' ? await session.stageSourceOdt(bytes)
          : await session.stageSourcePdf(bytes);
        staged.push({ stagingId, fileName: file.name, via });
      }
      await finishImport(staged);
    } catch (error) {
      session.discardStagedSources(staged.map((item) => item.stagingId));
      report({ text: sourceImportErrorText(error), tone: 'error' });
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
        accept=".pdf,.txt,.text,.md,.html,.xhtml,.htm,.epub,.rtf,.docx,.odt,application/pdf,text/plain,application/epub+zip,application/rtf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.oasis.opendocument.text"
        hidden
        onChange={(event) => {
          const files = [...(event.currentTarget.files ?? [])];
          event.currentTarget.value = '';
          void importFiles(files, 'file');
        }}
      />
      <Trans>Drop a PDF, a plain-text file, a saved web page, an ebook, an RTF file, a Word file or an OpenDocument file here, or choose <Button onClick={() => fileInput.current?.click()}>Import a file</Button>.</Trans>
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
          <form className="source-passage-search" onSubmit={(event) => { event.preventDefault(); void searchSources(); }}>
            <Field>
              <FieldLabel><Trans>Find in all sources</Trans></FieldLabel>
              <Input value={passageQuery} disabled={searchingPassages} onChange={(event) => setPassageQuery(event.currentTarget.value)} />
            </Field>
          </form>
          {searchingPassages ? <p role="status"><Trans>Searching every source…</Trans></p> : null}
          {passageHits === null || searchingPassages ? null : passageHits.length === 0 ? (
            <p className="source-passage-hits-empty"><Trans>No passage matches.</Trans></p>
          ) : (
            <>
              {passageTotal <= passageHits.length ? null : <p>{t`First ${{ count: passageHits.length }} of ${{ total: passageTotal }} passages.`}</p>}
              <Listbox aria-label={t`Passages in all sources`} activation="manual" value={null} className="source-passage-hits" onValueChange={(value) => {
                if (typeof value !== 'string') return;
                const hit = passageHits[Number(value)];
                if (hit !== undefined) openPassageHit(hit);
              }}>
                {passageHits.map((hit, index) => {
                  const hitSource = sources.find((source) => source.id === hit.sourceId);
                  return (
                    <ListboxItem key={`${hit.sourceId}:${index}`} value={String(index)} className="source-passage-hit">
                      <span className="source-row-title">{hitSource?.title ?? hit.sourceId}</span>
                      <span className="source-row-meta">{'page' in hit.address ? t`Page ${{ number: hit.address.page + 1 }}` : t`Block ${{ number: hit.address.block.replace(/^b_/u, '') }}`} — {hit.snippet}</span>
                    </ListboxItem>
                  );
                })}
              </Listbox>
            </>
          )}
          {rows.length === 0 ? (
            sources.length === 0 ? (
              <EmptyState title={t`Nothing on the shelf yet.`}>
                <Trans>Import a PDF, a plain-text file, a saved web page, an ebook, an RTF file, a Word file or an OpenDocument file to keep its original file beside your project.</Trans>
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
              onValueChange={(value) => {
                const next = typeof value === 'string' ? value : null;
                // A manual switch leaves the landing request with the source it opened, so returning to that source
                // does not replay its empty-page note after the writer has annotated the page.
                if (next !== selected?.id) setPassageRequest(null);
                setSelectedId(next);
              }}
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
          selected.kind === 'pdf' ? (
            <SourceReader key={selected.id} session={session} source={selected} annotations={selectedAnnotations} passageRequest={passageRequest ?? undefined} onDiscussPassage={onDiscussPassage} />
          ) : (
            <SourceBlockReader key={selected.id} session={session} source={selected} annotations={selectedAnnotations} passageRequest={passageRequest ?? undefined} onDiscussPassage={onDiscussPassage} />
          )
        )}
        {selected === undefined ? null : <SourceInspector session={session} source={selected} annotations={selectedAnnotations} onGoToPassage={goToPassage} onDiscussPassage={onDiscussPassage} />}
        <ResearchRecordPane
          session={session}
          recordTarget={recordTarget}
          onOpenPassage={openRecordCitation}
          {...(onContinueFromRecord === undefined ? {} : { onContinueFromRecord })}
        />
      </div>
    </section>
  );
}
