/**
 * The writing workspace — ui-modules §1, modern-interface.md §4.1. It holds the state and the handlers of the writing studio and
 * builds the regions a shell arranges: the feature elements, the shell actions (app/shell-actions.ts) and the view state. Shell
 * (shell/Shell.tsx) puts them in the chosen shell: Modern (shell/modern/, a lazy chunk) or Classic. The Classic shell
 * (shell/ClassicShell.tsx) lays them out: a toolbar on top; a left rail with the binder, codex, activity and findings tab
 * slots; the centre (the editor, or the corkboard for a container); the inspector on the right. Focus mode hides both rails and
 * keeps the centre exactly as it was.
 *
 * This file owns only ephemeral UI state (which tab, which centre, focus mode, card size, the row being renamed,
 * the delete being confirmed, the export dialog, the theme, the status line). Project and view state live in the
 * session, and every change to them is a dispatch.
 *
 * This file is the composition: the state, the handlers and the dialogs. The regions builder is workspace/regions.tsx, the
 * app-wide chord table is workspace/chords.ts and the native menu's command table is workspace/native-commands.ts; the
 * request hooks and slots are the sibling workspace-*.ts(x) modules.
 */
/* lingui-set comment="Interpolated values: backup, badge, count, descendants, documents, error, file, folder, folderName, kind, label, position, shortcut, title, words" */

import { useCallback, useEffect, useId, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { isolate } from '@caotang/i18n';
import type { RuntimeStore } from '@caotang/store';

import { useFolderSave } from './use-folder-save.js';
import { focusAfterDelete, focusSoon, useDeleteQuestion } from './workspace-delete.js';
import { DeleteSummary, FolderSaveQuestions } from './workspace-folder-questions.js';
import type { SubmitOptions } from '../app/agent.js';
import type { ManuscriptPassageAttachment, SourcePassageAttachment } from '@caotang/harness';
import type { ResearchRecord } from '@caotang/sources';
import { newDocumentRefusalText, newItemParent, nodeById } from '../app/binder-model.js';
import { newPlan, newTarget, type NewKind } from '../app/new-menu.js';
import { folderAccessSupported, type DirectoryHandleLike } from '../app/fs-access.js';
import type { Opened } from '../app/lifecycle.js';
import { MODAL_DIALOG_SELECTOR, isImeEnter, keyFacts, keyboardLayoutStore, resolveKey } from '../app/keymap.js';
import { shellActions } from '../app/shell-actions.js';
import { narrowMediaFeature } from '../app/narrow-model.js';
import type { ZoomLevel } from '../app/corkboard-model.js';
import type { AppServices } from '../app/services.js';
import type { ProjectSession } from '../app/session.js';
import { focusBinderFilter } from './BinderFilters.js';
import { saveStateWords } from '../app/integrity-model.js';
import { nativeFolderId, nativeFoldersAvailable } from '../app/native-folders.js';
import { requestInspector } from '../app/inspector-request.js';
import { activeTheme, applyTheme, rememberTheme, type Theme } from '../app/theme.js';
import { useFolderWatch } from '../app/use-folder-watch.js';
import type { StartIntent } from '../App.js';
import type { CenterMode } from './Binder.js';
import type { SourcePassageTarget } from './SourceReader.js';
import { mediaKindOf, mediaPortsFor, mediaViewFor } from '../media/index.js';
import { LazyBoundary } from './lazy-view.js';
import { EditorPane } from './EditorPane.js';
import type { ExportSelection } from './ExportDialog.js';
import { openDialog } from './dialog-requests.js';
import { DialogShell, ModalStackState, useModalValue } from './modal.js';
import { ImportPreviewHost } from '../import-preview/ImportPreviewHost.js';
import { Settings, type SettingsSection } from './LazySettings.js';
import { StaleTabNotice } from './StaleTabNotice.js';
import { createFromSpec, createdNodeId, liveSelection, newNode, selectNode, succeeded } from './actions.js';
import { ConfirmDialog, ReportContext, useSerialRequest, useSession } from './shared.js';
import { hostedTargetFor } from '../app/hosted-target-registry.js';
import { useHallSuggestedChecks, useProjectHall } from '../app/hall-model.js';
import { hallChecksToOffer, withHallChecks } from '../app/hall-checks.js';
import { OpenOnDesktop } from './narrow.js';
import type { RailTab, ShellView } from './shell/regions.js';
import { Shell } from './shell/Shell.js';
import { useNarrowPanels } from './use-narrow-panel.js';
import { useBackNavigation } from './shell/use-back-navigation.js';
import { usePanelRequests } from './use-panel-requests.js';
import { useWorkspaceAgent } from './use-workspace-agent.js';
import { useWorkspaceCenter } from './use-workspace-center.js';
import { useBundleExport } from './workspace-export.js';
import { useNativeCommands, useSceneRoutes, useWindowKeydown } from './workspace-routes.js';
import { useDailyTarget, usePendingFailureNotice, useStatusReport, useStorageNotices } from './workspace-status.js';
import { workspaceChords } from './workspace/chords.js';
import { nativeCommands } from './workspace/native-commands.js';
import { buildWorkspaceRegions } from './workspace/regions.js';
import { Corkboard, DialogRequestPanel, ExportDialog } from './workspace-views.js';
// The toolbar's project name and the dialogs other chunks draw (.export-field, .project-dialog-row, .project-dialog) are styled from
// this sheet, so the workspace keeps it in the entry stylesheet even though the panels that used to bring it now load on use.
import './project-dialogs.css';

/**
 * The one title in rename mode, and where it is shown. The binder and the corkboard can both
 * show the same node, so a rename must name its surface: two fields for one node take focus
 * from each other, and each blur commits and closes the other.
 */
export interface Renaming {
  readonly nodeId: string;
  readonly surface: 'binder' | 'card';
}

export interface WorkspaceProps {
  readonly session: ProjectSession;
  readonly store: RuntimeStore;
  readonly services: AppServices;
  readonly onHome: () => void;
  /** Opens a project the import preview has just created and populated. */
  readonly onOpenProject: (opened: Opened) => void;
  /** Said once when the project opens: a copy was made, or the file carried things Caotang keeps. */
  readonly notice?: string | null;
  /** A demo run the first-run card started: the agent panel submits it once. */
  readonly startIntent?: StartIntent | null;
  /**
   * A folder to save this project into as it opens: the writer chose to keep this browser's version of a folder's project (lifecycle
   * `answerFolderDiffers`). The save is the folder save, so a document it would write over is asked about first.
   */
  readonly saveToFolder?: DirectoryHandleLike | null;
  /** Reloads the open project folder's own version, after the folder changed outside Caotang (App `reopenFolder`). */
  readonly onReopenFolder: (folder: DirectoryHandleLike) => void;
  /**
   * Reads a hosted project's account version again, after the writer kept this device's text over another device's (App
   * `reopenAccount`). Absent for a project that lives in this browser or a folder.
   */
  readonly onReopenAccount?: () => void;
}

export function Workspace({
  session,
  store,
  services,
  onHome,
  onOpenProject,
  notice = null,
  startIntent = null,
  saveToFolder: pendingFolder = null,
  onReopenFolder,
  onReopenAccount,
}: WorkspaceProps): ReactNode {
  useSession(session);
  const { state, view } = session;
  const hosted = hostedTargetFor(session.projectId) !== null;
  // The printed-key layout behind the shortcut labels the toolbar shows (keymap.ts; the same subscription as EditorPane).
  const keyboardLayout = useSyncExternalStore(keyboardLayoutStore.subscribe, keyboardLayoutStore.snapshot);
  const settingsNow = useSyncExternalStore(services.settings.subscribe, services.settings.current);
  const { message, report, dismiss: dismissMessage } = useStatusReport(notice);
  usePendingFailureNotice(session, report);
  const saveState = session.saveState();
  const folderCopy = session.folderBaseline()?.folder ?? null;
  const nativeFolder = nativeFolderId(folderCopy) !== undefined;
  const { center, setCenter, leave, leaveDialog } = useWorkspaceCenter(session, report, nativeFolder, onHome);
  const [rail, setRail] = useState<RailTab>('binder');
  const [focusMode, setFocusMode] = useState(false);
  // Focus mode hides the rails only when the writer's Writing setting says so (ui-modules §5.2). Off, focus mode leaves them shown.
  const hideRails = focusMode && settingsNow.editor.focusModeHideRails;
  const { narrow, openPanel, setPanel, overflow, openOverflow, closeOverflow } = useNarrowPanels(hideRails, rail);
  // The filter chord asks for the field to be focused. The request is a counter, so each chord press is a new request, and
  // the effect below focuses the field once the binder rail has rendered.
  const [filterFocusRequest, setFilterFocusRequest] = useState(0);
  // Counts the documents chosen in the binder, so a shell whose binder floats over the page (Modern's sidebar) can close it on each.
  const [binderChoice, setBinderChoice] = useState(0);
  const [railRequest, setRailRequest] = useState(0);
  const [zoom, setZoom] = useState<ZoomLevel>('M');
  const [renaming, setRenaming] = useState<Renaming | null>(null);
  const [exporting, setExporting] = useModalValue<boolean>('export');
  const [focusDocId, setFocusDocId] = useState<string | null>(null);
  /** The entry the codex shows (`null`: its list), which the windowed desktop can open in a window of its own (window-manager.md §5.10). */
  const [codexShown, setCodexShown] = useState<string | null>(null);
  const [theme, setTheme] = useState<Theme>(() => activeTheme());
  const [agentOpen, setAgentOpen] = useState(startIntent !== null);
  /** Text the palette put in the agent's Intent box, unsent (modern-interface.md §8.9); the serial makes a repeat count. */
  const [agentDraft, setAgentDraft] = useSerialRequest<{ readonly text: string }>();
  // A passage the reader's Discuss selection hands to the panel (sources-and-evidence.md §4): the serial makes a repeat count,
  // and the panel is opened so the writer sees where the passage landed. Nothing is sent.
  const [agentPassage, setAgentPassage] = useSerialRequest<{ readonly attachment: SourcePassageAttachment | ManuscriptPassageAttachment }>();
  const discussPassage = useCallback((attachment: SourcePassageAttachment | ManuscriptPassageAttachment): void => {
    setAgentPassage({ attachment });
    setAgentOpen(true);
  }, [setAgentPassage, setAgentOpen]);
  // A citation chip's navigation (sources-and-evidence.md §5.2): the shelf opens at the passage's page and the centre
  // switches so the writer lands in the reader. Each activation is a fresh object, so a repeat of the same citation
  // still navigates — the shelf and the reader both answer a request by identity, never by a serial.
  const [shelfPassage, setShelfPassage] = useState<SourcePassageTarget | null>(null);
  const openCitation = (citation: { readonly sourceId: string; readonly start?: number; readonly end?: number; readonly quote?: string; readonly annotationId?: string; readonly emptyNote?: boolean } & ({ readonly page: number } | { readonly block: string })): void => {
    const { start, end, quote, annotationId, ...position } = citation;
    const mark = annotationId !== undefined ? { annotationId } : start !== undefined && end !== undefined && quote !== undefined ? { from: start, to: end, quote } : undefined;
    setShelfPassage(mark === undefined ? position : { ...position, mark });
    setCenter('sources');
  };
  // Once the shelf has landed on a target it acknowledges it, so a manual reopening of Sources does not replay the landing.
  const consumeShelfPassage = useCallback((target: SourcePassageTarget): void => {
    setShelfPassage((current) => (current === target ? null : current));
  }, []);
  // The research record's two gestures (sources-and-evidence.md §6.2, §6.3): a saved turn's record target for the Sources view,
  // and *Continue from here*, which opens the panel with the record and seeds the follow-up without sending anything.
  const [researchRecordTarget, setResearchRecordTarget] = useState<{ readonly recordId: string; readonly serial: number } | null>(null);
  const openResearchRecord = useCallback((recordId: string): void => {
    setResearchRecordTarget((current) => ({ recordId, serial: (current?.serial ?? 0) + 1 }));
    setCenter('sources');
  }, [setCenter]);
  const [recordContinue, setRecordContinue] = useSerialRequest<{ readonly record: ResearchRecord }>();
  const continueFromRecord = useCallback((record: ResearchRecord): void => {
    setRecordContinue({ record });
    setAgentOpen(true);
  }, [setRecordContinue, setAgentOpen]);
  const [settingsSection, setSettingsSection] = useModalValue<SettingsSection>('settings');
  const { agent, recurring, activity: agentActivity, submit: submitToAgent, chatModel, pickChatModel } = useWorkspaceAgent(session, services);
  const target = useDailyTarget(store, session, settingsNow.session.dailyTargetWords, report);
  const sample = settingsNow.sampleProjectIds.includes(session.projectId);
  // The hardware back and the back gesture (mobile.md §6.1): a narrow panel, a dialog and an account project each hold one history
  // entry, and a back pops what is open before it leaves the project, asking first while edits are unsent.
  const [leaveAsked, setLeaveAsked] = useModalValue<true>('back-leave');
  const leaveTitleId = useId();
  const leaveTextId = useId();
  /** A dirty session or a background task still being drafted: the condition the tab's own leave guard uses. */
  const hasUnsentEdits = useCallback((): boolean => session.saveState() !== 'saved' || (agent?.tasksWorking() ?? false), [session, agent]);
  useBackNavigation({
    panelOpen: narrow && (openPanel !== null || agentOpen),
    closePanel: () => {
      if (agentOpen) setAgentOpen(false);
      else setPanel(null);
    },
    unsentEdits: hasUnsentEdits,
    leave,
    ask: () => setLeaveAsked(true),
  });

  const clearFocus = useCallback(() => setFocusDocId(null), [setFocusDocId]);
  /**
   * Focus mode on or off, from the Focus button or the chord. With the Writing setting off, focus mode keeps the rails, so
   * turning it on says so in the status line: otherwise the pressed Focus button is the only sign that nothing was hidden.
   */
  const toggleFocus = (): void => {
    const on = !focusMode;
    setFocusMode(on);
    if (on && !settingsNow.editor.focusModeHideRails) {
      // The wording, with the setting's place a link that opens it.
      report({
        text: t`Focus mode is on. The binder and inspector stay open, as set in `,
        tone: 'info',
        link: { label: t`Settings › Writing`, after: '.', onClick: () => setSettingsSection('writing') },
      });
    }
  };
  // The editor's quick-set saves the daily target as the app setting, not as a bus command (goals-progress §4). A refusal is said.
  const saveTarget = useCallback(
    (words: number): void => {
      void services.settings.update({ session: { dailyTargetWords: words } }).then((error) => {
        if (error !== null) report({ text: error, tone: 'error' });
      });
    },
    [services.settings, report],
  );

  const selected = liveSelection(state, view.selection);
  const selectedNode = selected === null ? undefined : nodeById(state, selected);
  /** The document the prose editor opens: a media document (a screenplay scene) has its own view in the centre instead. */
  const proseDoc = (docId: string | null): string | null => {
    const node = docId === null ? undefined : nodeById(state, docId);
    return node?.type === 'document' && mediaKindOf(node) === null ? docId : null;
  };
  const activeDoc = proseDoc(view.activeDocId);
  // A media node shows its own view in the centre (media/README.md): a screenplay scene or a dialogue container in place of
  // the editor, and a storyboard in place of the corkboard, because the storyboard's board is the corkboard variant in
  // shot mode (storyboard.md §3.1). The generic corkboard therefore draws only when no media view does.
  // A shot shows its storyboard: the board is where a shot is edited, so selecting a card keeps the board in the centre.
  const shotBoard =
    selectedNode?.type === 'shot' && selectedNode.parentId !== null ? nodeById(state, selectedNode.parentId) : undefined;
  const mediaNode =
    selectedNode !== undefined && mediaKindOf(selectedNode) !== null
      ? selectedNode
      : shotBoard !== undefined && mediaKindOf(shotBoard) === 'storyboard'
        ? shotBoard
        : undefined;
  const showRails = (): void => {
    if (hideRails) setFocusMode(false);
  };
  /** A rail tab is shown and takes the rail's request, over the page in the narrow layout, with the rails back if focus mode hid them. */
  const revealRail = (tab: RailTab): void => {
    showRails();
    setRail(tab);
    setRailRequest((count) => count + 1);
    if (narrow) setPanel('rail');
  };
  const requests = usePanelRequests({ session, report, agent, setCenter, setRail, setPanel, revealRail, setAgentOpen });
  const { reveal, clearReveal } = requests;
  const routes = useSceneRoutes({ session, report, narrow, showRails, revealRail, setCenter, setPanel });
  /** The agent panel, over the page in the narrow layout. */
  const openAgent = (): void => {
    setAgentOpen(true);
    setPanel(null);
  };
  /** The selected node's synopsis field in the inspector, focused once it is drawn. */
  const openSynopsis = (): void => {
    if (narrow) setPanel('inspector');
    requestInspector('synopsis');
    focusSoon('#inspector-synopsis');
  };

  // In the narrow layout a storyboard and a dialogue container say "Open on desktop" in place of their view (ui-modules §1).
  const desktopOnly = narrow && mediaNode !== undefined ? narrowMediaFeature(mediaKindOf(mediaNode)) : null;
  const mediaView =
    mediaNode !== undefined && center !== 'timeline' && center !== 'pictures' && center !== 'sources' && (center === 'editor' || mediaKindOf(mediaNode) === 'storyboard') ? (
      desktopOnly !== null ? (
        <OpenOnDesktop
          feature={desktopOnly}
          actions={
            <button type="button" className="button" onClick={() => setPanel('rail')}>
              <Trans>Open the binder</Trans>
            </button>
          }
        />
      ) : (
        mediaViewFor(mediaNode, {
          session,
          ports: mediaPortsFor(session),
          reveal,
          onRevealHandled: clearReveal,
          zoom,
          onZoom: setZoom,
          // The derive actions of the scene and the empty board open the agent drawer and send the request (storyboard.md §4).
          onAgentIntent: (intent) => {
            setAgentOpen(true);
            submitToAgent(intent);
          },
          onSourceRoute: (route, scene) => routes[route](scene.id),
        })
      )
    ) : null;
  const undoLabel = session.undoLabel();
  const failedSaveChannels = session.failedSaveChannels();
  const stopped = session.tabStop().getSnapshot();
  const stopCause = stopped.kind === 'stopped' ? stopped.cause : undefined;
  // The watch starts with the workspace, so a change made while the offer's own module is still loading is not missed;
  // that module holds only the words and the buttons (FolderChangeStatus).
  const folderWatch = useFolderWatch(session);
  const browserFolderPicker = !nativeFoldersAvailable() && folderAccessSupported();
  const saveWords = hosted && (saveState === 'saved' || saveState === 'saving')
    ? null
    : saveStateWords(saveState, stopCause, failedSaveChannels, nativeFolder);
  // The export dialog compiles the item the binder has selected, unless that is a section (then it is the whole manuscript).
  const exportSelection: ExportSelection | null =
    selectedNode === undefined || selectedNode.id === 'manuscript' || selectedNode.id === 'research' || selectedNode.id === 'root'
      ? null
      : { id: selectedNode.id, title: selectedNode.title };

  /** A rename-mode setter for one surface: the binder, or a corkboard card. */
  const renameOn = (surface: Renaming['surface']) => (nodeId: string | null) =>
    setRenaming(nodeId === null ? null : { nodeId, surface });

  /** Create a node under `parentId` from the binder or the shell, select it, and put its title in rename mode. */
  const createAndEdit = (parentId: string, type: 'folder' | 'document'): void => {
    const id = newNode(session, report, parentId, type);
    if (id === undefined) return;
    selectNode(session, id);
    if (type === 'document') setCenter('editor');
    setRenaming({ nodeId: id, surface: 'binder' });
  };

  const undoNow = (): void => {
    void session.undoLast().then((done) => {
      if (done.kind === 'done') return;
      const detail = done.kind === 'failed' ? done.message : null;
      report(detail ? { text: detail, tone: 'error' } : { text: t`There is nothing to undo.`, tone: 'info' });
    });
  };

  const openSelected = (): void => {
    if (selectedNode?.type !== 'document') return;
    // A media document opens in its own view, so the centre switches to the editor's mode and the prose editor is not asked for it.
    if (mediaKindOf(selectedNode) !== null) {
      setCenter('editor');
      return;
    }
    session.dispatch('view.setActiveDoc', { docId: selectedNode.id });
    setCenter('editor');
    setFocusDocId(selectedNode.id);
  };

  /** An empty state's next step (ui-modules §0.3): the agent panel opens, and the controller runs the request through its usual path. */
  const runAgentIntent = useCallback(
    (intent: string, options?: SubmitOptions): void => {
      setAgentOpen(true);
      setPanel(null);
      submitToAgent(intent, options);
    },
    [submitToAgent, setPanel, setAgentOpen],
  );

  /** The view state a shell arranges (modern-interface.md §4.1), shared by the native commands and the regions builder. */
  const shellView: ShellView = {
    rail,
    setRail,
    center,
    setCenter,
    focusMode,
    hideRails,
    narrow,
    agentOpen,
    setAgentOpen,
    agentActivity,
    openPanel,
    setPanel,
    overflow,
    openOverflow,
    closeOverflow,
    filterRequest: filterFocusRequest,
    binderChoice,
    railRequest,
    zoom,
    setZoom,
  };

  // The app-wide chords: the table is workspace/chords.ts; one listener serves every render and always sees the current selection.
  const chords = workspaceChords({
    undo: undoNow,
    toggleFocus,
    // Shows the binder rail; the effect below focuses the field once that rail has rendered.
    focusFilter: () => {
      setFocusMode(false);
      setRail('binder');
      if (narrow) setPanel('rail');
      setFilterFocusRequest((count) => count + 1);
    },
    newDocument: () => createAndEdit(newItemParent(state, selected), 'document'),
    openInEditor: openSelected,
  });
  useWindowKeydown((event) => {
    const target = event.target;
    if (event.defaultPrevented || (target instanceof Element && target.closest(MODAL_DIALOG_SELECTOR) !== null)) return;
    const inTextField =
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLInputElement ||
      (target instanceof HTMLElement && target.isContentEditable);
    const action = resolveKey(
      { ...keyFacts(event), composing: isImeEnter(event) },
      { inTextField, inBinder: false },
    );
    const chord = action === null ? undefined : chords[action];
    if (chord === undefined) return;
    event.preventDefault();
    chord();
  });

  // A filter chord focuses the field after the binder rail has rendered (see `filterFocusRequest`). The first render makes no request.
  useEffect(() => {
    if (filterFocusRequest > 0) focusBinderFilter();
  }, [filterFocusRequest]);

  /**
   * The binder asks for a centre view as a row is chosen. In the narrow layout a folder leaves the centre alone: the corkboard is one
   * switch away and says "Open on desktop", and a chapter chosen to add a scene under it should not swap the writer's page for that notice.
   */
  const showCenter = (mode: CenterMode): void => {
    if (narrow && mode === 'corkboard') return;
    setCenter(mode);
  };

  // A dirty session warns before the tab goes away (project-format §4: a flush is not guaranteed), and so does a background task that is
  // still being drafted: it runs only while the project is open in this tab.
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent): void => {
      if (!hasUnsentEdits()) return;
      event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [hasUnsentEdits]);

  const deletion = useDeleteQuestion(session, report, (place) => {
    setRenaming(null);
    if (place !== null) focusAfterDelete(place);
  });

  const bundle = useBundleExport(store, session, agent, report);
  const folderSave = useFolderSave(session, report, pendingFolder);
  const saveToFolder = (): void => folderSave.pick();
  const folderSaving = folderSave.state.kind === 'saving';
  const storageBanner = useStorageNotices(session, { hosted, narrow, onExport: bundle.exportOffering, onSaveToFolder: browserFolderPicker ? saveToFolder : undefined });

  const toggleTheme = (): void => {
    const next: Theme = theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    rememberTheme(next);
    setTheme(next);
  };

  const openProviders = (): void => setSettingsSection('providers');
  // The shell actions (modern-interface.md §4.2): Classic's toolbar and its narrow More menu both render from this one list.
  const actions = shellActions(
    { undoLabel, focusMode, theme, folderPicker: browserFolderPicker, keyboardLayout },
    {
      projects: leave,
      details: () => openDialog({ kind: 'project' }),
      undo: undoNow,
      focus: toggleFocus,
      skills: () => openDialog({ kind: 'skills' }),
      instructions: () => openDialog({ kind: 'agent-instructions' }),
      compile: () => setExporting(true),
      bundle: bundle.exportOffering,
      folder: saveToFolder,
      settings: openProviders,
      theme: toggleTheme,
    },
  );

  /**
   * What the native menu asked for while a project is open (desktop.md §Native menus). The two actions that need no project, and
   * the two sentences an outside request can start with, belong to the projects list; a link that arrives here is answered where the
   * writer is, because opening another project would have to close this one. The command table is workspace/native-commands.ts.
   */
  useNativeCommands(nativeCommands({
    report,
    view: shellView,
    compile: () => setExporting(true),
    exportBundle: bundle.exportOffering,
    settings: openProviders,
    undo: undoNow,
    toggleFocus,
  }));

  // The regions a shell arranges (modern-interface.md §4.1): the feature elements, built once here, and the view state.
  const newTargetNode = newTarget(state, selected, view.activeDocId);
  const makeNew = (kind: NewKind): void => {
    const plan = newPlan(state, kind, newTargetNode, state.manifest.project.language);
    let chapterId: string | undefined;
    let made: string | undefined;
    for (const [at, step] of plan.entries()) {
      const parentId = step.parentId === '$chapter' ? chapterId : step.parentId;
      if (parentId === undefined) return;
      const outcome = createFromSpec(session, parentId, step.spec);
      if (!succeeded(outcome, report)) return;
      made = createdNodeId(outcome);
      if (at === 0 && plan.length > 1) chapterId = made;
    }
    if (made === undefined) return;
    const node = nodeById(session.state, made);
    selectNode(session, made);
    setPanel(null);
    if (rail === 'codex') setRail('binder');
    showCenter(node?.type === 'document' || node?.type === 'dialogue' ? 'editor' : 'corkboard');
  };

  const hall = useProjectHall(state.manifest.hall?.id, state.manifest.project.language ?? 'en');
  const hallSuggested = useHallSuggestedChecks(state.manifest.hall?.id, state.manifest.hall?.starter);
  const hallChecks = useMemo(() => {
    if (hallSuggested.length === 0) return undefined;
    const offered = hallChecksToOffer(hallSuggested, settingsNow.coherence.enabledChecks, settingsNow.hallCheckAnswers, session.projectId);
    if (offered === undefined) return undefined;
    return {
      suggested: offered,
      // One answer, kept in app settings: yes turns the offered checks on beside the ones already there, no closes the question.
      answer: (used: boolean): void => {
        void services.settings.update({
          hallCheckAnswers: { ...settingsNow.hallCheckAnswers, [session.projectId]: used ? withHallChecks(settingsNow.coherence.enabledChecks, offered) : null },
          ...(used ? { coherence: { enabledChecks: withHallChecks(settingsNow.coherence.enabledChecks, offered) } } : {}),
        });
      },
    };
  }, [hallSuggested, settingsNow.coherence.enabledChecks, settingsNow.hallCheckAnswers, session.projectId, services.settings]);
  /** The editor pane, for the centre or for a window of its own; a window's pane keeps its caret across a remount. */
  const editorPane = (docId: string | null, visible: boolean, keepsCaret = false): ReactNode => (
    <EditorPane
      session={session}
      onDiscussPassage={discussPassage}
      onOpenSourcePassage={openCitation}
      docId={docId}
      onNewDocument={() => createAndEdit(newItemParent(state, selected), 'document')}
      onNewChapter={
        newDocumentRefusalText(newItemParent(state, selected)) === undefined ? undefined : () => createAndEdit('manuscript', 'folder')
      }
      focusDocId={focusDocId}
      onFocusHandled={clearFocus}
      reveal={reveal}
      onRevealHandled={clearReveal}
      visible={visible}
      agent={agent}
      target={target}
      onSetTarget={saveTarget}
      agentEditMode={settingsNow.editor.agentEditMode}
      keepsCaret={keepsCaret}
    />
  );
  /** The corkboard of the binder's scope, or of one folder for a window of its own. */
  const corkboardOf = (scope: { readonly folderId?: string }): ReactNode => (
    <Corkboard
      session={session}
      zoom={zoom}
      onZoom={setZoom}
      renaming={renaming?.surface === 'card' ? renaming.nodeId : null}
      onRename={renameOn('card')}
      onAskDelete={deletion.ask}
      {...scope}
    />
  );
  /** What the agent panel takes wherever it is placed; null until the agent's chunk has loaded. */
  const agentProps =
    agent === null || recurring === null
      ? null
      : {
          session,
          agent,
          recurring,
          startIntent,
          draft: agentDraft,
          passage: agentPassage,
          recordContinue,
          onOpenRecord: openResearchRecord,
          model: chatModel,
          onPickModel: pickChatModel,
          onToggle: () => setAgentOpen((on) => !on),
          sample,
          onOpenProviders: openProviders,
          onOpenCitation: openCitation,
          onOpenTaskFindings: requests.openTaskFindings,
          inboxFocus: requests.inboxFocus,
          onInboxFocused: requests.clearInboxFocus,
        };

  const regions = buildWorkspaceRegions({
    session,
    store,
    state,
    services,
    shellView,
    actions,
    mediaView,
    mediaNode,
    activeDoc,
    activeDocId: view.activeDocId,
    newTargetTitle: newTargetNode?.title ?? null,
    makeNew,
    createOrder: hall?.prominence.newKinds,
    viewOrder: hall?.prominence.views,
    renaming,
    renameOn,
    deletion,
    showCenter,
    bumpBinderChoice: () => setBinderChoice((count) => count + 1),
    bumpRailRequest: () => setRailRequest((count) => count + 1),
    openSynopsis,
    runAgentIntent,
    requests,
    setCodexShown,
    coherence: settingsNow.coherence,
    agent,
    openAgent,
    hallChecks,
    selected,
    bundle,
    editorPane,
    proseDoc,
    corkboardOf,
    codexShown,
    discussPassage,
    shelfPassage,
    recordTarget: researchRecordTarget,
    onContinueFromRecord: continueFromRecord,
    consumeShelfPassage,
    agentProps,
    openProviders,
    storageBanner,
    message,
    folderSaving,
    reviewRunning: session.coherenceReview.snapshot().kind === 'running',
    folderWatch,
    hosted,
    setFocusMode,
    revealRail,
    dismissMessage,
    folderCopy,
    onReopenFolder,
    onReopenAccount,
    saveState,
    saveWords,
    saveTarget,
    setSettingsSection,
    setAgentDraft,
    setFocusDocId,
    target,
  });

  return (
    <ReportContext.Provider value={report}>
      <ModalStackState />
      <span data-testid="folder-save" data-state={folderSave.state.kind} hidden />
      <Shell regions={regions}>
        <ConfirmDialog
          open={deletion.doomed !== undefined}
          title={deletion.doomed ? t`Delete “${{ title: isolate(deletion.doomed.title) }}”?` : t`Delete?`}
          confirmLabel={t`Delete`}
          onCancel={deletion.cancel}
          onConfirm={deletion.confirm}
        >
          {deletion.doomed ? (
            <DeleteSummary descendants={deletion.doomed.descendants} documents={deletion.doomed.documents} words={deletion.doomed.words} />
          ) : null}
        </ConfirmDialog>

        {leaveDialog}

        {leaveAsked === null ? null : (
          <DialogShell
            priority="confirm"
            titleId={leaveTitleId}
            textId={leaveTextId}
            aria-labelledby={leaveTitleId}
            aria-describedby={leaveTextId}
            data-testid="leave-unsaved"
            title={<Trans>Leave this project?</Trans>}
            onCancel={() => setLeaveAsked(null)}
            actions={
              <>
                <button type="button" className="button" autoFocus onClick={() => setLeaveAsked(null)}>
                  <Trans>Cancel</Trans>
                </button>
                <button
                  type="button"
                  className="button is-danger"
                  onClick={() => {
                    setLeaveAsked(null);
                    leave();
                  }}
                >
                  <Trans>Leave the project</Trans>
                </button>
              </>
            }
          >
            <p>
              <Trans>Your latest changes are not saved yet. Cancel keeps the project open; leaving closes it and goes back to your projects.</Trans>
            </p>
          </DialogShell>
        )}

        {bundle.sweepDialog}

        {exporting ? (
          <LazyBoundary label={t`the export dialog`}>
            <ExportDialog session={session} selection={exportSelection} onClose={() => setExporting(false)} />
          </LazyBoundary>
        ) : null}
        <DialogRequestPanel session={session} services={services} onAgentIntent={runAgentIntent} />
        <ImportPreviewHost session={session} store={store} onOpenProject={onOpenProject} />

        <FolderSaveQuestions folderSave={folderSave} />

        {saveState === 'conflict' ? (
          <StaleTabNotice stop={session.tabStop()} onExport={bundle.exportNow} onReload={() => window.location.reload()} />
        ) : null}

        {settingsSection !== null ? (
          <Settings
            services={services}
            session={session}
            store={store}
            initialSection={settingsSection}
            onClose={() => setSettingsSection(null)}
            onOpenAgent={() => setAgentOpen(true)}
            onProvidersChanged={() => agent?.refresh()}
          />
        ) : null}
      </Shell>
    </ReportContext.Provider>
  );
}
