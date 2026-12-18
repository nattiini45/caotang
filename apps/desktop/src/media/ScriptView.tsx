/**
 * The AV episode view (av-script.md §2 and §4). An episode document (`kind: 'av-script'`) opens here in place of the
 * prose editor: the Episode tab reads the parsed segments, cues, timings and runtime total; the Source tab edits the
 * Markdown body through the same autosave path as the prose editor. The idle save mints the line and cue ids the body
 * carries, so a line's id survives edits of its words.
 */

import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useDeferredValue, type ReactNode } from 'react';
import { SegmentedControl, SegmentedControlIndicator, SegmentedControlItem } from '@ui-sdk/react/segmented-control';

import { parseEpisode, readShowMeta, showFolderOf, speechRateOf } from '@caotang/script';
import { AUTOSAVE_DEBOUNCE_MS, type TreeNode } from '@caotang/store';
import { isolate } from '@caotang/i18n';

import type { ProjectSession } from '../app/session.js';
import { documentSaveState } from '../app/save-conflict.js';
import type { RevealRequest } from '../components/EditorPane.js';
import { DocumentModes } from '../components/DocumentModes.js';
import { useSession } from '../components/shared.js';
import { accessibleText } from '../i18n/accessible-text.js';
import { LineEditor } from './LineEditor.js';
import { avLineEditSections, replaceAvLineText } from './line-edit-model.js';
import { SourceField } from './SourceField.js';
import { avScriptSegments } from './source-decor.js';
import { useCodexEntries } from './hooks.js';
import { avCoverageByLineOf } from './coverage-model.js';
import { useMediaDocument } from './document-session.js';
import { saveLineOf } from './screenplay-model.js';

import './script-view.css';
import { episodeHasEstimate, caretAfterMint, episodeTextOnSave, scriptClock, segmentStartEstimates, unwrittenEpisodeFlushOf } from './script-view-model.js';
import { SegmentView, untimedSentence } from './script/ScriptReading.js';

/* lingui-set comment="The AV episode view. Interpolated values: title is the episode's own title; line is a source line number; message is a parser notice; rate, timed and total are numbers." */
export interface ScriptViewProps {
  readonly session: ProjectSession;
  readonly node: TreeNode;
  readonly reveal?: RevealRequest | null;
  readonly onRevealHandled?: () => void;
}

type Mode = 'episode' | 'lines' | 'source';
const NOOP = (): void => undefined;

export function ScriptView({ session, node, reveal = null, onRevealHandled = NOOP }: ScriptViewProps): ReactNode {
  useLingui();
  useSession(session);
  const docId = node.id;
  const [mode, setMode] = useState<Mode>('episode');
  const sourceRef = useRef<HTMLTextAreaElement>(null);
  const idle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const caretAt = useRef<number | null>(null);
  const stopIdle = (): void => {
    if (idle.current !== null) clearTimeout(idle.current);
    idle.current = null;
  };

  const codex = useCodexEntries(session);
  const show = showFolderOf(session.state, docId);
  const showRead = useMemo(() => readShowMeta(show?.showMeta), [show?.showMeta]);
  const vocabulary = showRead.meta.cueVocabulary;
  const vocabularyRef = useRef(vocabulary);
  useEffect(() => {
    vocabularyRef.current = vocabulary;
  }, [vocabulary]);
  // Leaving the view is a save point too: mint what the idle timer would have minted, then flush that body.
  const { draft, setDraft, rebase, viewRef } = useMediaDocument({
    session,
    docId,
    flushLineOf: unwrittenEpisodeFlushOf,
    reseat: true,
    onLeave: () => {
      stopIdle();
      const kept = episodeTextOnSave(draftRef.current, vocabularyRef.current);
      if (kept.text !== draftRef.current) session.autosave.noteEdit(docId, kept.text);
    },
    beforeApply: stopIdle,
  });
  const draftRef = useRef(draft);
  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);

  const deferred = useDeferredValue(draft);
  const parsed = useMemo(
    () => parseEpisode(deferred, { show: showRead.meta, codex }),
    [deferred, showRead.meta, codex],
  );
  const segments = useMemo(() => avScriptSegments(draft), [draft]);
  const lineSections = useMemo(() => avLineEditSections(draft, vocabulary), [draft, vocabulary]);
  const codexNames = useMemo(() => new Map(codex.map((entry) => [entry.id, entry.name])), [codex]);
  const coverageByLine = useMemo(() => avCoverageByLineOf(session.state, docId), [session.state, docId]);

  const mintInto = (text: string): string => {
    const kept = episodeTextOnSave(text, vocabularyRef.current);
    if (kept.text === text) return text;
    caretAt.current = caretAfterMint(text, kept.text, sourceRef.current?.selectionStart ?? text.length);
    setDraft(kept.text);
    session.autosave.noteEdit(docId, kept.text);
    return kept.text;
  };

  useLayoutEffect(() => {
    const at = caretAt.current;
    const field = sourceRef.current;
    if (at === null) return;
    caretAt.current = null;
    if (field === null) return;
    field.setSelectionRange(at, at);
  }, [draft]);

  const onLineEdit = (line: number, text: string): boolean => {
    const next = replaceAvLineText(draft, line, text, vocabularyRef.current);
    if (next === null) return false;
    onSourceChange(next);
    return true;
  };

  const onSourceChange = (text: string): void => {
    setDraft(text);
    if (idle.current !== null) clearTimeout(idle.current);
    idle.current = setTimeout(() => {
      idle.current = null;
      mintInto(text);
      // This timer is the pause's save point: when the mint replaced the pending body, flush it now instead of paying a second debounce.
      void session.autosave.flush(docId);
    }, AUTOSAVE_DEBOUNCE_MS);
    // The mint timer is armed first so its noteEdit replaces this pending body in the same pause: one write, not an untagged write followed by a tagged one.
    session.autosave.noteEdit(docId, text);
  };

  const revealHere = reveal !== null && reveal.docId === docId ? reveal : null;
  if (revealHere !== null && mode !== 'source') setMode('source');
  useLayoutEffect(() => {
    if (revealHere === null || mode !== 'source') return;
    const field = sourceRef.current;
    if (field === null) return;
    field.focus();
    field.setSelectionRange(revealHere.from, revealHere.to);
    onRevealHandled();
  }, [revealHere, mode, onRevealHandled]);

  const totalEstimate = episodeHasEstimate(parsed.segments);
  const startEstimates = segmentStartEstimates(parsed.segments);
  const save = session.autosave.status(docId);
  const rate = speechRateOf(showRead.meta);
  const notices = [...showRead.notices, ...parsed.notices.map((notice) => t`Line ${{ line: notice.line }}: ${{ message: notice.message }}`)];

  return (
    <section ref={viewRef} className="media-view av-view" data-editor-state={rebase.state} aria-label={accessibleText(t`Episode: ${{ title: isolate(node.title) }}`)}>
      <header className="media-head">
        <div>
          <p className="eyebrow"><Trans>AV episode</Trans></p>
          <h2 className="media-title">{node.title}</h2>
          {parsed.title === undefined || parsed.title === node.title ? null : <p className="muted av-parsed-title">{parsed.title}</p>}
        </div>
        <div className="media-controls">
          <p className="chip av-total" title={totalEstimate ? t`The total includes speech-rate estimates.` : t`Every timing in the total is declared.`}>
            {totalEstimate ? <span aria-hidden="true">≈</span> : null}{scriptClock(parsed.totals.seconds)}
            <span className="visually-hidden">{totalEstimate ? t`estimated total runtime` : t`total runtime`}</span>
          </p>
          <DocumentModes>
            <SegmentedControl
              aria-label={t`View of the episode`}
              className="segmented av-mode"
              value={mode}
              onValueChange={(next) => {
                if (next === 'episode' || next === 'lines' || next === 'source') setMode(next);
              }}
            >
              <SegmentedControlIndicator className="av-mode-indicator" />
              <SegmentedControlItem value="episode" className="segmented-item" title={t`The formatted episode, as it reads`}><Trans>Episode</Trans></SegmentedControlItem>
              <SegmentedControlItem value="lines" className="segmented-item" title={t`The script’s lines, one row each`}><Trans>Lines</Trans></SegmentedControlItem>
              <SegmentedControlItem value="source" className="segmented-item" title={t`The Markdown source, edited as text`}><Trans>Source</Trans></SegmentedControlItem>
            </SegmentedControl>
          </DocumentModes>
        </div>
      </header>

      <div className="av-layout">
        <div className="av-main">
          {mode === 'source' ? (
            <SourceField
              label={t`Episode source`}
              inputRef={sourceRef}
              inputClassName="sp-source av-source"
              value={draft}
              segments={segments}
              onChange={onSourceChange}
            />
          ) : mode === 'lines' ? (
            <div className="av-lines" aria-label={t`Episode lines`}>
              <LineEditor sections={lineSections} onEdit={onLineEdit} />
            </div>
          ) : (
            <article className="av-page" aria-label={t`Formatted episode`} lang={session.state.manifest.project.language} dir="auto">
              {parsed.segments.length === 0 ? (
                <p className="muted"><Trans>This episode is empty. Switch to Source and write a segment heading, such as ## Cold open.</Trans></p>
              ) : (
                parsed.segments.map((segment) => (
                  <SegmentView key={segment.id} segment={segment} startEstimated={startEstimates.has(segment.id)} codexNames={codexNames} coverageByLine={coverageByLine} />
                ))
              )}
            </article>
          )}
        </div>

        <aside className="av-side" aria-label={t`Episode timings and notices`}>
          <dl className="sp-readout">
            <div>
              <dt><Trans>Total runtime</Trans></dt>
              <dd>{totalEstimate ? '≈ ' : ''}{scriptClock(parsed.totals.seconds)}</dd>
            </div>
            <div>
              <dt><Trans>Timed segments</Trans></dt>
              <dd>{t`${{ timed: parsed.totals.timedCount }} of ${{ total: parsed.segments.length }}`}</dd>
            </div>
            <div>
              <dt><Trans>Speech rate</Trans></dt>
              <dd>{t`${{ rate }} words per minute`}</dd>
            </div>
          </dl>
          {parsed.totals.untimed.length === 0 ? null : <p className="field-note">{untimedSentence(parsed.totals.untimed.length)}</p>}
          {notices.length === 0 ? null : (
            <section className="inspector-section">
              <h3 className="field-label"><Trans>The reader kept these as written</Trans></h3>
              <ul className="findings">
                {notices.map((notice, index) => <li key={`${index}-${notice}`}>{notice}</li>)}
              </ul>
            </section>
          )}
        </aside>
      </div>

      <footer className="editor-status" aria-label={t`Episode status`}>
        <span className={`editor-save${documentSaveState(save) === 'conflict' ? ' load-banner' : ''}`} aria-live="polite" data-testid="document-save-state" data-state={documentSaveState(save)}>
          {saveLineOf(save)}
        </span>
      </footer>
    </section>
  );
}
