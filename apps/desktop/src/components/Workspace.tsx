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
 */
/* lingui-set comment="Interpolated values: backup, badge, count, descendants, documents, error, file, folder, folderName, kind, label, position, shortcut, title, words" */

import { Suspense, useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { isolate } from '@caotang/i18n';
import type { RuntimeStore } from '@caotang/store';

import { useFolderSave } from './use-folder-save.js';
import { focusAfterDelete, focusSoon, useDeleteQuestion } from './workspace-delete.js';
import { DeleteSummary, FolderSaveQuestions, SaveIndicator } from './workspace-folder-questions.js';
import type { SubmitOptions } from '../app/agent.js';
import type { ManuscriptPassageAttachment, SourcePassageAttachment } from '@caotang/harness';
import { newDocumentRefusalText, newItemParent, nodeById } from '../app/binder-model.js';
import { newPlan, newTarget, type NewKind } from '../app/new-menu.js';
import { folderAccessSupported, type DirectoryHandleLike } from '../app/fs-access.js';
import type { Opened } from '../app/lifecycle.js';
import { MODAL_DIALOG_SELECTOR, isImeEnter, keyFacts, keyboardLayoutStore, resolveKey } from '../app/keymap.js';
import type { KeyAction } from '../app/keymap.js';
import { shellActions } from '../app/shell-actions.js';
import { narrowMediaFeature } from '../app/narrow-model.js';
import type { ZoomLevel } from '../app/corkboard-model.js';
import type { AppServices } from '../app/services.js';
import type { ProjectSession } from '../app/session.js';
import { focusBinderFilter } from './BinderFilters.js';
import { saveStateWords } from '../app/integrity-model.js';
import { nativeFolderId, nativeFoldersAvailable } from '../app/native-folders.js';
import { chooseView, showSidebarTab } from './shell/navigation.js';
import type { ModernView } from './shell/modern/layout.js';
import { nativeRefusalSentence } from '../app/native-os.js';
import type { NativeCommand } from '../../../desktop-shell/src/os-contract.cjs';
import { useFolderWatch } from '../app/use-folder-watch.js';
import { requestInspector } from '../app/inspector-request.js';
import { activeTheme, applyTheme, rememberTheme, type Theme } from '../app/theme.js';
import type { StartIntent } from '../App.js';
import { Binder, type CenterMode } from './Binder.js';
import { mediaKindOf, mediaPortsFor, mediaViewFor } from '../media/index.js';
import { LazyBoundary } from './lazy-view.js';
import { EditorPane } from './EditorPane.js';
import { BinderFooter } from './BinderFooter.js';
import { openFindingCount, openFindingsOfScene } from '../app/findings-model.js';
import type { ExportSelection } from './ExportDialog.js';
import { openDialog } from './dialog-requests.js';
import { ModalStackState, useModalValue } from './modal.js';
import { ImportPreviewHost } from '../import-preview/ImportPreviewHost.js';
import { Inspector } from './Inspector.js';
import { Settings, type SettingsSection } from './LazySettings.js';
import { StaleTabNotice } from './StaleTabNotice.js';
import { createFromSpec, createdNodeId, liveSelection, newNode, selectNode, succeeded } from './actions.js';
import { ConfirmDialog, ReportContext, useSerialRequest, useSession } from './shared.js';
import { hostedTargetFor } from '../app/hosted-target-registry.js';
import { useHallSuggestedChecks, useProjectHall } from '../app/hall-model.js';
import { hallChecksToOffer, withHallChecks } from '../app/hall-checks.js';
import { OpenOnDesktop } from './narrow.js';
import { railTabId } from './shell/ClassicShell.js';
import { minimapDots } from './shell/minimap.js';
import type { RailTab, ShellRegions } from './shell/regions.js';
import { Shell } from './shell/Shell.js';
import { useNarrowPanels } from './use-narrow-panel.js';
import { usePanelRequests } from './use-panel-requests.js';
import { useWorkspaceAgent } from './use-workspace-agent.js';
import { useWorkspaceCenter } from './use-workspace-center.js';
import { useBundleExport } from './workspace-export.js';
import { useNativeCommands, useSceneRoutes, useWindowKeydown } from './workspace-routes.js';
import { ReviewStatus, StatusLine, useDailyTarget, usePendingFailureNotice, useStatusReport, useStorageNotices } from './workspace-status.js';
import {
  ActivityPanel,
  AgentPanel,
  CarriedExtensionNotice,
  CodexPanel,
  Corkboard,
  DialogRequestPanel,
  ExportDialog,
  FindingsPanel,
  FolderChangeStatus,
  HostedSaveNotice,
  PictureBoard,
  SourceShelf,
  TimelineView,
  TracePanel,
  WindowAgentPanel,
} from './workspace-views.js';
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
  const [shelfPassage, setShelfPassage] = useState<{ readonly sourceId: string; readonly page: number; readonly span?: { readonly from: number; readonly to: number } } | null>(null);
  const openCitation = ({ sourceId, page, start, end }: { readonly sourceId: string; readonly page: number; readonly start: number; readonly end: number }): void => {
    setShelfPassage({ sourceId, page, span: { from: start, to: end } });
    setCenter('sources');
  };
  const [settingsSection, setSettingsSection] = useModalValue<SettingsSection>('settings');
  const { agent, recurring, activity: agentActivity, submit: submitToAgent, chatModel, pickChatModel } = useWorkspaceAgent(session, services);
  const target = useDailyTarget(store, session, settingsNow.session.dailyTargetWords, report);
  const sample = settingsNow.sampleProjectIds.includes(session.projectId);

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
  const { reveal, clearReveal, openDocument, openInFindings, openCodexEntry } = requests;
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

  // The app-wide chords: one listener serves every render and always sees the current selection.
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
    const chords: Partial<Record<KeyAction, () => void>> = {
      undo: undoNow,
      'focus-mode': toggleFocus,
      // The filter field lives in the binder rail, which focus mode hides and the other rails replace. The chord shows the
      // binder rail, and the effect below focuses the field once that rail has rendered.
      'focus-filter': () => {
        setFocusMode(false);
        setRail('binder');
        if (narrow) setPanel('rail');
        setFilterFocusRequest((count) => count + 1);
      },
      'new-document': () => createAndEdit(newItemParent(state, selected), 'document'),
      'open-in-editor': openSelected,
    };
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
      if (session.saveState() === 'saved' && !(agent?.tasksWorking() ?? false)) return;
      event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [session, agent]);

  const deletion = useDeleteQuestion(session, report, (place) => {
    setRenaming(null);
    if (place !== null) focusAfterDelete(place);
  });

  const { exportNow, exportOffering, exportActivity, sweepDialog } = useBundleExport(store, session, agent, report);
  const folderSave = useFolderSave(session, report, pendingFolder);
  const saveToFolder = (): void => folderSave.pick();
  const folderSaving = folderSave.state.kind === 'saving';
  const storageBanner = useStorageNotices(session, { hosted, narrow, onExport: exportOffering, onSaveToFolder: browserFolderPicker ? saveToFolder : undefined });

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
      bundle: exportOffering,
      folder: saveToFolder,
      settings: openProviders,
      theme: toggleTheme,
    },
  );

  /**
   * What the native menu asked for while a project is open (desktop.md §Native menus). The two actions that need no project, and
   * the two sentences an outside request can start with, belong to the projects list; a link that arrives here is answered where the
   * writer is, because opening another project would have to close this one.
   */
  useNativeCommands((command: NativeCommand): void => {
    if (command.kind === 'refused') {
      report({ text: nativeRefusalSentence(command.reason), tone: 'info' });
      return;
    }
    const toView = (to: ModernView) => () => chooseView({ rail, setRail, setCenter }, to);
    const toTab = (to: RailTab | 'agent') => () => showSidebarTab({ rail, setRail, narrow, setPanel }, to);
    const commands: Partial<Record<NativeCommand['kind'], () => void>> = {
      compile: () => setExporting(true),
      'export-bundle': exportOffering,
      settings: openProviders,
      undo: undoNow,
      'focus-mode': toggleFocus,
      'go-write': toView('write'),
      'go-board': toView('board'),
      'go-timeline': toView('timeline'),
      'go-codex': toView('codex'),
      'go-pictures': toView('pictures'),
      'go-binder': toTab('binder'),
      'go-findings': toTab('findings'),
      'go-activity': toTab('agent'),
      'open-project': () => report({ text: t`Close this project before opening another one from a link.`, tone: 'info' }),
    };
    commands[command.kind]?.();
  });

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
  const newOrder = hall?.prominence.newKinds === undefined ? {} : { newOrder: hall.prominence.newKinds };
  const review = session.coherenceReview.snapshot();
  /** The editor pane, for the centre or for a window of its own; a window's pane keeps its caret across a remount. */
  const editorPane = (docId: string | null, visible: boolean, keepsCaret = false): ReactNode => (
    <EditorPane
      session={session}
      onDiscussPassage={discussPassage}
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

  const regions: ShellRegions = {
    documentKind: mediaView !== null && mediaNode !== undefined ? mediaKindOf(mediaNode) : activeDoc === null ? null : 'scene',
    create: {
      target: newTargetNode?.title ?? null,
      make: makeNew,
      ...(hall?.prominence.newKinds === undefined ? {} : { order: hall.prominence.newKinds }),
    },
    ...(hall?.prominence.views === undefined ? {} : { viewOrder: hall.prominence.views }),
    codexTypeLabels: state.manifest.codexTypeLabels ?? {},
    projectName: state.manifest.project.name,
    actions,
    view: {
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
    },
    binder: (
      <Binder
        session={session}
        renaming={renaming?.surface === 'binder' ? renaming.nodeId : null}
        onRename={renameOn('binder')}
        onAskDelete={deletion.ask}
        onShowCenter={showCenter}
        onOpened={() => {
          setPanel(null);
          setBinderChoice((count) => count + 1);
        }}
        onFocusSynopsis={openSynopsis}
        onAgentIntent={runAgentIntent}
        onNew={(kind) => makeNew(kind)}
        {...newOrder}
      />
    ),
    binderFooter: <BinderFooter session={session} runtime={store} target={target} />,
    minimap: minimapDots(state, activeDoc),
    codex: <CodexPanel session={session} onOpenDocument={openDocument} focus={requests.codexFocus} onAgentIntent={runAgentIntent} onShow={setCodexShown} />,
    codexFor: (entryId, serial) => (
      <CodexPanel session={session} onOpenDocument={openDocument} focus={{ entryId, serial }} onAgentIntent={runAgentIntent} />
    ),
    findings: (
      <FindingsPanel
        session={session}
        onReveal={requests.revealPassage}
        settings={settingsNow.coherence}
        providers={services.providers}
        controller={agent}
        onOpenAgent={openAgent}
        onOpenDocument={openDocument}
        focusGroup={requests.findingsFocus}
        onGroupFocused={requests.clearFindingsFocus}
        focusRun={requests.findingsRunFocus}
        onBackToInbox={requests.backToInbox}
        onShowOnTimeline={requests.showOnTimeline}
        {...(hallChecks === undefined ? {} : { hallChecks })}
      />
    ),
    findingsBadge: openFindingCount(session.coherenceFile()),
    sceneFindings: openFindingsOfScene(state, session.coherenceFile(), selected),
    showInFindings: (factGroup: string) => {
      setRailRequest((count) => count + 1);
      openInFindings(factGroup);
    },
    activity: <ActivityPanel session={session} onExport={() => void exportActivity()} onResumeRun={() => setAgentOpen(true)} />,
    trace: <TracePanel services={services} session={session} projectName={state.manifest.project.name} />,
    inspector: (
      <Inspector session={session} nodeId={selected} onOpenCodex={openCodexEntry} onAgentIntent={runAgentIntent} onOpenPicture={requests.openPictureBoard} />
    ),
    editor: editorPane(activeDoc, center === 'editor' && mediaView === null),
    editorFor: (docId, visible) => editorPane(proseDoc(docId), visible, true),
    isMedia: (docId) => {
      const node = nodeById(state, docId);
      return node !== undefined && mediaKindOf(node) !== null;
    },
    corkboard: corkboardOf({}),
    corkboardFor: (folderId) => corkboardOf({ folderId }),
    following: { codexEntry: codexShown, boardScope: session.view.corkboardScope },
    timeline: (
      <TimelineView
        session={session}
        onOpenDocument={openDocument}
        onOpenFindings={openInFindings}
        focusRequest={requests.timelineFocus}
        onFocusHandled={requests.clearTimelineFocus}
      />
    ),
    pictures: (
      <PictureBoard session={session} focus={requests.pictureFocus} onFocusHandled={requests.clearPictureFocus} onOpenNode={requests.openPictureNode} />
    ),
    sources: <SourceShelf session={session} onDiscussPassage={discussPassage} passageTarget={shelfPassage} />,
    media: mediaView,
    // The agent arrives with its lazy chunk; until it exists the boundary shows nothing.
    agent: agentProps === null ? null : <AgentPanel {...agentProps} open={agentOpen} />,
    // The same panel for a shell that hosts it in a window of its own (Modern's companion, modern-interface.md §7.4, §8.10): always open,
    // with Close in its header. Only the shell that places it mounts it.
    agentWindow:
      agentProps === null ? null : (
        <WindowAgentPanel {...agentProps} open onClose={() => setAgentOpen(false)} onAddProvider={openProviders} placement="window" />
      ),
    storageBanner,
    // The carried banner is not part of the status slot: a toast may cover, this may not (extensions.md §7).
    carriedBanner: session.carriedNotices().length === 0 ? null : (
      <LazyBoundary label={t`the carried extensions`} variant="notice">
        <CarriedExtensionNotice session={session} services={services} />
      </LazyBoundary>
    ),
    status: message === null && !folderSaving && review.kind !== 'running' && folderWatch.changed === null && !hosted ? null : (
      <>
        <ReviewStatus
          session={session}
          onShow={() => {
            setFocusMode(false);
            revealRail('findings');
            focusSoon(`#${railTabId('findings')}`);
          }}
        />
        {/* The account's copy of a hosted project: a save it did not take, or the question another device's save asks. Rendered only
            when a host has made this project a hosted one, so an ordinary project never fetches the notice. */}
        {hosted && <LazyBoundary label={t`the account copy`}>
          <HostedSaveNotice session={session} onReopenAccount={onReopenAccount} />
        </LazyBoundary>}
        <StatusLine message={message} folderSaving={folderSaving} onDismiss={dismissMessage} />
        {folderCopy === null || folderWatch.changed === null ? null : (
          <Suspense fallback={null}>
            <FolderChangeStatus
              folder={folderCopy}
              changed={folderWatch.changed}
              saved={saveState === 'saved'}
              onDismiss={folderWatch.dismiss}
              onReopen={onReopenFolder}
              onExport={exportOffering}
            />
          </Suspense>
        )}
      </>
    ),
    saveState: saveWords === null ? (
      <LazyBoundary label={null}><HostedSaveNotice session={session} localSaving={saveState === 'saving'} /></LazyBoundary>
    ) : <SaveIndicator state={saveState} words={saveWords} onExport={exportNow} />,
    progress: { target, setTarget: saveTarget, saveState, saveWords, exportBackup: exportNow },
    search: {
      state,
      activeDocId: view.activeDocId,
      openNode: (nodeId) => {
        const node = nodeById(state, nodeId);
        if (node === undefined) return;
        selectNode(session, nodeId);
        setPanel(null);
        if (node.type !== 'document') {
          showCenter('corkboard');
          return;
        }
        setCenter('editor');
        if (mediaKindOf(node) === null) setFocusDocId(nodeId);
      },
      openCodexEntry,
      openSettings: setSettingsSection,
      openAgent: (text) => {
        openAgent();
        if (text !== null) setAgentDraft({ text });
      },
      openSceneInfo: openSynopsis,
    },
  };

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

        {sweepDialog}

        {exporting ? (
          <LazyBoundary label={t`the export dialog`}>
            <ExportDialog session={session} selection={exportSelection} onClose={() => setExporting(false)} />
          </LazyBoundary>
        ) : null}
        <DialogRequestPanel session={session} services={services} onAgentIntent={runAgentIntent} />
        <ImportPreviewHost session={session} store={store} onOpenProject={onOpenProject} />

        <FolderSaveQuestions folderSave={folderSave} />

        {saveState === 'conflict' ? (
          <StaleTabNotice stop={session.tabStop()} onExport={exportNow} onReload={() => window.location.reload()} />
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
