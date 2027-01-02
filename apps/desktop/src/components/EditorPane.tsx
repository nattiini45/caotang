/**
 * The editor pane — ui-modules §1's "editor pane (focus doc)". It mounts the live editor (`@caotang/editor/tiptap`, editor-engine
 * §4) on the open document, and the writer's words reach the store only through the session's autosave (editor-engine §9).
 *
 * ## Who writes what
 *
 * The editor is handed the session's autosave at mount. Each user edit is noted there, its 800 ms window is the autosave's,
 * and its write is the session's `doc.write`. The pane never writes a body. What the pane owns is what only a view can own:
 * the host element, the load banner (editor-engine §3.3 and §5, once per load), the status line, the word count, the session
 * target, and the ghost bar that answers an agent draft (editor-engine §8).
 *
 * The note the editor makes carries the body as a **producer** (editor-engine §9): §9's pipeline puts the
 * body in the write, not in the keystroke, so the editor's text is read when the window flushes rather than
 * on every keystroke. The editor offers that producer itself, so the pane hands it the session's autosave
 * as it is.
 *
 * ## Store to editor
 *
 * The store moves a document in two ways. A write from this session moves it to the revision the editor already holds, so
 * there is nothing to do but tell the editor its revision (`setRevision`). Anything else (an undo, a restore, an agent apply)
 * replaces the body, and the editor takes it with `setContent`, outside the user's undo history (editor-engine §7, lane 2).
 *
 * An agent apply the controller recorded (`consumeApply`) is the one replacement that can take another road: with Settings > Writing set to
 * mark the changes for review, the editor shows it as marks over the saved text (`showAgentEdit`, editor-engine §15) and the review bar
 * resolves them. The store already holds the text when the marks appear.
 *
 * ## A stored review
 *
 * A document the manifest holds a pending review for (review.md, issue #439) shows it in place when its editor mounts: an entry that no
 * longer matches the stored body is re-anchored and written back first, then the rejected text goes on screen with the difference to the
 * stored body marked. While the marks are on screen the pane keeps the entry true, writing it again through `review.set` whenever what
 * is pending changes — the one command the pane dispatches. A document with no entry never loads the review layer (`stored-review.ts`).
 *
 * The review bar belongs to whatever marks are on screen, so a stored review is settled the way an agent edit is, with no agent controller
 * and whatever the mode: its six controls are the editor's own review calls, and only a resolution call rewrites the entry. An agent edit
 * that lands while such marks are on screen replaces the text and leaves the entry as the manifest holds it.
 *
 * The mount and teardown (`editor-mount.ts`), the passage menu (`editor-passage.tsx`) and the status line (`editor-status.tsx`)
 * live in modules of their own.
 */

import { messageOf } from '@caotang/ids';
import type { ManuscriptPassageAttachment } from '@caotang/harness';
import type { ReviewState } from '@caotang/editor';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { lazy, Suspense, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { t } from '@lingui/core/macro';
import { documentSaveState } from '../app/save-conflict.js';
import { keyboardLayoutStore, shortcutLabel } from '../app/keymap.js';
import {
  LoadSupersededError,
  type FootnoteOrphan,
  type LoadResult,
  type TiptapEditorInstance,
} from '@caotang/editor/tiptap';
import { countBody, getBody, getRevision } from '@caotang/store';

import { activeAppDb } from '../app/app-db.js';
import { nodeById } from '../app/binder-model.js';
import { publishEditorCaret, type EditorCaret } from '../app/editor-selection.js';
import { publishEditorReady } from '../app/editor-ready.js';
import type { AgentController, AgentSnapshot } from '../app/agent.js';
import { takePending } from '../app/review-notice.js';
import { droppedNotice, pendingNotice, unresolvedNotice } from '../app/review-text.js';
import type { ProjectSession } from '../app/session.js';
import type { AgentEditMode } from '../app/settings.js';
import { createStoredReviewQueue, resolutionGate, startStoredReview, type StoredReviewQueue, type StoredReviewWatch } from '../app/stored-review.js';
import { registerSelectionReader } from '../app/test-hook.js';
import type { TargetProgress } from '../app/session-progress.js';
import { ImportNotice, usePictureImporter } from '../media/picture-hooks.js';
import type { ImportReport } from '../media/picture-board-model.js';
import { EmptyState, useReport, useSession } from './shared.js';
import { editorLabels } from './editor-labels.js';
import { FootnoteQuestion, GhostBar, LoadBanner, footnoteKeptNotice, labelSurface } from './editor-parts.js';
import { mountEditor, takeKeptCaret } from './editor-mount.js';
import { usePassageMenu } from './editor-passage.js';
import type { ManuscriptPassageTarget } from './citation-lookup.js';
import { EditorStatus } from './editor-status.js';
import { useNarrow } from './narrow.js';
import { PageShown } from './page-shown.js';
import { useStoreRebase } from './use-store-rebase.js';

/** The review bar is fetched by an editor with marks on screen and by one in review mode with an agent, where it stays mounted so the count is announced; the hold on the marks only by the latter. A document with no review, opened in the default mode, carries neither. */
const ReviewBar = lazy(() => import('./ReviewBar.js').then((module) => ({ default: module.ReviewBar })));
const ReviewSide = lazy(() => import('./ReviewSide.js').then((module) => ({ default: module.ReviewSide })));

/* lingui-set comment="Interpolated values: reason is a failure message; shortcut is the keyboard shortcut's label." */

export interface RevealRequest {
  readonly docId: string;
  readonly from: number;
  readonly to: number;
}

export interface EditorPaneProps {
  readonly session: ProjectSession;
  readonly docId: string | null;
  readonly onNewDocument: () => void;
  /**
   * Set when New document would be refused here, because nothing chapter-shaped is selected: the empty editor then
   * offers a new chapter as its action, so the first button on a fresh project makes something instead of an error.
   */
  readonly onNewChapter?: (() => void) | undefined;
  /** The document the shell asked the editor to take focus for, once it is mounted. */
  readonly focusDocId: string | null;
  readonly onFocusHandled: () => void;
  /** A passage a finding quotes, to show once its document is mounted (coherence.md §8). */
  readonly reveal?: RevealRequest | null;
  readonly onRevealHandled?: () => void;
  /** Whether the editor is the centre view. A hidden editor keeps its state, including its undo history. */
  readonly visible: boolean;
  /** The project's agent controller, or `null` until its download has finished: the scene is editable meanwhile, and no draft is waiting. */
  readonly agent: AgentController | null;
  /** Today's words toward the writer's target, as the status line shows them (goals-progress §2.1). */
  readonly target: TargetProgress;
  /** Saves the writer's daily target from the status bar's quick-set (goals-progress §4). */
  readonly onSetTarget: (words: number) => void;
  /** Where an approved agent edit lands (Settings > Writing). Read when a document is opened: a change applies to the next one. */
  readonly agentEditMode?: AgentEditMode;
  /**
   * Whether the caret comes back when this document's editor mounts again in this tab: the windowed desktop sets it, because closing a
   * document window unmounts its editor (window-manager.md §5.6). Classic and Modern's page leave it off and open as they always have.
   */
  readonly keepsCaret?: boolean;
  /** Attaches the selected passage to the agent panel without sending it, when the shell offers the gesture (sources-and-evidence.md §4.1). */
  readonly onDiscussPassage?: ((attachment: ManuscriptPassageAttachment) => void) | undefined;
  /** Opens the shelf's reader at a passage the manuscript citation lookup resolved (sources-and-evidence.md §5.6). */
  readonly onOpenSourcePassage?: ((target: ManuscriptPassageTarget) => void) | undefined;
}

export function EditorPane({
  session,
  docId,
  onNewDocument,
  onNewChapter,
  focusDocId,
  onFocusHandled,
  reveal = null,
  onRevealHandled = noop,
  visible: centre,
  agent,
  target,
  onSetTarget,
  agentEditMode = 'ghost',
  keepsCaret = false,
  onDiscussPassage,
  onOpenSourcePassage,
}: EditorPaneProps): ReactNode {
  const shown = useContext(PageShown);
  const visible = centre && shown;
  useLingui();
  useSession(session);
  const keyboardLayout = useSyncExternalStore(keyboardLayoutStore.subscribe, keyboardLayoutStore.snapshot);
  const narrow = useNarrow();
  const node = docId === null ? undefined : nodeById(session.state, docId);
  // The session's queue of review commits: one made just before the writer leaves a document is finished before the next one starts, so a
  // document opened meanwhile never shows a review that was already settled (stored-review.ts).
  const reviewQueue = useMemo(() => createStoredReviewQueue(), [session]);

  if (docId === null || node === undefined || node.type !== 'document') {
    return (
      <div className="editor-pane is-empty" hidden={!visible}>
        <EmptyState
          title={t`No document open`}
          actions={
            <button type="button" className="button is-primary" onClick={onNewChapter ?? onNewDocument}>
              {onNewChapter === undefined ? t`New document` : t`New chapter`}
            </button>
          }
        >
          {narrow
            ? onNewChapter === undefined
              ? t`Open the binder and choose a document. Scenes are written here.`
              : t`Open the binder and choose a document. Scenes are written here. A scene goes in a chapter, so make the chapter first.`
            : onNewChapter === undefined
              ? t`Select a document in the binder, then press ${{ shortcut: shortcutLabel('open-in-editor', keyboardLayout) }} or choose Open in editor. Scenes are written here.`
              : t`Select a document in the binder, then press ${{ shortcut: shortcutLabel('open-in-editor', keyboardLayout) }} or choose Open in editor. Scenes are written here. A scene goes in a chapter, so make the chapter first.`}
        </EmptyState>
      </div>
    );
  }

  return (
    <DocumentEditor
      key={`${session.projectId}:${docId}`}
      session={session}
      docId={docId}
      title={node.title}
      visible={visible}
      focusRequested={focusDocId === docId}
      onFocusHandled={onFocusHandled}
      reveal={reveal !== null && reveal.docId === docId ? reveal : null}
      onRevealHandled={onRevealHandled}
      agent={agent}
      target={target}
      onSetTarget={onSetTarget}
      agentEditMode={agentEditMode}
      keepsCaret={keepsCaret}
      onDiscussPassage={onDiscussPassage}
      onOpenSourcePassage={onOpenSourcePassage}
      reviewQueue={reviewQueue}
    />
  );
}

function noop(): void {}

/** What the review state says while no editor is mounted. */
const NO_MARKS: ReviewState = { pending: 0, byToolCall: [], current: null, selected: 0, position: 0 };
function noReviewSubscribe(): () => void {
  return noop;
}
function noReviewState(): ReviewState {
  return NO_MARKS;
}

/** The pane's props for one open document, its defaults settled: the title, whether it is shown, and whether focus was asked for it. */
type DocumentEditorProps = Required<
  Pick<EditorPaneProps, 'session' | 'onFocusHandled' | 'onRevealHandled' | 'agent' | 'target' | 'onSetTarget' | 'agentEditMode' | 'keepsCaret'>
> &
  Pick<EditorPaneProps, 'onDiscussPassage' | 'onOpenSourcePassage'> & {
    readonly docId: string;
    readonly title: string;
    readonly visible: boolean;
    readonly focusRequested: boolean;
    readonly reveal: RevealRequest | null;
    /** The session's queue of review commits, which every document this pane opens shares (stored-review.ts). */
    readonly reviewQueue: StoredReviewQueue;
  };

/** The part of the agent's snapshot this pane reads, and what it reads before the controller has loaded: no draft waits. */
type AgentDraftView = Pick<AgentSnapshot, 'ghosts' | 'pending' | 'approvable'>;
const NO_DRAFTS: AgentDraftView = { ghosts: [], pending: null, approvable: false };
function noAgentSubscribe(): () => void {
  return noop;
}
function noAgentSnapshot(): AgentDraftView {
  return NO_DRAFTS;
}

function DocumentEditor({
  session,
  docId,
  title,
  visible,
  focusRequested,
  onFocusHandled,
  reveal,
  onRevealHandled,
  agent,
  target,
  onSetTarget,
  agentEditMode,
  keepsCaret,
  onDiscussPassage,
  onOpenSourcePassage,
  reviewQueue,
}: DocumentEditorProps): ReactNode {
  const { i18n } = useLingui();
  useSession(session);
  const report = useReport();
  // The mode this editor was opened with. The mount effect reads it once, so a change in Settings applies to the next document.
  const [modeAtOpen] = useState(agentEditMode);
  const snapshot: AgentDraftView = useSyncExternalStore(agent?.subscribe ?? noAgentSubscribe, agent?.snapshot ?? noAgentSnapshot);
  // The editor is made once per document, so it reaches the controller through a ref: the controller arriving later does not rebuild it.
  const agentRef = useRef(agent);
  useEffect(() => {
    agentRef.current = agent;
  }, [agent]);
  const host = useRef<HTMLDivElement>(null);
  // The manuscript reads in the project's language and direction, whatever the interface language is
  // (i18n.md §3.1, §5.4).
  const contentLang = session.state.manifest.project.language;
  // The ghost bar's own element, brought into view when a draft lands (the effect below).
  const barRef = useRef<HTMLElement>(null);
  const [editor, setEditor] = useState<TiptapEditorInstance | null>(null);
  // Marks on screen, whichever put them there: an agent edit shown for review, or a stored review (review.md, issue #439). The editor's review
  // state answers without the review layer, so a document with no review, opened in the default mode, never fetches the bar.
  const reviewApi = editor?.review ?? null;
  const marks = useSyncExternalStore(reviewApi?.subscribe ?? noReviewSubscribe, reviewApi?.state ?? noReviewState);
  // The watch on the document's stored review, started by the effect below. The bar resolves through a gate made for this editor's review
  // calls, so only a resolution by the writer can rewrite the entry; an agent edit that replaced the marks is told to the watch
  // (stored-review.ts).
  const storedWatch = useRef<StoredReviewWatch | null>(null);
  const reviewGate = useMemo(() => (editor === null ? null : resolutionGate(editor.review)), [editor]);
  const barReview = reviewGate?.review ?? null;
  const [load, setLoad] = useState<LoadResult | null>(null);
  const [bannerOpen, setBannerOpen] = useState(true);
  const [failure, setFailure] = useState<string | null>(null);
  // The notes whose last marker the writer deleted (editor-engine §3.4), oldest first: the editor keeps them, and the question asks
  // about the first, then the next. One edit can orphan several notes, and each is asked about.
  const [orphans, setOrphans] = useState<readonly FootnoteOrphan[]>([]);
  const orphan = orphans[0] ?? null;
  const importer = usePictureImporter(session);
  const latestImporter = useRef(importer);
  const [notice, setNotice] = useState<ImportReport | null>(null);
  // The selection the editor last reported, republished when a save lands so the strip's attach control sees a fresh dirty
  // flag. The visibility is read through a ref because the mount effect runs once per document.
  const lastSelection = useRef<EditorCaret | null>(null);
  const visibleRef = useRef(visible);
  // The Discuss-selection menu, its capture of the live selection and the host's handlers (sources-and-evidence.md §4.1).
  const passage = usePassageMenu({ editor, host, docId, onDiscussPassage, onOpenSourcePassage, session, visible });

  useEffect(() => {
    visibleRef.current = visible;
  }, [visible]);

  useEffect(() => {
    latestImporter.current = importer;
  }, [importer]);

  // The editor stays mounted across a language switch; its accessible name still follows the catalogue.
  useEffect(() => {
    if (host.current !== null) labelSurface(host.current);
  }, [i18n.locale, editor]);

  // The editor's own words follow the switch too (the footnote markers' and notes' names at once), without a remount.
  useEffect(() => {
    editor?.setLabels(editorLabels());
  }, [i18n.locale, editor]);

  const stored = getBody(session.state, docId);
  const revision = getRevision(session.state, docId);
  const save = session.autosave.status(docId);
  const saveState = documentSaveState(save);
  const counts = countBody(editor === null ? stored : editor.getContent());
  const { ready: editorReady, state: rebaseState, seed: seedRebase } = useStoreRebase({
    session, docId, enabled: editor !== null,
    matches: (mark) => editor?.getContent() === mark.body,
    acknowledge: (mark) => editor?.setRevision(mark.revision),
    apply: async (mark, current) => {
      if (editor === null) return false;
      const apply = agent?.consumeApply(docId, mark.revision) ?? null;
      try {
        if (apply !== null && modeAtOpen === 'suggestions') {
          const outcome = await editor.showAgentEdit(mark.body, { toolCallId: apply.toolCallId, revision: mark.revision });
          if (!current() || outcome.landed === 'replaced' && outcome.reason === 'superseded') return false;
          // An agent edit that replaced a stored review's marks leaves the entry as the manifest holds it and ends the watch (stored-review.ts).
          storedWatch.current?.agentEdit(outcome);
          const module = await import('./ReviewSide.js');
          if (!current()) return false;
          module.reportLanding(outcome, report);
        } else {
          await editor.setContent(mark.body, { historyExcluded: true, discardUnsaved: true, revision: mark.revision });
          // The reviewed text was replaced under the marks: nothing more is written for this document (stored-review.ts).
          storedWatch.current?.replaced();
        }
      } catch (error: unknown) {
        if (error instanceof LoadSupersededError) return false;
        throw error;
      }
      if (current()) setOrphans([]);
    },
    failed: (error) => report({
      text: t`The text could not be brought up to date: ${{ reason: messageOf(error) }}`,
      tone: 'error',
    }),
  });

  // The draft's ghost region belongs to the controller while both exist. Declared before the mount effect, so on teardown the ghost is let go of before the editor is destroyed.
  useEffect(() => {
    if (agent === null || editor === null) return;
    agent.attachGhost(docId, editor.ghost);
    return () => agent.detachGhost(docId, editor.ghost);
  }, [agent, editor, docId]);

  // Mount once per document (the component is keyed by it). The editor opens its document on the session's autosave at the
  // revision the store holds, so the first flush is compared with what was loaded. The ghost's Apply, Retry and Discard
  // answer the agent's decision, through the same controller that owns the turn.
  useEffect(() => {
    const element = host.current;
    if (element === null) return;
    return mountEditor({
      session,
      docId,
      element,
      modeAtOpen,
      keepsCaret,
      agentRef,
      latestImporter,
      visibleRef,
      lastSelection,
      seedRebase,
      onNotice: setNotice,
      onOrphans: (found) => setOrphans((queued) => [...queued, ...found]),
      onSelection: passage.noteSelection,
      onMounted: (instance) => {
        setLoad(instance.loadResult());
        setEditor(instance);
      },
      onFailed: setFailure,
    });
  // The editor's own words are set when it mounts; a language switch keeps the live editor and its unsaved text.
  }, [session, docId, modeAtOpen, seedRebase, keepsCaret, passage.noteSelection]);

  // The document's stored review, shown in place once the editor exists and kept true while the writer resolves it (stored-review.ts).
  useEffect(() => {
    if (editor === null || reviewGate === null) return;
    const watch = startStoredReview(
      editor,
      {
        entry: () => session.state.manifest.review?.[docId] ?? null,
        set: (entry) => session.dispatch('review.set', { docId, entry }),
      },
      getBody(session.state, docId),
      reviewGate,
      reviewQueue,
      // What the entry could not place in this body is said, not dropped in silence (review.md §5).
      (dropped) => report({ text: droppedNotice(dropped.suggestions, dropped.comments), tone: 'info' }),
    );
    storedWatch.current = watch;
    return () => {
      storedWatch.current = null;
      watch.stop();
    };
  }, [editor, session, docId, reviewGate, reviewQueue, report]);

  // A resolution the store did not confirm is asked for again once the document's save is clean (stored-review.ts).
  useEffect(() => {
    if (save.state === 'clean') storedWatch.current?.retry();
  }, [editor, save.state, revision]);

  // What an earlier visit left marked is said once, whichever mode this visit opened in: the row is taken on every open, so it cannot
  // outlive the mode and be said later about a scene the writer has since edited another way (editor-engine §15).
  useEffect(() => {
    let live = true;
    void takePending(session.projectId, docId, activeAppDb()).then((left) => {
      if (left !== null && live) report({ text: pendingNotice(left.count), tone: 'info' });
    });
    return () => {
      live = false;
    };
  }, [session.projectId, docId, report]);

  // The scene's ghost region is on screen while this editor is shown. The controller counts a draft as shown only then.
  useEffect(() => {
    if (agent === null) return;
    agent.setEditorVisible(docId, visible);
    return () => agent.setEditorVisible(docId, false);
  }, [agent, docId, visible]);

  // A save landed: the strip's attach control asks whether the store holds the text the caret is in, so the last selection is
  // republished with a fresh answer. A hidden editor publishes nothing either way.
  useEffect(() => {
    if (editor === null) return;
    publishEditorCaret(
      !visible || lastSelection.current === null
        ? null
        : { docId, from: lastSelection.current.from, to: lastSelection.current.to, dirty: editor.hasUnsavedEdits() },
    );
  }, [editor, visible, docId, revision, save.state]);

  // Ctrl+Enter and Open in editor ask for focus once the editor exists. A click in the binder does not.
  useEffect(() => {
    if (editor === null || !editorReady || !focusRequested) return;
    editor.focus();
    onFocusHandled();
  }, [editor, editorReady, focusRequested, onFocusHandled]);

  // The caret this document had when its window closed comes back once the editor holds the store's text (window-manager.md §5.6).
  useEffect(() => {
    if (editor === null || !editorReady || !keepsCaret) return;
    const caret = takeKeptCaret(`${session.projectId}:${docId}`);
    if (caret !== undefined) editor.revealRange(caret, { restore: true });
  }, [editor, editorReady, keepsCaret, session.projectId, docId]);

  // A finding's quoted passage: scroll to it and select it, once this document's editor exists (coherence.md §8).
  useEffect(() => {
    if (editor === null || !editorReady || reveal === null) return;
    editor.revealRange({ from: reveal.from, to: reveal.to });
    onRevealHandled();
  }, [editor, editorReady, reveal, onRevealHandled]);

  // The test hook reads the selection of the shown editor (test-hook.ts). A hidden editor reports none.
  useEffect(() => {
    if (editor === null) return undefined;
    return registerSelectionReader(docId, () => (visible ? editor.getSelection() : null));
  }, [editor, docId, visible]);

  // The draft this editor's scene will receive, if the loop has staged one for it. Its ghost region is this editor's own.
  const ghostFor = snapshot.ghosts.findLast((draft) => draft.docId === docId);
  const ghostHere = ghostFor !== undefined && editor !== null ? editor.ghost : null;

  // A draft that lands is brought into view with its Apply bar, so the writer does not scroll the editor to find it.
  const landed = ghostFor?.callId;
  useEffect(() => {
    if (landed === undefined || ghostHere === null) return;
    barRef.current?.scrollIntoView({ block: 'nearest' });
  }, [landed, ghostHere]);

  useEffect(() => {
    if (visible && (editorReady || failure !== null || rebaseState === 'failed') && host.current !== null) publishEditorReady(host.current);
  }, [visible, editorReady, failure, rebaseState]);

  return (
    <article className="editor-pane" hidden={!visible} data-editor-state={failure !== null ? 'failed' : rebaseState}>
      <div className="editor-column">
        <header className="editor-head">
          <h2 className="editor-title" lang={contentLang} dir="auto">{title}</h2>
        </header>

        {load !== null && bannerOpen && (load.groups.length > 0 || load.dialect.length > 0) ? (
          <LoadBanner load={load} onDismiss={() => setBannerOpen(false)} />
        ) : null}

        {failure !== null ? (
          <EmptyState title={t`The editor could not open this document`}>{failure}</EmptyState>
        ) : null}

        <div className="editor-toolbar" role="toolbar" aria-label={t`Insert into the scene`}>
          <button
            type="button"
            className="button is-quiet"
            disabled={editor === null || importer.busy}
            onClick={() => {
              void editor?.choosePictures();
            }}
          >
            <Trans>Insert picture</Trans>
          </button>
        </div>

        {notice !== null ? <ImportNotice report={notice} onDismiss={() => setNotice(null)} onRetry={noop} /> : null}
        {importer.dialog}

        <div
          ref={host}
          className="editor-host"
          lang={contentLang}
          dir="auto"
          {...passage.hostHandlers}
        />
        {passage.menu}

        {editor !== null && orphan !== null ? (
          <FootnoteQuestion
            orphan={orphan}
            onDelete={() => {
              // The note is the one the question named, followed by the editor since; a refusal changes nothing and is said.
              const outcome = editor.deleteFootnoteNote(orphan);
              setOrphans((queued) => queued.filter((entry) => entry.id !== orphan.id));
              if (outcome !== 'deleted') report({ text: footnoteKeptNotice(outcome), tone: 'info' });
              editor.focus();
            }}
            onKeep={() => {
              setOrphans((queued) => queued.filter((entry) => entry.id !== orphan.id));
              editor.focus();
            }}
          />
        ) : null}

        {/* The bar is the pane's: whatever put the marks on screen, it is there. A document opened in suggestions mode with an agent keeps it mounted
            before any marks land, so the live region hears the count arrive. A press that settled nothing is reported only for an agent turn's marks:
            the sentence names that turn's card, which a stored review has not. */}
        {barReview !== null && (marks.pending > 0 || (agent !== null && modeAtOpen === 'suggestions')) ? (
          <Suspense fallback={null}>
            <ReviewBar review={barReview} onUnsettled={marks.byToolCall.length > 0 ? () => report({ text: unresolvedNotice(), tone: 'info' }) : undefined} />
          </Suspense>
        ) : null}

        {editor !== null && agent !== null && modeAtOpen === 'suggestions' ? (
          <Suspense fallback={null}>
            <ReviewSide projectId={session.projectId} docId={docId} agent={agent} editor={editor} />
          </Suspense>
        ) : null}

        {ghostHere !== null && ghostFor !== undefined ? (
          <GhostBar
            ghost={ghostHere}
            draft={ghostFor}
            title={title}
            live={snapshot.pending !== null}
            approvable={snapshot.approvable}
            barRef={barRef}
            onRevise={(noteIds) => agentRef.current?.answer({ action: 'revise', callId: ghostFor.callId, noteIds })}
          />
        ) : null}

        <EditorStatus
          editor={editor}
          words={counts.words}
          target={target}
          onSetTarget={onSetTarget}
          save={save}
          saveState={saveState}
          projectId={session.projectId}
          report={report}
        />
      </div>
    </article>
  );
}
