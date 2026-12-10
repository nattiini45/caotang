/**
 * The shared import preview (import-preview.md, issue #267): one dialog for every structured import, after the Twee and Script
 * import precedent. Nothing is written until **Import**; the import is one undo step (`binder.importTree`, or the source's own
 * command); the losses, the sanity flags and the passages that read like instructions to an AI are listed before it.
 *
 * Loaded on first use with the Import action (`ImportPreviewHost`), so the first load carries none of it.
 *
 * Layout, top to bottom: what was detected; the rule chips and the destination; the proposed binder (a `tree`) beside the text it
 * splits (virtualised: only the blocks in view are in the DOM, so 200,000 words scroll as smoothly as 2,000); the field mapping;
 * the codex rows; the reader's options; the report; Cancel and Import.
 */

/* lingui-set comment="Interpolated values: file is the imported file name; reason is the import failure message" */
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { plural, t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { isolate } from '@caotang/i18n';

import { createEmptyManifest, type RuntimeStore } from '@caotang/store';
import type { ProjectSession } from '../app/session.js';
import { createFolderProject, createProject, type Opened } from '../app/lifecycle.js';
import { pickDirectory } from '../app/fs-access.js';
import { nativeFoldersAvailable, pickNativeFolder } from '../app/native-folders.js';
import { formatCount } from '../i18n/locale.js';
import { explain } from '../components/actions.js';
import { useReport, useSession } from '../components/shared.js';
import { Modal, useModalDialog } from '../components/modal.js';
import {
  FIELD_TARGETS,
  NO_EDITS,
  addSplit,
  applyEdits,
  buildCommit,
  codexBatchRefusal,
  collisions,
  defaultCodexAnswer,
  editCount,
  findNode,
  headerLine,
  importedSentence,
  initialSettings,
  mergeWithNext,
  move,
  networkLabel,
  nodeAtBlock,
  removeSplit,
  rename,
  codexScanExtra,
  scanTree,
  sceneMappingLosses,
  toggleExcluded,
  unknownValues,
  visibleRows,
  type CodexAnswer,
  type FieldTarget,
  type PreviewCodexRow,
  type PreviewEdits,
  type PreviewHelpers,
  type PreviewPlan,
  type PreviewSettings,
  type ValueAnswer,
} from './model.js';
import { closeImportPreview, currentImportPreview, type OpenImportPreview } from './requests.js';
import { stepImportPreview, type ImportPreviewEvent, type ImportPreviewPhase } from './phase.js';
import { BinderPane, CODEX_TYPE_WORDS, FIELD_WORDS, RuleChips, TextPane, ValueAnswers, createsProject, importProjectName, valuesFor } from './preview-panes.js';
import './import-preview.css';

export default function ImportPreviewDialog({ session, store, onOpenProject, request, helpers }: { session: ProjectSession; store: RuntimeStore; onOpenProject: (opened: Opened) => void; request: OpenImportPreview; helpers: PreviewHelpers }): ReactNode {
  useLingui();
  useSession(session);
  const report = useReport();
  const { source } = request;
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  const [phase, setPhase] = useState<ImportPreviewPhase>(() => (source.load === undefined ? { kind: 'ready' } : { kind: 'loading', progress: t`Reading ${{ file: source.fileName }}…` }));
  const phaseRef = useRef(phase);
  const send = (event: ImportPreviewEvent): boolean => {
    const next = stepImportPreview(phaseRef.current, event);
    if (next === phaseRef.current) return false;
    phaseRef.current = next;
    setPhase(next);
    return true;
  };
  const [settings, setSettings] = useState<PreviewSettings>(() => (source.load === undefined ? initialSettings(source.chips(), source.options()) : { chips: {}, options: {} }));
  const [edits, setEdits] = useState<PreviewEdits>(NO_EDITS);
  const [pendingRule, setPendingRule] = useState<{ readonly id: string; readonly value: string } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [renaming, setRenaming] = useState<string | null>(null);
  const [destination, setDestination] = useState('manuscript');
  const [projectName, setProjectName] = useState('');
  const [mapping, setMapping] = useState<Record<string, FieldTarget>>({});
  const [statusAnswers, setStatusAnswers] = useState<Record<string, ValueAnswer>>({});
  const [labelAnswers, setLabelAnswers] = useState<Record<string, ValueAnswer>>({});
  const [codexAnswers, setCodexAnswers] = useState<Record<string, CodexAnswer>>({});
  const [codexTypes, setCodexTypes] = useState<Record<string, string>>({});
  const [scrollTo, setScrollTo] = useState<{ readonly block: number; readonly seq: number } | null>(null);
  const abort = useRef<AbortController | null>(null);
  const [readVersion, setReadVersion] = useState(0);
  const [readFailure, setReadFailure] = useState<{ readonly settings: PreviewSettings; readonly message: string } | null>(null);
  const [retryVersion, setRetryVersion] = useState(0);
  const [preparedSettings, setPreparedSettings] = useState<PreviewSettings | null>(null);
  const readSeq = useRef(0);

  useModalDialog(ref);

  // The reader runs once, with a progress line and a cancel; the dialog opens on its result.
  useEffect(() => {
    if (source.load === undefined) return;
    const controller = new AbortController();
    abort.current = controller;
    source
      .load((progress) => {
        if (!controller.signal.aborted) send({ type: 'progress', progress });
      }, controller.signal)
      .then(() => {
        if (controller.signal.aborted) return;
        const initial = initialSettings(source.chips(), source.options());
        setPreparedSettings(initial);
        setSettings(initial);
        setMapping(Object.fromEntries((source.fields?.() ?? []).map((field) => [field.key, field.suggested ?? 'ignore'])));
        send({ type: 'loaded' });
      })
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return;
        send({ type: 'load-failed', message: failure instanceof Error ? failure.message : String(failure) });
      });
    return () => controller.abort();
  }, [source]);

  const ready = phase.kind === 'ready' || phase.kind === 'committing' || phase.kind === 'commit-failed';
  const committing = phase.kind === 'committing';

  // A reader that runs in a Worker (#390) reads each new setting off the main thread before the plan re-runs. `reading` is derived from
  // the source's own cache: the first read happened in load, so the default settings are already prepared and nothing flashes; a reader
  // chip or option change names an unprepared key, shows Reading…, and the effect below reads it. The version bump (in the async
  // callback only) re-renders once the read lands, so the derived `reading` flips back and the plan re-runs.
  const reading = ready && source.prepare !== undefined && (source.prepared?.(settings) ?? true) === false && readFailure?.settings !== settings;
  useEffect(() => {
    if (!ready || source.prepare === undefined) return;
    if (source.prepared?.(settings) === true) return;
    const controller = new AbortController();
    const seq = ++readSeq.current;
    const settle = (): void => {
      if (seq !== readSeq.current || controller.signal.aborted) return;
      setPreparedSettings(settings);
      setReadVersion((version) => version + 1);
    };
    const fail = (failure: unknown): void => {
      if (seq !== readSeq.current || controller.signal.aborted) return;
      // A failed re-read must not leave the preview on Reading…: the dialog names the failure and offers a retry.
      setReadFailure({ settings, message: failure instanceof Error ? failure.message : String(failure) });
      setReadVersion((version) => version + 1);
    };
    source.prepare(settings, controller.signal).then(settle, fail);
    return () => controller.abort();
  }, [source, settings, ready, retryVersion]);

  // The preview's Worker (if any) is released when the dialog goes away, including when a newer import replaces it.
  useEffect(() => () => source.dispose?.(), [source]);

  // A failed re-read names the failure and keeps the last prepared settings' plan, so the preview is never stranded on
  // Reading… and never shows an empty document under the new chip (#600); a retry re-runs the read.
  const failedRead = ready && readFailure !== null && readFailure.settings === settings;
  const retryRead = (): void => {
    setReadFailure(null);
    setRetryVersion((version) => version + 1);
  };
  const plan: PreviewPlan | null = useMemo(() => {
    // readVersion advances when an off-thread read lands, so the source's cached document for these settings is fresh.
    void readVersion;
    if (!ready || reading) return null;
    const shown = failedRead && preparedSettings !== null ? preparedSettings : settings;
    return source.plan(shown, edits.overrides);
  }, [ready, reading, source, settings, edits.overrides, readVersion, failedRead, preparedSettings]);
  const shown = useMemo(() => (plan === null ? [] : applyEdits(plan.tree, edits)), [plan, edits]);
  const rows = useMemo(() => visibleRows(shown, collapsed), [shown, collapsed]);
  const extraScan = useMemo(() => (ready ? (source.scanExtra?.(settings) ?? []) : []), [ready, source, settings]);
  // A source's rows can depend on the settings (the CSV/TSV import's mode and column roles), and readVersion lands the
  // Worker read they are mapped from, so both are inputs even though the source method hides that dependency.
  const codexRows: readonly PreviewCodexRow[] = useMemo(() => {
    void settings;
    void readVersion;
    return ready ? (source.codexRows?.(settings) ?? []) : [];
  }, [ready, source, settings, readVersion]);
  const newProject = createsProject(destination);
  const held = useMemo(() => newProject ? [] : (session.state.manifest.codex ?? []).flatMap((entry) => [entry.name, ...entry.aliases]), [session.state.manifest.codex, newProject]);
  const colliding = useMemo(() => collisions(codexRows, held), [codexRows, held]);
  // What each codex row will do, the same answers Import sends: a row that starts skipped is not imported text.
  const codexDecided = useMemo(() => Object.fromEntries(codexRows.map((row) => [row.id, codexAnswers[row.id] ?? defaultCodexAnswer(row.id, colliding, row.initialAction)])), [codexRows, codexAnswers, colliding]);
  const answerRefusal = useMemo(() => codexBatchRefusal(codexRows, codexDecided), [codexRows, codexDecided]);
  const commitRefusal = plan?.refusal ?? answerRefusal;
  // A codex description and page are imported text too, so they are scanned beside the tree's bodies, notes and synopses (#54).
  const scan = useMemo(() => scanTree(shown, helpers, [...extraScan, ...codexScanExtra(codexRows, codexDecided)]), [shown, helpers, extraScan, codexRows, codexDecided]);
  const fields = ready ? (source.fields?.() ?? []) : [];
  const freshVocabulary = useMemo(() => createEmptyManifest('import').vocabulary, []);
  const vocabulary = newProject ? freshVocabulary : session.state.manifest.vocabulary;
  const statusValues = useMemo(() => valuesFor(shown, mapping, 'status'), [shown, mapping]);
  const labelValues = useMemo(() => valuesFor(shown, mapping, 'label'), [shown, mapping]);
  const unknownStatuses = unknownValues(statusValues, vocabulary.statuses);
  const unknownLabels = unknownValues(labelValues, vocabulary.labels);
  const sceneLosses = useMemo(() => sceneMappingLosses(shown, edits, mapping, newProject ? [] : (session.state.manifest.codex ?? []), codexRows, codexDecided), [shown, edits, mapping, newProject, session.state.manifest.codex, codexRows, codexDecided]);
  const folders = session.state.manifest.tree.filter((node) => node.type === 'folder' && node.parentId === 'manuscript' && node.kind === undefined);

  const close = (committed: boolean): void => {
    if (!send({ type: committed ? 'committed' : 'cancel' })) return;
    abort.current?.abort();
    ref.current?.close();
    closeImportPreview(committed, request.id);
  };

  // Settings only leave the dialog through this helper, so the settings a failed re-read was asked for are never the
  // ones `preparedSettings` keeps: the fallback plan stays the last one the reader actually prepared (#600).
  const applySettings = (change: (current: PreviewSettings) => PreviewSettings): void => {
    if (source.prepared?.(settings) === true) setPreparedSettings(settings);
    setSettings(change);
  };
  const changeRule = (id: string, value: string, keep: boolean): void => {
    applySettings((current) => ({ ...current, chips: { ...current.chips, [id]: value } }));
    if (!keep) setEdits(NO_EDITS);
    setPendingRule(null);
  };

  const askRule = (id: string, value: string): void => {
    if (editCount(edits) === 0) changeRule(id, value, true);
    else setPendingRule({ id, value });
  };

  const select = (nodeId: string): void => {
    setSelected(nodeId);
    const node = findNode(shown, nodeId);
    if (node !== undefined) setScrollTo((current) => ({ block: node.startBlock, seq: (current?.seq ?? 0) + 1 }));
  };

  const failCommit = (message: string): void => {
    if (currentImportPreview()?.id === request.id) send({ type: 'commit-failed', message });
    else report({ text: t`The import of “${{ file: isolate(source.fileName) }}” could not be finished: ${{ reason: message }}`, tone: 'error' });
  };

  const makeProject = async (): Promise<Opened | null> => {
    const title = projectName.trim() === '' ? importProjectName(source) : projectName.trim();
    if (destination === 'new-browser') {
      const created = await createProject(store, title);
      return { session: created, notices: [], droppedFields: [], copiedFrom: null };
    }
    const root = nativeFoldersAvailable() ? await pickNativeFolder('empty') : await pickDirectory('readwrite');
    if (root === null) return null;
    const outcome = await createFolderProject(store, root, title);
    if (outcome.kind !== 'opened') throw new Error(t`The new project folder could not be opened.`);
    return outcome.opened;
  };

  const commit = async (): Promise<void> => {
    if (plan === null || commitRefusal !== undefined || !send({ type: 'commit' })) return;
    let opened: Opened | null = null;
    const releaseOpened = async (): Promise<void> => {
      if (opened === null) return;
      await opened.session.closeSafely().catch(() => undefined);
      opened = null;
    };
    try {
      let target = session;
      if (source.commit !== undefined) {
        if (newProject) {
          opened = await makeProject();
          if (opened === null) {
            send({ type: 'commit-failed', message: t`No folder was chosen, so nothing was written.` });
            return;
          }
          target = opened.session;
        }
        const done = await source.commit(plan, target);
        if (!done.ok) {
          await releaseOpened();
          failCommit(done.message);
          return;
        }
        const current = currentImportPreview()?.id === request.id;
        const completion = done.message ?? t`Imported “${{ file: isolate(source.fileName) }}”.`;
        if (opened === null) {
          if (done.message !== undefined || !current) report({ text: completion, tone: 'info' });
          if (current) close(true);
        } else if (current) {
          close(true);
          onOpenProject({ ...opened, notices: [...opened.notices, completion] });
        } else {
          report({ text: completion, tone: 'info' });
        }
        return;
      }
      const pictures = source.picturesOption === undefined || settings.options[source.picturesOption] === true ? (source.pictures?.() ?? []) : [];
      const built = buildCommit({
        plan,
        edits,
        destination: newProject ? 'manuscript' : destination,
        mapping,
        statuses: vocabulary.statuses,
        labels: vocabulary.labels,
        statusAnswers,
        labelAnswers,
        termColors: source.termColors?.(),
        codexRows: codexRows.map((row) => ({ ...row, type: codexTypes[row.id] ?? row.type })),
        codexAnswers: codexDecided,
        codexHeld: held,
        pictures,
      }, helpers);
      if (built.params.nodes.length === 0 && (built.params.codex?.entries.length ?? 0) + (built.params.codex?.pages?.length ?? 0) === 0) {
        send({ type: 'commit-failed', message: t`Everything is left out, so there is nothing to import. Tick at least one document or codex row.` });
        return;
      }
      if (built.unkept.length > 0) {
        const titles = built.unkept.map((title) => `“${title}”`).join(', ');
        const leaveOut = plural({ count: built.unkept.length }, { one: 'it', other: 'them' });
        send({ type: 'commit-failed', message: t`${titles} would not come back unchanged from a save, so nothing was imported. Leave ${leaveOut} out and import again.` });
        return;
      }
      if (newProject) {
        opened = await makeProject();
        if (opened === null) {
          send({ type: 'commit-failed', message: t`No folder was chosen, so nothing was written.` });
          return;
        }
        target = opened.session;
      }
      if (built.params.nodes.some((node) => node.sceneMeta !== undefined) && target.coherenceFile() === undefined) {
        await releaseOpened();
        send({ type: 'commit-failed', message: t`This import carries timeline declarations, but no findings file is open for this project. Reopen the project and import again; nothing was written.` });
        return;
      }
      const result = await target.importTree(built.params, built.pictures);
      if (!result.ok) {
        await releaseOpened();
        failCommit(explain(result.error));
        return;
      }
      const scanned = scan.sentence(source.fileName);
      const completion = [importedSentence(source.fileName, built), ...(scanned === undefined ? [] : [scanned])].join(' ');
      const current = currentImportPreview()?.id === request.id;
      if (opened === null) {
        report({ text: completion, tone: 'info' });
        if (current) close(true);
      } else if (current) {
        close(true);
        onOpenProject({ ...opened, notices: [...opened.notices, completion] });
      } else {
        report({ text: completion, tone: 'info' });
      }
    } catch (failure: unknown) {
      await releaseOpened();
      failCommit(failure instanceof Error ? failure.message : String(failure));
    }
  };

  const importLabel = plan === null ? t`Import` : (source.importLabel?.(plan, settings) ?? t`Import ${plural({ chapters: plan.counts.chapters }, { one: '# chapter', other: '# chapters' })}`);
  const scanSentence = plan === null ? '' : plural({ count: scan.total }, { one: '# passage reads like instructions to an AI.', other: '# passages read like instructions to an AI.' });
  const manualEdits = plural({ count: editCount(edits) }, { one: '# manual edit', other: '# manual edits' });
  const keepThem = plural({ count: editCount(edits) }, { one: 'it', other: 'them' });
  const sourceReport = plan === null ? [] : (source.report?.(plan) ?? []);

  return (
    <Modal
      ref={ref}
      className="confirm import-preview"
      data-state={phase.kind}
      aria-busy={committing}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        close(false);
      }}
    >
      <div className="confirm-body import-preview-body">
        <h2 id={titleId}>{source.title}</h2>
        {phase.kind === 'loading' ? (
          <p className="import-preview-progress" role="status" aria-live="polite">
            {phase.progress}
          </p>
        ) : null}
        {phase.kind === 'failed' ? (
          <p className="import-preview-error" role="alert">
            <Trans>{{ name: source.fileName }} could not be read: {{ message: phase.message }}</Trans>
          </p>
        ) : null}
        {ready && reading ? (
          <p className="import-preview-progress" role="status" aria-live="polite">
            {t`Reading…`}
          </p>
        ) : null}
        {failedRead ? (
          <p className="import-preview-error" role="alert">
            <Trans>The settings could not be re-read: {{ message: readFailure.message }}</Trans>{' '}
            <button type="button" className="button" onClick={retryRead}>
              {t`Try again`}
            </button>
          </p>
        ) : null}
        {plan !== null ? (
          <>
            {source.intro === undefined ? null : <p className="import-preview-intro">{source.intro}</p>}
            <p className="import-preview-detected" role="status" aria-live="polite">
              <Trans>Detected: {{ detected: headerLine(plan.counts, codexRows.length) }}</Trans>
            </p>

            <RuleChips source={source} settings={settings} onChange={askRule} destination={destination} folders={folders} onDestination={setDestination} projectName={projectName} onProjectName={setProjectName} customCommit={source.commit !== undefined} fixed={source.fixedDestination?.(settings)} />
            {pendingRule === null ? null : (
              <div className="import-preview-ask" role="group" aria-label={t`Keep your manual edits?`}>
                <p>
                  <Trans>You made {manualEdits}. Keep {keepThem} with the new rule?</Trans>
                </p>
                <button type="button" className="button" onClick={() => changeRule(pendingRule.id, pendingRule.value, true)}>
                  <Trans>Keep my edits</Trans>
                </button>
                <button type="button" className="button" onClick={() => changeRule(pendingRule.id, pendingRule.value, false)}>
                  <Trans>Discard them</Trans>
                </button>
                <button type="button" className="button is-quiet" onClick={() => setPendingRule(null)}>
                  <Trans>Keep the old rule</Trans>
                </button>
              </div>
            )}

            <div className="import-preview-panes">
              <BinderPane
                readOnly={source.readOnly === true}
                rows={rows}
                tree={shown}
                edits={edits}
                selected={selected}
                renaming={renaming}
                onSelect={select}
                onToggleCollapsed={(id) =>
                  setCollapsed((current) => {
                    const next = new Set(current);
                    if (next.has(id)) next.delete(id);
                    else next.add(id);
                    return next;
                  })
                }
                onRename={(id) => setRenaming(id)}
                onRenamed={(id, title) => {
                  setRenaming(null);
                  if (title !== '') setEdits((current) => rename(current, id, title));
                }}
                onExclude={(id) => setEdits((current) => toggleExcluded(current, id))}
                onMerge={(id) => setEdits((current) => mergeWithNext(current, plan.tree, id))}
                onMove={(id, by) => setEdits((current) => move(current, plan.tree, id, by))}
              />
              <TextPane
                readOnly={source.readOnly === true}
                blocks={plan.blocks}
                markers={plan.markers}
                scrollTo={scrollTo}
                onRemoveSplit={(block) => setEdits((current) => removeSplit(current, block))}
                onAddSplit={(block, kind) => setEdits((current) => addSplit(current, block, kind))}
                onSelectBlock={(block) => {
                  const node = nodeAtBlock(shown, block);
                  if (node !== undefined) setSelected(node.id);
                }}
              />
            </div>

            {source.grid === undefined || plan === null ? null : (
              <section className="import-preview-section" aria-label={t`Rows`}>
                <h3><Trans>Rows</Trans></h3>
                <table className="import-preview-table import-preview-grid">
                  <thead>
                    <tr>
                      {source.grid(settings).columns.map((column) => (
                        <th key={column.key}>
                          <div>{column.label}</div>
                          {column.chipId === undefined || column.options === undefined ? null : (
                            <select aria-label={t`Column ${{ column: column.label }} becomes`} value={column.value} onChange={(event) => askRule(column.chipId as string, event.currentTarget.value)}>
                              {column.options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                            </select>
                          )}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>{source.grid(settings).rows.map((row, index) => <tr key={index}>{row.map((cellValue, cellIndex) => <td key={cellIndex}>{cellValue}</td>)}</tr>)}</tbody>
                </table>
              </section>
            )}
            {fields.length === 0 ? null : (
              <section className="import-preview-section" aria-label={t`Fields`}>
                <h3><Trans>Fields</Trans></h3>
                <table className="import-preview-table">
                  <tbody>
                    {fields.map((field) => (
                      <tr key={field.key}>
                        <th scope="row">{field.key}</th>
                        <td className="import-preview-muted">
                          {plural({ count: field.count }, { one: '# value', other: '# values' })}
                          {field.samples.length === 0 ? '' : t`, e.g. ${{ samples: field.samples.slice(0, 2).join(', ') }}`}
                        </td>
                        <td>
                          <select
                            aria-label={t`Field ${{ key: field.key }} becomes`}
                            value={mapping[field.key] ?? 'ignore'}
                            onChange={(event) => {
                              const value = event.currentTarget.value as FieldTarget;
                              setMapping((current) => ({ ...current, [field.key]: value }));
                            }}
                          >
                            {FIELD_TARGETS.map((target) => (
                              <option key={target} value={target}>
                                {FIELD_WORDS[target]()}
                              </option>
                            ))}
                          </select>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <ValueAnswers kind="status" values={unknownStatuses} terms={vocabulary.statuses} answers={statusAnswers} onAnswer={(value, answer) => setStatusAnswers((current) => ({ ...current, [value]: answer }))} />
                <ValueAnswers kind="label" values={unknownLabels} terms={vocabulary.labels} answers={labelAnswers} onAnswer={(value, answer) => setLabelAnswers((current) => ({ ...current, [value]: answer }))} />
              </section>
            )}

            {codexRows.length === 0 ? null : (
              <section className="import-preview-section" aria-label={t`Codex rows`}>
                <h3><Trans>Codex</Trans></h3>
                <table className="import-preview-table">
                  <tbody>
                    {codexRows.map((row) => {
                      const answer = codexAnswers[row.id] ?? defaultCodexAnswer(row.id, colliding, row.initialAction);
                      return (
                        <tr key={row.id}>
                          <th scope="row">
                            {row.name}
                            {colliding.has(row.id) ? <span className="import-preview-warn"><Trans> already in the codex</Trans></span> : null}
                            {row.includePolicy === 'manual' ? <span className="import-preview-warn"><Trans> — Manual: never sent by detection alone</Trans></span> : null}
                          </th>
                          <td>
                            <select aria-label={t`Type of ${{ name: row.name }}`} value={codexTypes[row.id] ?? row.type} onChange={(event) => {
                              const value = event.currentTarget.value;
                              setCodexTypes((current) => ({ ...current, [row.id]: value }));
                            }}>
                              {Object.entries(CODEX_TYPE_WORDS).map(([type, word]) => (
                                <option key={type} value={type}>
                                  {word()}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td>
                            <select
                              aria-label={t`What to do with ${{ name: row.name }}`}
                              value={answer.action}
                              onChange={(event) => {
                                const action = event.currentTarget.value as CodexAnswer['action'];
                                const next: CodexAnswer = action === 'rename' ? { action, name: `${row.name} (imported)` } : { action };
                                setCodexAnswers((current) => ({ ...current, [row.id]: next }));
                              }}
                            >
                              <option value="import" disabled={colliding.has(row.id)}>
                                <Trans>Import</Trans>
                              </option>
                              <option value="skip"><Trans>Skip</Trans></option>
                              <option value="rename"><Trans>Rename</Trans></option>
                              <option value="page" disabled={row.page === undefined}>
                                <Trans>Import as page only</Trans>
                              </option>
                            </select>
                            {answer.action === 'rename' ? (
                              <input
                                type="text"
                                aria-label={t`New name for ${{ name: row.name }}`}
                                value={answer.name}
                                onChange={(event) => {
                                  const name = event.currentTarget.value;
                                  setCodexAnswers((current) => ({ ...current, [row.id]: { action: 'rename', name } }));
                                }}
                              />
                            ) : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </section>
            )}

            {source.options().length === 0 ? null : (
              <fieldset className="import-preview-section import-preview-options">
                <legend><Trans>Options</Trans></legend>
                {source.options().map((option) => (
                  <label key={option.id}>
                    <input
                      type="checkbox"
                      checked={settings.options[option.id] ?? false}
                      onChange={(event) => {
                        const checked = event.currentTarget.checked;
                        applySettings((current) => ({ ...current, options: { ...current.options, [option.id]: checked } }));
                      }}
                    />
                    {networkLabel(option)}
                    {option.detail === undefined ? null : (
                      <>
                        {' '}
                        <span className="import-preview-muted">{option.detail}</span>
                      </>
                    )}
                  </label>
                ))}
              </fieldset>
            )}

            <section className="import-preview-section import-preview-report" aria-label={t`Report`}>
              <h3><Trans>Report</Trans></h3>
              {sourceReport.map((list) => (
                <div key={list.label}>
                  {list.heading === '' ? null : <h4>{list.heading}</h4>}
                  <ul aria-label={list.label}>
                    {list.lines.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                </div>
              ))}
              {plan.losses.length + sceneLosses.length === 0 ? null : (
                <ul aria-label={t`What the import cannot keep`}>
                  {[...plan.losses, ...sceneLosses].map((loss) => (
                    <li key={`${loss.message}-${loss.blockIndex ?? ''}`}>
                      {loss.count === undefined ? '' : `${formatCount(loss.count)} × `}
                      {loss.message}
                    </li>
                  ))}
                </ul>
              )}
              {plan.flags.length === 0 ? null : (
                <ul aria-label={t`Checks`}>
                  {plan.flags.map((flag) => (
                    <li key={flag.message}>
                      ⚠ {flag.message}{' '}
                      {flag.fix === undefined ? null : (
                        <button
                          type="button"
                          className="button is-quiet"
                          onClick={() => {
                            const fix = flag.fix?.overrides ?? {};
                            setEdits((current) => ({
                              ...current,
                              overrides: {
                                noSplit: [...current.overrides.noSplit, ...(fix.noSplit ?? [])],
                                sceneAt: [...current.overrides.sceneAt, ...(fix.sceneAt ?? [])],
                                chapterAt: [...current.overrides.chapterAt, ...(fix.chapterAt ?? [])],
                              },
                            }));
                          }}
                        >
                          {flag.fix.label}
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {scan.total === 0 ? (
                <p className="import-preview-muted"><Trans>No passage reads like instructions to an AI.</Trans></p>
              ) : (
                <>
                  <p>
                    <Trans>{scanSentence} The text is imported as it is; read it before you ask the agent to work from it.</Trans>
                  </p>
                  <ul aria-label={t`Passages that read like instructions to an AI`}>
                    {scan.rows.map((row, index) => (
                      <li key={`${row.nodeId}-${index}`}>
                        {row.nodeId === '' ? (
                          row.where
                        ) : (
                          <button type="button" className="button is-quiet" onClick={() => select(row.nodeId)}>
                            {row.where}
                          </button>
                        )}
                        : “{row.excerpt}”
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </section>
          </>
        ) : null}
        <div className="confirm-actions">
          {committing ? <p className="import-preview-progress" role="status" aria-live="polite" style={{ flexBasis: '100%', margin: 0 }}>{t`Importing… Please wait for the import to finish.`}</p> : null}
          {phase.kind !== 'commit-failed' ? null : (
            <p className="import-preview-error" role="alert" style={{ flexBasis: '100%', margin: 0 }}>
              {phase.message}
            </p>
          )}
          {commitRefusal === undefined ? null : (
            <p className="import-preview-error" role="alert" style={{ flexBasis: '100%', margin: 0 }}>
              {commitRefusal}
            </p>
          )}
          {plan === null ? null : (
            <button type="button" className="button is-primary" disabled={committing || pendingRule !== null || commitRefusal !== undefined} onClick={() => void commit()}>
              {importLabel}
            </button>
          )}
          <button type="button" className="button" autoFocus disabled={committing} onClick={() => close(false)}>
            <Trans>Cancel</Trans>
          </button>
        </div>
      </div>
    </Modal>
  );
}
