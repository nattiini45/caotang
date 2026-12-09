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

import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import { plural, select, t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { isolate } from '@caotang/i18n';
import { pictureStorageReport, type ProjectState, type RuntimeStore, type SweepCandidate } from '@caotang/store';

import { useFolderSave } from './use-folder-save.js';
import type { FolderOffer } from '../app/folder-save-model.js';
import type { AgentController, SubmitOptions } from '../app/agent.js';
import type { ManuscriptPassageAttachment, SourcePassageAttachment } from '@caotang/harness';
import { childrenOf, enclosingFolders, newDocumentRefusalText, newItemParent, nodeById, summarizeSubtree } from '../app/binder-model.js';
import { newPlan, newTarget, type NewKind } from '../app/new-menu.js';
import { downloadBytes } from '../app/download.js';
import { folderAccessSupported, type DirectoryHandleLike } from '../app/fs-access.js';
import type { Opened } from '../app/lifecycle.js';
import { MODAL_DIALOG_SELECTOR, isImeEnter, keyFacts, keyboardLayoutStore, resolveKey } from '../app/keymap.js';
import { shellActions } from '../app/shell-actions.js';
import { NARROW_QUERY, narrowMediaFeature, type NarrowPanel } from '../app/narrow-model.js';
import {
  exportBundle,
  noteLeaveSuggestion,
  type FolderFileChange,
  type FolderFilePreview,
} from '../app/lifecycle.js';
import type { ZoomLevel } from '../app/corkboard-model.js';
import type { AppServices } from '../app/services.js';
import { chatModelView, withChatModel } from '../app/chat-model.js';
import { normalizeRoleSettings } from '../app/settings.js';
import { contextConfigOf } from '../app/settings.js';
import type { PendingFailure } from '../app/pending-journal.js';
import type { ProjectSession, SaveState } from '../app/session.js';
import { crossedTarget, localDayOfIso, targetProgress, wordsWrittenToday } from '../app/session-progress.js';
import { focusBinderFilter } from './BinderFilters.js';
import { dismissBannerForVisit, isBannerDismissedForVisit } from '../app/storage.js';
import { evictionVariantApplies, type EvictionFacts } from '../app/picture-notices.js';
import { ExportSweepOffer, sweepBeforeExport, sweepOfferBeforeExport } from '../media/PictureStorage.js';
import { saveStateWords } from '../app/integrity-model.js';
import { nativeFolderId, nativeFoldersAvailable } from '../app/native-folders.js';
import { chooseView, showSidebarTab } from './shell/navigation.js';
import type { ModernView } from './shell/modern/layout.js';
import { deviceTimeZone, nativeRefusalSentence, onNativeCommand, studioTicks, takeNativeCommands } from '../app/native-os.js';
import type { NativeCommand } from '../../../desktop-shell/src/os-contract.cjs';
import { useFolderWatch } from '../app/use-folder-watch.js';
import { requestInspector } from '../app/inspector-request.js';
import { activeTheme, applyTheme, rememberTheme, type Theme } from '../app/theme.js';
import type { StartIntent } from '../App.js';
import { RecurringTasks } from '../app/recurring-tasks.js';
import { Binder, type CenterMode } from './Binder.js';
import { mediaKindOf, mediaPortsFor, mediaViewFor } from '../media/index.js';
import type { PictureFocusRequest } from '../media/picture-board-model.js';
import type { SourceRoute } from '../media/element-menu.js';


import { LazyBoundary, lazyView } from './lazy-view.js';

/**
 * The account's save notice is loaded when a hosted project first has something to say, which is the only time it exists: the app's own
 * projects never render it, so its code and its states stay out of the first load (hosted.md §7.2).
 */
const HostedSaveNotice = lazyView(() => import('./HostedSaveNotice.js'));
const BrowserNotices = lazyView(() => import('./BrowserStorageBanner.js'));
const CarriedExtensionNotice = lazyView(async () => {
  const module = await import('./CarriedExtensionNotice.js');
  // The notice shares the Settings dialogue's catalogue (its review card is the install card), in place before it draws.
  const { settingsCatalogueReady } = await import('./settings-catalogue.js');
  await settingsCatalogueReady;
  return module;
});
import type { TimelineFocusRequest } from '../app/timeline-model.js';
import { clearTray, pendingRows } from '../app/timeline-tray.js';
import { EditorPane, type RevealRequest } from './EditorPane.js';
import { BinderFooter } from './BinderFooter.js';
import { whenAgent } from '../app/agent-registry.js';
import { openFindingCount, openFindingsOfScene } from '../app/findings-model.js';
import type { ExportSelection } from './ExportDialog.js';
import { closeDialog, openDialog, useDialogRequest } from './dialog-requests.js';
import { ModalStackState, useModalValue } from './modal.js';
import { modalStack } from './modal-stack.js';
import { currentInterface } from '../app/interface.js';
import { ImportPreviewHost } from '../import-preview/ImportPreviewHost.js';
import { Inspector } from './Inspector.js';
import { Settings, type SettingsSection } from './LazySettings.js';
import { accessibleText } from '../i18n/accessible-text.js';
import { StaleTabNotice } from './StaleTabNotice.js';
import {
  clearSelection,
  createNode,
  createdNodeId,
  deleteNode,
  explain,
  liveSelection,
  selectNode,
  setExpanded,
} from './actions.js';
import { ChoiceDialog, ConfirmDialog, ReportChannel, ReportContext, useSession, type MenuAnchor, type StatusMessage } from './shared.js';
import { hostedTargetFor } from '../app/hosted-target-registry.js';
import { useHallSuggestedChecks, useProjectHall } from '../app/hall-model.js';
import { hallChecksToOffer, withHallChecks } from '../app/hall-checks.js';
import { OpenOnDesktop, useNarrow } from './narrow.js';
import { railTabId } from './shell/ClassicShell.js';
import { minimapDots } from './shell/minimap.js';
import type { AgentActivity, RailTab, ShellRegions } from './shell/regions.js';
import { Shell } from './shell/Shell.js';
// The toolbar's project name and the dialogs other chunks draw (.export-field, .project-dialog-row, .project-dialog) are styled from
// this sheet, so the workspace keeps it in the entry stylesheet even though the panels that used to bring it now load on use.
import './project-dialogs.css';

/** The timeline is its own chunk: the view and its package are fetched when the writer first opens it. */
const PictureBoard = lazyView(() => import('../media/PictureBoard.js').then((module) => ({ default: module.PictureBoard })));
const SourceShelf = lazyView(async () => {
  const module = await import('./SourceShelf.js');
  // The shelf's own catalogue (i18n.md §3.3) is in place before it draws, so it never shows English and then the writer's language.
  await module.sourcesCatalogueReady;
  return { default: module.SourceShelf };
});
const TimelineView = lazyView(async () => {
  const module = await import('./timeline/TimelineView.js');
  // The timeline's own catalogue (i18n.md §3.3) is in place before it draws, so it never shows English and then the writer's language.
  await module.timelineCatalogueReady;
  return { default: module.TimelineView };
});
const AgentPanel = lazyView(async () => {
  const module = await import('./AgentPanel.js');
  // The panel's own catalogue (i18n.md §3.3) is in place before it draws, so it never shows English and then the writer's language.
  await module.agentCatalogueReady;
  return { default: module.AgentPanel };
});
const WindowAgentPanel = lazyView(async () => {
  const module = await import('./shell/modern/window-agent.js');
  const { agentCatalogueReady } = await import('./AgentPanel.js');
  await agentCatalogueReady;
  return module;
});
const ExportDialog = lazyView(async () => {
  const module = await import('./ExportDialog.js');
  // The dialog's own catalogue (i18n.md §3.3) is in place before it draws, so it never shows English and then the writer's language.
  await module.exportDialogCatalogueReady;
  return { default: module.ExportDialog };
});
// The Findings and Activity tabs carry the coherence review and the agent's turn reports, which the first screen does not read.
const FindingsPanel = lazyView(() => import('./FindingsPanel.js').then((module) => ({ default: module.FindingsPanel })));
const ActivityPanel = lazyView(() => import('./ActivityPanel.js').then((module) => ({ default: module.ActivityPanel })));
const TracePanel = lazyView(() => import('./TracePanel.js').then((module) => ({ default: module.TracePanel })));
// The Codex rail and the corkboard are views the writer switches to; both load with the switch, as the timeline and the pictures do.
const CodexPanel = lazyView(() => import('./CodexPanel.js').then((module) => ({ default: module.CodexPanel })));
const Corkboard = lazyView(() => import('./Corkboard.js').then((module) => ({ default: module.Corkboard })));
// The panels the toolbar opens over the page: each is read when its request opens, so its code and the package behind it stay out of
// the first load (dialog-requests.ts).
const ProjectPanel = lazyView(async () => {
  const module = await import('./ProjectPanel.js');
  // The dialog's own catalogue (i18n.md §3.3) is in place before it draws, so it never shows English and then the writer's language.
  await module.projectPanelCatalogueReady;
  return { default: module.ProjectPanel };
});
const SkillsPanel = lazyView(() => import('./SkillsPanel.js').then((module) => ({ default: module.SkillsPanel })));
const AgentInstructionsPanel = lazyView(() => import('./AgentInstructionsPanel.js').then((module) => ({ default: module.AgentInstructionsPanel })));
const VocabularyEditor = lazyView(() => import('./VocabularyEditor.js').then((module) => ({ default: module.VocabularyEditor })));

/**
 * The one title in rename mode, and where it is shown. The binder and the corkboard can both
 * show the same node, so a rename must name its surface: two fields for one node take focus
 * from each other, and each blur commits and closes the other.
 */
export interface Renaming {
  readonly nodeId: string;
  readonly surface: 'binder' | 'card';
}

/**
 * The folder-change offer and the watcher behind it load only while a native folder is open (desktop.md §External folder
 * changes): the website neither watches a folder nor fetches this chunk.
 */
const FolderChangeStatus = lazy(() => import('./FolderChangeStatus.js').then((module) => ({ default: module.FolderChangeStatus })));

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
  // Which dialog the toolbar opened, so only that panel's code is fetched (dialog-requests.ts).
  const dialog = useDialogRequest();
  const [rail, setRail] = useState<RailTab>('binder');
  const [center, setCenterNow] = useState<CenterMode>('editor');
  /** Where the writer asked to go while proposed timeline changes were waiting, until they have answered the question that asks. */
  const [leaving, setLeaving] = useModalValue<CenterMode | 'home'>('leaving');
  // Reads `center` itself (not a ref), so the setter can be passed to a view built during render (react-hooks/refs).
  const setCenter = useCallback(
    (next: CenterMode): void => {
      if (center === 'timeline' && next !== 'timeline' && pendingRows(session.projectId) > 0) setLeaving(next);
      else setCenterNow(next);
    },
    [session, center, setLeaving],
  );
  const [timelineFocus, setTimelineFocus] = useState<TimelineFocusRequest | null>(null);
  const [pictureFocus, setPictureFocus] = useState<PictureFocusRequest | null>(null);
  const [findingsFocus, setFindingsFocus] = useState<{ readonly factGroup: string; readonly serial: number } | null>(null);
  const [findingsRunFocus, setFindingsRunFocus] = useState<{ readonly runId: string; readonly serial: number } | null>(null);
  const [inboxReturnTask, setInboxReturnTask] = useState<string | null>(null);
  const [inboxFocus, setInboxFocus] = useState<{ readonly taskId: string; readonly serial: number } | null>(null);
  const focusSerial = useRef(0);
  // The narrow layout (ui-modules §1): which panel is open over the centre, and the toolbar's overflow menu. View state only; a wide
  // window never reads it.
  const narrow = useNarrow();
  const [panel, setPanel] = useState<NarrowPanel | null>(null);
  const [overflow, setOverflow] = useState<MenuAnchor | null>(null);
  useEffect(() => {
    const query = window.matchMedia(NARROW_QUERY);
    const reset = (): void => {
      if (query.matches) return;
      setPanel(null);
      setOverflow(null);
    };
    query.addEventListener('change', reset);
    return () => query.removeEventListener('change', reset);
  }, []);
  const [focusMode, setFocusMode] = useState(false);
  // The filter chord asks for the field to be focused. The request is a counter, so each chord press is a new request, and
  // the effect below focuses the field once the binder rail has rendered.
  const [filterFocusRequest, setFilterFocusRequest] = useState(0);
  // Counts the documents chosen in the binder, so a shell whose binder floats over the page (Modern's sidebar) can close it on each.
  const [binderChoice, setBinderChoice] = useState(0);
  const [railRequest, setRailRequest] = useState(0);
  const [zoom, setZoom] = useState<ZoomLevel>('M');
  const [renaming, setRenaming] = useState<Renaming | null>(null);
  const [askingDelete, setAskingDelete] = useModalValue<string>('delete');
  /** Where focus goes once the asked delete is confirmed (see `askDelete`). Read only from the handlers, never rendered. */
  const deletePlace = useRef<DeletePlace | null>(null);
  const [exporting, setExporting] = useModalValue<boolean>('export');
  const [focusDocId, setFocusDocId] = useState<string | null>(null);
  const [reveal, setReveal] = useState<RevealRequest | null>(null);
  const [codexFocus, setCodexFocus] = useState<{ readonly entryId: string; readonly serial: number } | null>(null);
  /** The entry the codex shows (`null`: its list), which the windowed desktop can open in a window of its own (window-manager.md §5.10). */
  const [codexShown, setCodexShown] = useState<string | null>(null);
  const [theme, setTheme] = useState<Theme>(() => activeTheme());
  const [message, setMessage] = useState<StatusMessage | null>(
    notice === null ? null : { text: notice, tone: 'info' },
  );
  const [agentOpen, setAgentOpen] = useState(startIntent !== null);
  /** Text the palette put in the agent's Intent box, unsent (modern-interface.md §8.9); the serial makes a repeat count. */
  const [agentDraft, setAgentDraft] = useState<{ readonly text: string; readonly serial: number } | null>(null);
  // A passage the reader's Discuss selection hands to the panel (sources-and-evidence.md §4): the serial makes a repeat count,
  // and the panel is opened so the writer sees where the passage landed. Nothing is sent.
  const [agentPassage, setAgentPassage] = useState<{ readonly attachment: SourcePassageAttachment | ManuscriptPassageAttachment; readonly serial: number } | null>(null);
  const discussPassage = useCallback((attachment: SourcePassageAttachment | ManuscriptPassageAttachment): void => {
    setAgentPassage((current) => ({ attachment, serial: (current?.serial ?? 0) + 1 }));
    setAgentOpen(true);
  }, []);
  // A citation chip's navigation (sources-and-evidence.md §5.2): the shelf opens at the passage's page and the centre
  // switches so the writer lands in the reader. Each activation is a fresh object, so a repeat of the same citation
  // still navigates — the shelf and the reader both answer a request by identity, never by a serial.
  const [shelfPassage, setShelfPassage] = useState<{ readonly sourceId: string; readonly page: number; readonly span?: { readonly from: number; readonly to: number } } | null>(null);
  const openCitation = ({ sourceId, page, start, end }: { readonly sourceId: string; readonly page: number; readonly start: number; readonly end: number }): void => {
    setShelfPassage({ sourceId, page, span: { from: start, to: end } });
    setCenter('sources');
  };
  const [settingsSection, setSettingsSection] = useModalValue<SettingsSection>('settings');
  const [bannerDismissed, setBannerDismissed] = useState(() => isBannerDismissedForVisit());
  /** The unused picture files a sweep would remove, offered before an export, until the writer has answered. */
  const [sweepOffer, setSweepOffer] = useModalValue<readonly SweepCandidate[]>('sweep');
  const [storedToday, setStoredToday] = useState(0);
  // One agent controller per open project: its turns, its pending decision and its ghost belong to this session.
  // The budgets are read at each turn, so a change in Settings › Context applies to the next one (context-assembly §3).
  // The controller is its own download (the agent loop, the tool table and the task queue): the editor and the rails are drawn without
  // it, and it is made as soon as this project is open, so a queued background task resumes and a draft has somewhere to land.
  const [agent, setAgent] = useState<AgentController | null>(null);
  useEffect(() => {
    let alive = true;
    let made: AgentController | null = null;
    // Load the panel with the controller (agent drawer loading, #1023): the drawer appears once both are here,
    // instead of shifting once for the controller and again while its chunk arrives.
    void Promise.all([import('../app/agent.js'), import('./AgentPanel.js')]).then(([{ AgentController: Controller }]) => {
      const controller = new Controller(
        session,
        services.providers,
        () => contextConfigOf(services.settings.current().context),
        () => services.settings.current().agent.loadEveryTool,
        {},
        () => services.settings.current().agent,
        () => services.settings.current().agentSessions,
      );
      if (alive) {
        made = controller;
        controller.attach();
        setAgent(controller);
      }
    });
    return () => {
      alive = false;
      made?.detach();
      setAgent(null);
    };
  }, [session, services.providers, services.settings]);
  // What the agent is doing, for a shell that shows it with the agent out of sight (Modern's Ask, modern-interface.md §8.10). The
  // selector reads one field of the cached snapshot, so the workspace renders again only when the activity changes, not on every step.
  const agentActivity = useSyncExternalStore(
    useCallback((listener: () => void) => (agent === null ? () => undefined : agent.subscribe(listener)), [agent]),
    (): AgentActivity => activityOf(agent),
  );
  /** Starts a turn for intent once the controller has loaded: the request waits for it, so a click before the download is not lost. */
  const submitToAgent = useCallback(
    (intent: string, options?: SubmitOptions): void => {
      void whenAgent(session).then((controller) => controller.submit(intent, options));
    },
    [session],
  );
  // The project's recurring tasks (agent-harness.md §12): looked at as the project opens and every minute while the tab is visible.
  // They run through the agent, so they start once its controller has loaded.
  // A window closed to the tray is not a tab nobody is looking at: its timers still fire, so the due tasks are still looked at
  // (desktop.md §The tray and scheduled task runs). The zone is the operating system's when the shell reports it, so a schedule at
  // 09:00 is 09:00 on the writer's own clock.
  const recurring = useMemo(
    () => (agent === null ? null : new RecurringTasks({
      session,
      agent,
      enabledChecks: () => services.settings.current().coherence.enabledChecks,
      visible: () => studioTicks(),
      timeZone: () => deviceTimeZone() ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    })),
    [session, agent, services.settings],
  );
  useEffect(() => {
    if (recurring === null) return;
    void recurring.attach();
    return () => recurring.detach();
  }, [recurring]);
  // Today's stored words, read now and every few seconds: a sitting that ends elsewhere still counts toward the target.
  useEffect(() => {
    let alive = true;
    const read = (): void => {
      void wordsWrittenToday(store, Date.now(), deviceTimeZone()).then((words) => {
        if (alive) setStoredToday(words);
      });
    };
    read();
    const timer = window.setInterval(read, 3_000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [store, session]);
  const settingsNow = useSyncExternalStore(services.settings.subscribe, services.settings.current);
  const target = targetProgress(storedToday + session.sittingWords(), settingsNow.session.dailyTargetWords);
  // Focus mode hides the rails only when the writer's Writing setting says so (ui-modules §5.2). Off, focus mode leaves them shown.
  const hideRails = focusMode && settingsNow.editor.focusModeHideRails;
  const openPanel = narrow && !hideRails ? panel : null;
  const durability = session.durability();
  const pictureStorage = pictureStorageReport(state);
  const pictureFacts: EvictionFacts = {
    persisted: durability.persisted,
    folderAttached: session.assetsInFolder(),
    pictureCount: pictureStorage.recordCount,
    pictureBytes: pictureStorage.totalBytes,
  };
  // A project with pictures and no folder gets the picture-aware banner (PictureNotices) in place of the general one.
  const showStorageBanner = durability.persisted === false && !bannerDismissed && !evictionVariantApplies(pictureFacts);
  const sample = settingsNow.sampleProjectIds.includes(session.projectId);

  // The chat window's model picker (provider-gateway §2, "One connection, many models"): every model picked under the writer's
  // provider connections, and the write a pick makes — the chat role's route, through the settings record the Task roles section
  // writes, so both surfaces show one choice.
  const chatModel = chatModelView(
    services.providers.list(),
    services.providers.roleSettings,
    services.providers.active()?.id ?? null,
    (profileId, modelId) => services.providers.gateway.modelCaps(profileId, modelId).effortLevels ?? [],
  );
  const pickChatModel = (profileId: string, modelId: string, thinking?: string): void => {
    const active = services.providers.active();
    const chosen = withChatModel(
      services.providers.roleSettings,
      { profileId, model: modelId },
      active === undefined ? null : { profileId: active.id, defaultModel: active.defaultModel },
      // A level the writer picks is theirs to state: `''` clears it back to the provider default, and either way it is written even
      // where chat otherwise follows the active connection, because a level is not that connection's default.
      {
        ...(thinking === undefined ? {} : { level: thinking }),
        levels: services.providers.gateway.modelCaps(profileId, modelId).effortLevels ?? [],
      },
    );
    services.providers.applyRoleSettings(normalizeRoleSettings(chosen));
    void services.settings.update({ provider: { roles: chosen } });
    agent?.refresh();
  };

  const reportChannel = useMemo(() => new ReportChannel(), []);
  const report = useCallback((message: StatusMessage) => {
    const next = reportChannel.next(message, currentInterface() === 'modern' && modalStack.getSnapshot().kind === 'open');
    if (next !== null) setMessage(next);
  }, [reportChannel]);
  useEffect(() => modalStack.subscribe(() => {
    if (modalStack.getSnapshot().kind === 'empty') reportChannel.reveal();
  }), [reportChannel]);
  // The typing not yet saved cannot be kept in this browser's storage (pending-journal.ts): said once each time it starts, so the writer knows
  // that only the autosave and the leave prompt stand between a reload and the last words.
  useEffect(() => {
    let told: PendingFailure | null = null;
    return session.subscribe(() => {
      const failure = session.pendingFailure();
      if (failure !== null && failure !== told) {
        report({
          text:
            failure === 'too-large'
              ? t`The unsaved text is too large to keep a spare copy in this browser, so a reload in the next moment could lose it.`
              : t`This browser would not keep a spare copy of the unsaved text, so a reload in the next moment could lose it.`,
          tone: 'info',
        });
      }
      told = failure;
    });
  }, [session, report]);
  const clearFocus = useCallback(() => setFocusDocId(null), []);
  const clearReveal = useCallback(() => setReveal(null), []);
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

  // goals-progress §2.1: crossing today's target gives one status line, once a day, and never a nudge. The day is kept in
  // memory only, so a reload on the same day may give it again.
  const metRecord = useRef<{ readonly met: boolean; readonly day: string | null }>({ met: target.met, day: null });
  useEffect(() => {
    const day = localDayOfIso(new Date().toISOString()) ?? '';
    const previous = metRecord.current;
    const crossed = crossedTarget(previous, { met: target.met, day });
    metRecord.current = { met: target.met, day: crossed ? day : previous.day };
    if (crossed) report({ text: t`Today’s target is met.`, tone: 'info' });
  }, [target.met, report]);
  const selected = liveSelection(state, view.selection);
  const selectedNode = selected === null ? undefined : nodeById(state, selected);
  // A media document (a screenplay scene) has its own view in the centre, so the prose editor is given no document for it.
  const activeDocNode = view.activeDocId === null ? undefined : nodeById(state, view.activeDocId);
  const activeDoc = activeDocNode?.type === 'document' && mediaKindOf(activeDocNode) === null ? view.activeDocId : null;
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
  /**
   * The screenplay Source tab's section route (screenplay.md §3): the binder selects the folder the scene is in, its Fountain section,
   * and focuses its row, as Left does in the tree. The folders above it are opened so the row is on screen, and the rails come back
   * if focus mode hid them. A scene directly under the manuscript has no section, and the status line says so.
   */
  const showSceneSection = (sceneId: string): void => {
    const [section, ...above] = enclosingFolders(state, sceneId);
    if (section === undefined) {
      report({ text: t`This scene is in no folder, so it has no section. Make a folder in the binder and move the scene into it.`, tone: 'info' });
      return;
    }
    if (hideRails) setFocusMode(false);
    setRail('binder');
    setRailRequest((count) => count + 1);
    if (narrow) setPanel('rail');
    for (const folder of above) setExpanded(session, folder.id, true);
    selectNode(session, section.id);
    if (!narrow) setCenter('corkboard');
    requestAnimationFrame(() => {
      const row = document.querySelector<HTMLElement>(`.binder-tree [data-node-id="${CSS.escape(section.id)}"]`);
      if (row !== null) row.focus();
      // A missing row is a filter that hides it, unless the folder went in the frame since the key (an agent's delete).
      else {
        const title = section.title;
        if (nodeById(session.state, section.id) === undefined) report({ text: t`"${title}" is no longer in the binder.`, tone: 'info' });
        else report({ text: t`The binder filter hides "${title}". Clear the filter to see it.`, tone: 'info' });
      }
    });
  };

  /**
   * The Source tab's synopsis route (screenplay.md §3): the scene's synopsis field in the inspector takes the focus, as the binder's
   * Edit synopsis does. The field edits the manifest's synopsis, which is the one truth (§2.2), never a `=` line in the text.
   */
  const focusSceneSynopsis = (sceneId: string): void => {
    if (hideRails) setFocusMode(false);
    if (selected !== sceneId) selectNode(session, sceneId);
    if (narrow) setPanel('inspector');
    requestInspector('synopsis');
    // Unlike the binder's Edit synopsis, a miss is said: the chord was pressed in the text, and nothing else would show it failed.
    requestAnimationFrame(() => {
      const field = document.querySelector<HTMLElement>('#inspector-synopsis');
      if (field !== null) field.focus();
      else report({ text: t`The scene’s synopsis is not showing, so the chord could not open it.`, tone: 'info' });
    });
  };

  /** The Source tab's routes, one handler each, so a route added to `SourceRoute` without a handler does not compile. */
  const sceneRoutes: Readonly<Record<SourceRoute, (sceneId: string) => void>> = {
    section: showSceneSection,
    synopsis: focusSceneSynopsis,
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
          // The derive actions of the scene and the empty board open the agent drawer and send the request (storyboard.md §4). This is
          // written inline because `runAgentIntent` is declared below this view, and the view is built here.
          onAgentIntent: (intent) => {
            setAgentOpen(true);
            submitToAgent(intent);
          },
          onSourceRoute: (route, scene) => sceneRoutes[route](scene.id),
        })
      )
    ) : null;
  const undoLabel = session.undoLabel();
  const saveState = session.saveState();
  const failedSaveChannels = session.failedSaveChannels();
  const stopped = session.tabStop().getSnapshot();
  const stopCause = stopped.kind === 'stopped' ? stopped.cause : undefined;
  const folderCopy = session.folderBaseline()?.folder ?? null;
  // The watch starts with the workspace, so a change made while the offer's own module is still loading is not missed;
  // that module holds only the words and the buttons (FolderChangeStatus).
  const folderWatch = useFolderWatch(session);
  const nativeFolder = nativeFolderId(folderCopy) !== undefined;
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
    const refused = type === 'document' ? newDocumentRefusalText(parentId) : undefined;
    if (refused !== undefined) {
      report({ text: refused, tone: 'error' });
      return;
    }
    const outcome = createNode(session, parentId, type);
    const id = createdNodeId(outcome);
    if (!outcome.ok) {
      report({ text: explain(outcome.error), tone: 'error' });
      return;
    }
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

  /**
   * A document opened from somewhere other than the binder (the codex's appearance view): selected and shown, not focused.
   * With an offset, the editor also reveals that point, which is where the entry first appears (codex-panels §1).
   */
  const openDocument = useCallback(
    (docId: string, offset?: number): void => {
      selectNode(session, docId);
      setCenter('editor');
      setPanel(null);
      if (offset !== undefined) setReveal({ docId, from: offset, to: offset });
    },
    [session, setCenter],
  );

  /** "Open in Findings" from the timeline: the Findings rail opens on the fact group, which the panel scrolls to and focuses. */
  const openInFindings = useCallback((factGroup: string): void => {
    setRail('findings');
    setFindingsRunFocus(null);
    setInboxReturnTask(null);
    focusSerial.current += 1;
    setFindingsFocus({ factGroup, serial: focusSerial.current });
  }, []);

  const openTaskFindings = async (taskId: string, runId: string): Promise<void> => {
    setAgentOpen(false);
    setRail('findings');
    setRailRequest((count) => count + 1);
    if (narrow) setPanel('rail');
    if (hideRails) setFocusMode(false);
    setFindingsFocus(null);
    setInboxReturnTask(taskId);
    focusSerial.current += 1;
    setFindingsRunFocus({ runId, serial: focusSerial.current });
    try {
      await agent?.acknowledgeReviewTask(taskId);
    } catch {
      report({ text: t`The report’s read marker could not be saved. It may appear unread after reload.`, tone: 'error' });
    }
  };

  const returnToInbox = (): void => {
    if (inboxReturnTask === null) return;
    setAgentOpen(true);
    setPanel(null);
    focusSerial.current += 1;
    setInboxFocus({ taskId: inboxReturnTask, serial: focusSerial.current });
    setFindingsRunFocus(null);
    setInboxReturnTask(null);
  };

  /** "Show on timeline" from a finding: the timeline replaces the centre and moves to the scenes the finding cites. */
  const showOnTimeline = useCallback((docIds: readonly string[], findingId: string): void => {
    setCenter('timeline');
    focusSerial.current += 1;
    setTimelineFocus({ docIds, findingId, serial: focusSerial.current });
  }, [setCenter]);

  /** "Open on the board" from the Inspector's picture strip: the picture board replaces the centre with that picture's details open. */
  const openPictureBoard = useCallback((assetId: string): void => {
    setCenter('pictures');
    focusSerial.current += 1;
    setPictureFocus({ assetId, serial: focusSerial.current });
  }, [setCenter]);

  /** A placement's "Go to it" on the board: the binder item is selected, and a document opens in the editor. */
  const openPictureNode = useCallback(
    (nodeId: string): void => {
      selectNode(session, nodeId);
      setCenter(nodeById(session.state, nodeId)?.type === 'document' ? 'editor' : 'corkboard');
    },
    [session, setCenter],
  );

  /** An empty state's next step (ui-modules §0.3): the agent panel opens, and the controller runs the request through its usual path. */
  const runAgentIntent = useCallback(
    (intent: string, options?: SubmitOptions): void => {
      setAgentOpen(true);
      setPanel(null);
      submitToAgent(intent, options);
    },
    [submitToAgent],
  );

  /** A mention chip's click: the codex tab shows the entry (codex.md §8). */
  const openCodexEntry = useCallback((entryId: string): void => {
    setRail('codex');
    setPanel('rail');
    setCodexFocus((previous) => ({ entryId, serial: (previous?.serial ?? 0) + 1 }));
  }, []);

  /** A quoted passage of a finding: its document opens in the editor, and the passage is scrolled to and selected there. */
  const revealPassage = useCallback(
    (docId: string, from: number, to: number): void => {
      openDocument(docId);
      setReveal({ docId, from, to });
    },
    [openDocument],
  );

  // The app-wide chords. The handler is read through a ref, so one listener serves every render
  // and always sees the current selection, without re-subscribing on each change.
  const onKey = (event: KeyboardEvent): void => {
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
    if (action === null) return;
    switch (action) {
      case 'undo':
        event.preventDefault();
        undoNow();
        return;
      case 'focus-mode':
        event.preventDefault();
        toggleFocus();
        return;
      case 'focus-filter':
        // The filter field lives in the binder rail, which focus mode hides and the other rails replace. The chord shows the
        // binder rail, and the effect below focuses the field once that rail has rendered.
        event.preventDefault();
        setFocusMode(false);
        setRail('binder');
        if (narrow) setPanel('rail');
        setFilterFocusRequest((count) => count + 1);
        return;
      case 'new-document':
        event.preventDefault();
        createAndEdit(newItemParent(state, selected), 'document');
        return;
      case 'open-in-editor':
        event.preventDefault();
        openSelected();
        return;
      default:
        return;
    }
  };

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

  // Focus goes into a panel as it opens and back to its button as it closes, unless the writer's focus has already gone somewhere else
  // (the editor, after a document was chosen). The toolbar and the centre are inert while a panel is open, so focus cannot wander behind it.
  const shownPanel = useRef<NarrowPanel | null>(null);
  useEffect(() => {
    const before = shownPanel.current;
    shownPanel.current = openPanel;
    if (openPanel === 'rail') document.getElementById(railTabId(rail))?.focus();
    else if (openPanel === 'inspector') document.getElementById('narrow-close-inspector')?.focus();
    // Modern's agent sheet moves focus in and back itself (the companion window, to and from Ask).
    else if (openPanel === 'agent') return;
    else if (before !== null && before !== 'agent') {
      const active = document.activeElement;
      const left = document.getElementById(before === 'rail' ? 'narrow-rail' : 'narrow-sheet');
      if (active === null || active === document.body || left?.contains(active)) document.getElementById(`narrow-toggle-${before}`)?.focus();
    }
  }, [openPanel, rail]);
  const openOverflow = (event: ReactMouseEvent<HTMLButtonElement>): void => {
    const box = event.currentTarget.getBoundingClientRect();
    setOverflow({ x: Math.max(8, box.right - 240), y: box.bottom + 4 });
  };

  const keyHandler = useRef(onKey);
  useEffect(() => {
    keyHandler.current = onKey;
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent): void => keyHandler.current(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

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

  const doomed = askingDelete === null ? undefined : summarizeSubtree(state, askingDelete);

  /**
   * A delete is asked from the binder or the corkboard. The dialog returns focus to what opened it, and that row or card is the one
   * the delete removes, so focus would fall to the page. The place to go is taken here, before the delete: the sibling that takes
   * the removed node's place, else its parent. The surface is the one the request came from.
   */
  const askDelete = (nodeId: string): void => {
    const surface: DeleteSurface = document.activeElement?.closest('.corkboard') ? 'corkboard' : 'binder';
    deletePlace.current = { surface, successor: successorOf(state, nodeId) };
    setAskingDelete(nodeId);
  };

  const confirmDelete = (): void => {
    if (askingDelete === null) return;
    const id = askingDelete;
    const title = doomed?.title ?? t`the item`;
    const place = deletePlace.current;
    deletePlace.current = null;
    const outcome = deleteNode(session, id);
    setAskingDelete(null);
    if (!outcome.ok) {
      report({ text: explain(outcome.error), tone: 'error' });
      return;
    }
    // A selection that pointed into the removed subtree is cleared rather than left dangling.
    if (selected !== null && nodeById(session.state, selected) === undefined) clearSelection(session);
    setRenaming(null);
    if (place !== null) focusAfterDelete(place);
    report({ text: t`Deleted “${{ title: isolate(title) }}”. Ctrl+Z restores it right after.`, tone: 'info' });
  };

  const exportWith = (before: string | null): void => {
    void (async () => {
      try {
        const bundle = await exportBundle(store, session);
        downloadBytes(bundle.bytes, bundle.filename);
        report({ text: [...(before === null ? [] : [before]), t`Exported ${{ file: bundle.filename }}.`, ...bundle.notices].join(' '), tone: 'info' });
      } catch (error) {
        report({ text: t`The bundle could not be made: ${{ error: errorText(error) }}`, tone: 'error' });
      }
    })();
  };
  const exportNow = (): void => exportWith(null);

  /**
   * *Export bundle* from the toolbar and the picture notices: the unused picture files are offered for a sweep first (pictures.md §6.5),
   * and the export goes straight ahead when there are none, or when the sweep cannot be checked. The save indicator's and the stale
   * tab's exports are rescues and never ask anything.
   */
  const exportBundleOffering = (): void => {
    void sweepOfferBeforeExport(session).then((candidates) => {
      if (candidates === null) exportNow();
      else setSweepOffer(candidates);
    });
  };
  const exportAfterSweep = (): void => {
    setSweepOffer(null);
    void sweepBeforeExport(session).then((swept) => {
      if (swept.proceed) exportWith(swept.text);
      else report({ text: swept.text, tone: 'error' });
    });
  };

  /** The activity log and the agent's turns as one Markdown file (agent-harness §5, command-bus §8). */
  const exportActivity = async (): Promise<void> => {
    const { activityMarkdown } = await import('../app/activity-model.js');
    const markdown = activityMarkdown({
      title: state.manifest.project.name,
      entries: session.log.entries(),
      turns: agent?.snapshot().turns ?? [],
    });
    const stem = state.manifest.project.name.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
    const name = `${stem === '' ? 'project' : stem}${'-activity' + '.md'}`;
    downloadBytes(new TextEncoder().encode(markdown), name, 'text/markdown');
    report({ text: t`Exported the activity log as ${{ file: name }}.`, tone: 'info' });
  };

  const folderSave = useFolderSave(session, report, pendingFolder);
  const folderOffer = folderSave.state.kind === 'asking' && folderSave.state.question.kind === 'overwrite' ? folderSave.state.question.offer : null;
  const notEmptyFolder = folderSave.state.kind === 'asking' && folderSave.state.question.kind === 'not-empty' ? folderSave.state.question.name : null;
  const saveToFolder = (): void => folderSave.pick();
  const saveAsNewFolder = (): void => folderSave.pick(true);
  const answerFolderQuestion = folderSave.answer;
  const folderSaving = folderSave.state.kind === 'saving';

  const toggleTheme = (): void => {
    const next: Theme = theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    rememberTheme(next);
    setTheme(next);
  };

  const leaveNow = (): void => {
    void (async () => {
      await session.settle();
      if (session.saveState() === 'conflict') {
        report({
          text: t`This tab cannot save: another tab has newer text for this project. Export a backup to keep the words in this tab.`,
          tone: 'error',
        });
        return;
      }
      if (session.saveState() === 'failed') {
        report({
          text: nativeFolder
            ? t`Some changes have not reached the project folder, so the project stays open. Export a bundle to keep a copy.`
            : t`Some changes have not reached browser storage yet, so the project stays open. Export a bundle to keep a copy, then leave.`,
          tone: 'error',
        });
        return;
      }
      // Leaving with changes the writer has no copy of is not held up: the projects screen suggests a bundle, once (project-format §8).
      if (!nativeFolder && session.changedSinceExport()) {
        noteLeaveSuggestion({ projectId: session.projectId, name: state.manifest.project.name });
      }
      onHome();
    })();
  };

  /** Leaving the project with proposed timeline changes asks first (timeline.md §4.4). */
  const leave = (): void => {
    if (pendingRows(session.projectId) > 0) setLeaving('home');
    else leaveNow();
  };
  const confirmLeaving = (): void => {
    const next = leaving;
    clearTray(session.projectId);
    setLeaving(null);
    if (next === 'home') leaveNow();
    else if (next !== null) setCenterNow(next);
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
      bundle: exportBundleOffering,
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
  const nativeCommand = (command: NativeCommand): void => {
    switch (command.kind) {
      case 'compile':
        setExporting(true);
        return;
      case 'export-bundle':
        exportBundleOffering();
        return;
      case 'settings':
        openProviders();
        return;
      case 'undo':
        undoNow();
        return;
      case 'focus-mode':
        toggleFocus();
        return;
      case 'go-write':
      case 'go-board':
      case 'go-timeline':
      case 'go-codex':
      case 'go-pictures':
        chooseView({ rail, setRail, setCenter }, command.kind.slice('go-'.length) as ModernView);
        return;
      case 'go-binder':
      case 'go-findings':
        showSidebarTab({ rail, setRail, narrow, setPanel }, command.kind === 'go-binder' ? 'binder' : 'findings');
        return;
      case 'go-activity':
        showSidebarTab({ rail, setRail, narrow, setPanel }, 'agent');
        return;
      case 'open-project':
        report({ text: t`Close this project before opening another one from a link.`, tone: 'info' });
        return;
      case 'refused':
        report({ text: nativeRefusalSentence(command.reason), tone: 'info' });
        return;
      default:
        return;
    }
  };
  // One subscription for the life of the workspace, and the commands that arrived before it: opening a project closes the screen
  // that would have answered them, so the queue is read again here. The handler is read through a ref, updated in the same commit
  // as the DOM: a command that arrives once the writer can see a view must act on that view's state, not the render before it
  // (a passive effect runs after paint, so a menu chord in between read the previous rail, #492).
  const nativeHandler = useRef<(command: NativeCommand) => void>(() => undefined);
  useLayoutEffect(() => {
    nativeHandler.current = nativeCommand;
  });
  useEffect(() => {
    void takeNativeCommands().then((commands) => {
      for (const command of commands) nativeHandler.current(command);
    });
    return onNativeCommand((command) => nativeHandler.current(command));
  }, []);

  // The regions a shell arranges (modern-interface.md §4.1): the feature elements, built once here, and the view state.
  const newTargetNode = newTarget(state, selected, view.activeDocId);
  const makeNew = (kind: NewKind): void => {
    const plan = newPlan(state, kind, newTargetNode, state.manifest.project.language);
    let chapterId: string | undefined;
    let made: string | undefined;
    for (const [at, step] of plan.entries()) {
      const parentId = step.parentId === '$chapter' ? chapterId : step.parentId;
      if (parentId === undefined) return;
      const { spec } = step;
      const outcome =
        spec.kind === 'comic'
          ? session.dispatch('comic.createBook', { parentId, title: spec.title, pages: 1 })
          : session.dispatch('binder.create', { parentId, type: spec.type, title: spec.title, ...(spec.kind === undefined ? {} : { kind: spec.kind }) });
      if (!outcome.ok) {
        report({ text: explain(outcome.error), tone: 'error' });
        return;
      }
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
  const labels = state.manifest.codexTypeLabels ?? {};
  const review = session.coherenceReview.snapshot();
  const regions: ShellRegions = {
    documentKind: mediaView !== null && mediaNode !== undefined ? mediaKindOf(mediaNode) : activeDoc === null ? null : 'scene',
    create: {
      target: newTargetNode?.title ?? null,
      make: makeNew,
      ...(hall?.prominence.newKinds === undefined ? {} : { order: hall.prominence.newKinds }),
    },
    ...(hall?.prominence.views === undefined ? {} : { viewOrder: hall.prominence.views }),
    codexTypeLabels: labels,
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
      closeOverflow: () => setOverflow(null),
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
        onAskDelete={askDelete}
        onShowCenter={showCenter}
        onOpened={() => {
          setPanel(null);
          setBinderChoice((count) => count + 1);
        }}
        onFocusSynopsis={() => {
          if (narrow) setPanel('inspector');
          requestInspector('synopsis');
          focusSoon('#inspector-synopsis');
        }}
        onAgentIntent={runAgentIntent}
        onNew={(kind) => makeNew(kind)}
        {...(hall?.prominence.newKinds === undefined ? {} : { newOrder: hall.prominence.newKinds })}
      />
    ),
    binderFooter: <BinderFooter session={session} runtime={store} target={target} />,
    minimap: minimapDots(state, activeDoc),
    codex: <CodexPanel session={session} onOpenDocument={openDocument} focus={codexFocus} onAgentIntent={runAgentIntent} onShow={setCodexShown} />,
    codexFor: (entryId, serial) => (
      <CodexPanel session={session} onOpenDocument={openDocument} focus={{ entryId, serial }} onAgentIntent={runAgentIntent} />
    ),
    findings: (
      <FindingsPanel
        session={session}
        onReveal={revealPassage}
        settings={settingsNow.coherence}
        providers={services.providers}
        controller={agent}
        onOpenAgent={() => {
          setAgentOpen(true);
          setPanel(null);
        }}
        onOpenDocument={openDocument}
        focusGroup={findingsFocus}
        onGroupFocused={() => setFindingsFocus(null)}
        focusRun={findingsRunFocus}
        onBackToInbox={inboxReturnTask === null ? undefined : returnToInbox}
        onShowOnTimeline={showOnTimeline}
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
      <Inspector session={session} nodeId={selected} onOpenCodex={openCodexEntry} onAgentIntent={runAgentIntent} onOpenPicture={openPictureBoard} />
    ),
    editor: (
      <EditorPane
        session={session}
        onDiscussPassage={discussPassage}
        docId={activeDoc}
        onNewDocument={() => createAndEdit(newItemParent(state, selected), 'document')}
        onNewChapter={
          newDocumentRefusalText(newItemParent(state, selected)) === undefined ? undefined : () => createAndEdit('manuscript', 'folder')
        }
        focusDocId={focusDocId}
        onFocusHandled={clearFocus}
        reveal={reveal}
        onRevealHandled={clearReveal}
        visible={center === 'editor' && mediaView === null}
        agent={agent}
        target={target}
        onSetTarget={saveTarget}
        agentEditMode={settingsNow.editor.agentEditMode}
      />
    ),
    editorFor: (docId, visible) => {
      const node = docId === null ? undefined : nodeById(state, docId);
      return (
        <EditorPane
          session={session}
        onDiscussPassage={discussPassage}
          docId={node?.type === 'document' && mediaKindOf(node) === null ? docId : null}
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
          keepsCaret
        />
      );
    },
    isMedia: (docId) => {
      const node = nodeById(state, docId);
      return node !== undefined && mediaKindOf(node) !== null;
    },
    corkboard: (
      <Corkboard
        session={session}
        zoom={zoom}
        onZoom={setZoom}
        renaming={renaming?.surface === 'card' ? renaming.nodeId : null}
        onRename={renameOn('card')}
        onAskDelete={askDelete}
      />
    ),
    corkboardFor: (folderId) => (
      <Corkboard
        session={session}
        zoom={zoom}
        onZoom={setZoom}
        renaming={renaming?.surface === 'card' ? renaming.nodeId : null}
        onRename={renameOn('card')}
        onAskDelete={askDelete}
        folderId={folderId}
      />
    ),
    following: { codexEntry: codexShown, boardScope: session.view.corkboardScope },
    timeline: (
      <TimelineView
        session={session}
        onOpenDocument={openDocument}
        onOpenFindings={openInFindings}
        focusRequest={timelineFocus}
        onFocusHandled={() => setTimelineFocus(null)}
      />
    ),
    pictures: (
      <PictureBoard session={session} focus={pictureFocus} onFocusHandled={() => setPictureFocus(null)} onOpenNode={openPictureNode} />
    ),
    sources: <SourceShelf session={session} onDiscussPassage={discussPassage} passageTarget={shelfPassage} />,
    media: mediaView,
    // The agent arrives with its lazy chunk; until it exists the boundary shows nothing.
    agent:
      agent === null || recurring === null ? null : (
        <AgentPanel
          session={session}
          agent={agent}
          recurring={recurring}
          startIntent={startIntent}
          draft={agentDraft}
          passage={agentPassage}
          model={chatModel}
          onPickModel={pickChatModel}
          open={agentOpen}
          onToggle={() => setAgentOpen((on) => !on)}
          sample={sample}
          onOpenProviders={openProviders}
          onOpenCitation={openCitation}
          onOpenTaskFindings={openTaskFindings}
          inboxFocus={inboxFocus}
          onInboxFocused={() => setInboxFocus(null)}
        />
      ),
    // The same panel for a shell that hosts it in a window of its own (Modern's companion, modern-interface.md §7.4, §8.10): always open,
    // with Close in its header. Only the shell that places it mounts it.
    agentWindow:
      agent === null || recurring === null ? null : (
        <WindowAgentPanel
          session={session}
          agent={agent}
          recurring={recurring}
          startIntent={startIntent}
          draft={agentDraft}
          passage={agentPassage}
          model={chatModel}
          onPickModel={pickChatModel}
          open
          onToggle={() => setAgentOpen((on) => !on)}
          onClose={() => setAgentOpen(false)}
          onAddProvider={openProviders}
          onOpenProviders={openProviders}
          onOpenCitation={openCitation}
          onOpenTaskFindings={openTaskFindings}
          inboxFocus={inboxFocus}
          onInboxFocused={() => setInboxFocus(null)}
          placement="window"
          sample={sample}
        />
      ),
    // A status region is a div: ARIA does not allow the role on an aside. The banner always says something, so its loading line holds
    // its place; the picture notices are usually empty, so they hold none and the view under them does not jump.
    storageBanner: !hosted && (showStorageBanner || pictureFacts.pictureCount > 0) ? (
      <LazyBoundary label={t`Browser storage`} variant={showStorageBanner ? 'pane' : 'notice'}>
        <BrowserNotices onExport={exportBundleOffering} {...(showStorageBanner
          ? { narrow, durability, onDismiss: () => { dismissBannerForVisit(); setBannerDismissed(true); } }
          : { projectId: session.projectId, facts: pictureFacts, ...(browserFolderPicker ? { onSaveToFolder: saveToFolder } : {}) })} />
      </LazyBoundary>
    ) : null,
    // The carried banner is not part of the status slot: a toast may cover, this may not (extensions.md §7).
    carriedBanner: session.carriedNotices().length === 0 ? null : (
      <LazyBoundary label={t`the carried extensions`} variant="notice">
        <CarriedExtensionNotice session={session} services={services} />
      </LazyBoundary>
    ),
    status: message === null && !folderSaving && review.kind !== 'running' && folderWatch.changed === null && !hosted ? null : (
      <>
        {review.kind === 'running' ? (
          <div className="status-line" role="status" data-testid="review-status" data-state="running">
            <span><Trans>The model review is running.</Trans></span>
            <button type="button" className="button is-quiet" onClick={() => {
              setFocusMode(false);
              setRail('findings');
              setRailRequest((count) => count + 1);
              if (narrow) setPanel('rail');
              focusSoon(`#${railTabId('findings')}`);
            }}><Trans>Show review</Trans></button>
            <button type="button" className="button is-quiet" disabled={review.stopRequested} onClick={() => session.coherenceReview.stop()}><Trans>Stop the review</Trans></button>
          </div>
        ) : null}
        {/* The account's copy of a hosted project: a save it did not take, or the question another device's save asks. Rendered only
            when a host has made this project a hosted one, so an ordinary project never fetches the notice. */}
        {hosted && <LazyBoundary label={t`the account copy`}>
          <HostedSaveNotice session={session} onReopenAccount={onReopenAccount} />
        </LazyBoundary>}
        {message !== null || folderSaving ? (
          <div className={`status-line is-${message?.tone ?? 'info'}`} role={message?.tone === 'error' ? 'alert' : 'status'} data-state={folderSaving ? 'saving' : undefined}>
            <span>
              {message?.text}
              {message?.link ? (
                <>
                  <button type="button" className="status-link" onClick={message.link.onClick}>
                    {message.link.label}
                  </button>
                  {message.link.after}
                </>
              ) : null}
              {folderSaving ? <>{message === null ? null : ' '}<Trans>Saving to the folder…</Trans></> : null}
            </span>
            {message === null ? null : <button type="button" className="button is-quiet" onClick={() => {
              reportChannel.dismiss();
              setMessage(null);
            }}>
              <Trans>Dismiss</Trans>
            </button>}
          </div>
        ) : null}
        {folderCopy === null || folderWatch.changed === null ? null : (
          <Suspense fallback={null}>
            <FolderChangeStatus
              folder={folderCopy}
              changed={folderWatch.changed}
              saved={saveState === 'saved'}
              onDismiss={folderWatch.dismiss}
              onReopen={onReopenFolder}
              onExport={exportBundleOffering}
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
        setAgentOpen(true);
        setPanel(null);
        if (text !== null) setAgentDraft((previous) => ({ text, serial: (previous?.serial ?? 0) + 1 }));
      },
      openSceneInfo: () => {
        if (narrow) setPanel('inspector');
        requestInspector('synopsis');
        focusSoon('#inspector-synopsis');
      },
    },
  };

  return (
    <ReportContext.Provider value={report}>
      <ModalStackState />
      <span data-testid="folder-save" data-state={folderSave.state.kind} hidden />
      <Shell regions={regions}>
        <ConfirmDialog
          open={doomed !== undefined}
          title={doomed ? t`Delete “${{ title: isolate(doomed.title) }}”?` : t`Delete?`}
          confirmLabel={t`Delete`}
          onCancel={() => setAskingDelete(null)}
          onConfirm={confirmDelete}
        >
          {doomed ? (
            <DeleteSummary descendants={doomed.descendants} documents={doomed.documents} words={doomed.words} />
          ) : null}
        </ConfirmDialog>

        <ConfirmDialog
          open={leaving !== null}
          title={t`Leave with proposed timeline changes?`}
          confirmLabel={t`Discard the changes and leave`}
          onCancel={() => setLeaving(null)}
          onConfirm={confirmLeaving}
        >
          <Trans>The timeline has proposed changes that are not applied. Nothing has been written to the project. Cancel keeps them in the tray; leaving discards them.</Trans>
        </ConfirmDialog>

        <ExportSweepOffer candidates={sweepOffer} onSweepThenExport={exportAfterSweep} onExport={() => { setSweepOffer(null); exportNow(); }} onCancel={() => setSweepOffer(null)} />

        {exporting ? (
          <LazyBoundary label={t`the export dialog`}>
            <ExportDialog session={session} selection={exportSelection} onClose={() => setExporting(false)} />
          </LazyBoundary>
        ) : null}
        {dialog?.kind === 'project' ? (
          <LazyBoundary label={t`the project panel`} variant="toast" onDismiss={closeDialog}>
            <ProjectPanel session={session} />
          </LazyBoundary>
        ) : null}
        {dialog?.kind === 'skills' ? (
          <LazyBoundary label={t`the Skills panel`} variant="toast" onDismiss={closeDialog}>
            <SkillsPanel session={session} />
          </LazyBoundary>
        ) : null}
        {dialog?.kind === 'agent-instructions' ? (
          <LazyBoundary label={t`the agent instructions`} variant="toast" onDismiss={closeDialog}>
            <AgentInstructionsPanel session={session} services={services} onAgentIntent={runAgentIntent} />
          </LazyBoundary>
        ) : null}
        {dialog?.kind === 'vocabulary' ? (
          <LazyBoundary label={t`the vocabulary editor`} variant="toast" onDismiss={closeDialog}>
            <VocabularyEditor session={session} />
          </LazyBoundary>
        ) : null}
        <ImportPreviewHost session={session} store={store} onOpenProject={onOpenProject} />


        <ConfirmDialog
          open={folderOffer !== null && !folderQuestion(folderOffer).newFolder}
          title={folderOffer ? folderQuestion(folderOffer).title : t`Save to the folder?`}
          confirmLabel={folderOffer ? folderQuestion(folderOffer).confirm : t`Save`}
          onCancel={folderSave.cancel}
          onConfirm={answerFolderQuestion}
        >
          {folderOffer && !folderQuestion(folderOffer).newFolder ? folderQuestion(folderOffer).body : null}
        </ConfirmDialog>
        {/* The questions that can be answered with a new folder: changed documents, another project, and an earlier save of this one. */}
        <ChoiceDialog
          open={folderOffer !== null && folderQuestion(folderOffer).newFolder}
          title={folderOffer ? folderQuestion(folderOffer).title : t`Save to the folder?`}
          choices={[
            { label: t`Save as a new folder…`, onChoose: saveAsNewFolder },
            { label: folderOffer ? folderQuestion(folderOffer).confirm : t`Save`, onChoose: answerFolderQuestion, danger: true },
          ]}
          onCancel={folderSave.cancel}
        >
          {folderOffer && folderQuestion(folderOffer).newFolder ? folderQuestion(folderOffer).body : null}
        </ChoiceDialog>
        <ChoiceDialog
          open={notEmptyFolder !== null}
          title={notEmptyQuestion(notEmptyFolder ?? '').title}
          choices={[{ label: t`Choose another folder…`, onChoose: saveAsNewFolder }]}
          onCancel={folderSave.cancel}
        >
          {notEmptyQuestion(notEmptyFolder ?? '').body}
        </ChoiceDialog>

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

function DeleteSummary({ descendants, documents, words }: { descendants: number; documents: number; words: number }): ReactNode {
  if (descendants === 0) {
    return (
      <p>
        {t`This removes the item and its ${plural(words, { one: '# word', other: '# words' })} from the project. You can undo it right after with Ctrl+Z.`}
      </p>
    );
  }
  return (
    <p>
      {documents > 0
        ? t`This removes the item, the ${plural(descendants, { one: '# item', other: '# items' })} inside it, and ${plural(words, { one: '# word', other: '# words' })} across ${plural(documents, { one: '# document', other: '# documents' })}. You can undo it right after with Ctrl+Z.`
        : t`This removes the item, the ${plural(descendants, { one: '# item', other: '# items' })} inside it. You can undo it right after with Ctrl+Z.`}
    </p>
  );
}

/**
 * The save state in the toolbar. A failure says what is safe right now and the one thing to do about it (ui-modules §5.3, rule 4):
 * the words are in this tab and are written again on the next change, and a backup is the copy that does not depend on the browser.
 */
function SaveIndicator({ state, words, onExport }: { state: SaveState; words: ReturnType<typeof saveStateWords>; onExport: () => void }): ReactNode {
  return (
    <span className={`save-state is-${state}`} role="status" data-testid="save-state" data-state={state}>
      {words.text}
      {words.offersBackup ? (
        <>
          {' '}
          <button type="button" className="button is-quiet" onClick={onExport}>
            <Trans>Export a backup</Trans>
          </button>
        </>
      ) : null}
    </span>
  );
}

/** The changed files, one line each, for a question that names them. Nothing renders for a save with none. */
function changedFilesList(files: readonly FolderFileChange[], previews: readonly FolderFilePreview[], omittedPreviews: number): ReactNode {
  if (files.length === 0) return null;
  const MAX_VISIBLE_FOLDER_FILE_LABELS = 12;
  const hiddenLabels = files.length - MAX_VISIBLE_FOLDER_FILE_LABELS;
  return (
    <ul>
      {files.slice(0, MAX_VISIBLE_FOLDER_FILE_LABELS).map((file, index) => {
        const kind = file.change;
        const filePreviews = previews.filter((item) => item.label === file.label && item.change === file.change);
        const count = filePreviews.length;
        return (
          <li key={index}>
            <div>
              {t`${{ file: isolate(file.label) }}: ${select(kind, {
                changed: 'changed',
                removed: 'removed',
                added: 'added',
                other: 'changed',
              })}`}
            </div>
            {filePreviews.map((preview, previewIndex) => {
              const position = previewIndex + 1;
              return (
                <section
                  className="folder-file-preview"
                  key={preview.path}
                  role="region"
                  aria-label={accessibleText(
                    count > 1
                      ? t`Changes for ${{ file: isolate(file.label) }}, file ${{ position }} of ${{ count }}`
                      : t`Changes for ${{ file: isolate(file.label) }}`,
                  )}
                >
                  <p className="field-note">
                    {count > 1 ? t`File ${{ position }} of ${{ count }} · − In the folder · + In this tab` : t`− In the folder · + In this tab`}
                  </p>
                  <pre className="folder-diff">
                    {preview.lines.map((line, lineIndex) => {
                      const marker = line.kind === 'folder' ? '− ' : line.kind === 'tab' ? '+ ' : line.kind === 'context' ? '  ' : '… ';
                      return <span className={`folder-diff-line is-${line.kind}`} key={lineIndex}>{marker}{line.text || ' '}{'\n'}</span>;
                    })}
                  </pre>
                </section>
              );
            })}
          </li>
        );
      })}
      {files.length > MAX_VISIBLE_FOLDER_FILE_LABELS ? (
        <li className="field-note">
          {plural(hiddenLabels, { one: '# more changed file label is not shown.', other: '# more changed file labels are not shown.' })}
        </li>
      ) : null}
      {omittedPreviews > 0 ? (
        <li className="field-note">
          {plural(omittedPreviews, {
            one: 'Detailed comparisons for # more file are not shown to keep the question manageable.',
            other: 'Detailed comparisons for # more files are not shown to keep the question manageable.',
          })}
        </li>
      ) : null}
    </ul>
  );
}

/** The question a stopped folder save asks, in the words the writer needs to answer it. */
function folderQuestion({
  reason,
  files,
  previews,
  omittedPreviews,
  partial,
  after,
  removed,
}: Pick<FolderOffer, 'reason' | 'files' | 'previews' | 'omittedPreviews' | 'partial' | 'after' | 'removed'>): {
  readonly title: string;
  readonly body: ReactNode;
  readonly confirm: string;
  /** Whether the question offers "Save as a new folder…" before its confirm. */
  readonly newFolder: boolean;
} {
  if (reason === 'files') {
    return {
      title: t`Some documents in this folder changed since Caotang last saved them`,
      body: (
        <>
          {partial ? (
            <p>
              <Trans>
                Another program changed these files in the folder while Caotang was saving, so the save stopped part way. The files before
                them were saved, and these were not:
              </Trans>
            </p>
          ) : null}
          {after ? (
            <p>
              <Trans>
                Another program changed these files in the folder while Caotang was saving. The save was written, and the folder now holds
                that program’s version of them:
              </Trans>
            </p>
          ) : null}
          {changedFilesList(files, previews, omittedPreviews)}
          <p>
            <Trans>
              Saving writes this tab’s version over them. The folder’s version is kept first, in <code>.caotang-backup</code> in the folder,
              so if you need anything from it, copy it from there.
            </Trans>
          </p>
        </>
      ),
      confirm: t`Save over them`,
      newFolder: true,
    };
  }
  if (reason === 'locked') {
    return {
      title: t`Another program may be using this folder`,
      body: after ? (
        <p>
          <Trans>
            A lock file appeared in this folder while Caotang was saving, so another program, such as the Caotang MCP server, may have read
            the folder part way through the save. The save was written. Saving again now can overwrite what that program writes. Save again
            anyway?
          </Trans>
        </p>
      ) : (
        <p>
          <Trans>
            A lock file in this folder says that another program, such as the Caotang MCP server, may be using it, or that server could
            not be paused for this save. Saving now can overwrite what that program has written. If no such program is running, the lock
            was left behind when one closed. Save anyway?
          </Trans>
        </p>
      ),
      confirm: t`Save anyway`,
      newFolder: false,
    };
  }
  if (reason === 'changed' && removed) {
    return {
      title: t`This folder’s caotang.json was removed`,
      body: (
        <>
          <p>
            <Trans>
              Another program removed <code>caotang.json</code> from this folder after Caotang last loaded or saved it, so nothing was
              written.
            </Trans>
          </p>
          <p>
            <Trans>
              Saving here writes <code>caotang.json</code> back into the folder from this tab, with the project as this tab holds it.
            </Trans>
          </p>
          {changedFilesList(files, previews, omittedPreviews)}
        </>
      ),
      confirm: t`Write it back`,
      newFolder: false,
    };
  }
  if (reason === 'changed') {
    return {
      title: t`This folder changed since Caotang last saved it`,
      body: (
        <>
          <p>
            {after ? (
              <Trans>
                <code>caotang.json</code> in this folder was changed by another program while Caotang was saving it, so the folder now holds
                that program’s version.
              </Trans>
            ) : (
              <Trans>
                <code>caotang.json</code> in this folder was changed by another program after Caotang last loaded or saved it, so nothing
                was written.
              </Trans>
            )}
          </p>
          <p>
            <Trans>
              To see the folder’s newer copy, go to Projects and open the folder again: it opens as a separate project. Saving here writes <code>caotang.json</code> from this tab, and an older one that is there is kept as a backup.
            </Trans>
          </p>
          {changedFilesList(files, previews, omittedPreviews)}
        </>
      ),
      confirm: t`Save over it`,
      newFolder: false,
    };
  }
  if (reason === 'earlier') {
    return {
      title: t`This folder holds an earlier save of this project`,
      body: (
        <p>
          <Trans>
            Caotang has no record of what this folder held when this project was last saved there, so it can’t tell which documents changed
            since. Saving writes this tab’s version over the folder’s documents. The folder’s version of each one it replaces is kept in <code>.caotang-backup</code> in the folder, and an older <code>caotang.json</code> is kept as a backup of its own, so if you need anything from it, copy it from there.
          </Trans>
        </p>
      ),
      confirm: t`Save over it`,
      newFolder: true,
    };
  }
  return {
    title: t`This folder already holds another project`,
    body: (
      <p>
        <Trans>
          Saving here replaces that project’s <code>caotang.json</code> and any of its documents that share an id with this one. Caotang
          keeps a backup of that <code>caotang.json</code>, and copies each document it replaces to <code>.caotang-backup</code> in the
          folder.
        </Trans>
      </p>
    ),
    confirm: t`Save over it`,
    newFolder: true,
  };
}

/**
 * The question "Save as a new folder…" asks when the folder the writer picked is not empty: a new folder for this project must hold
 * nothing yet, so no file of another project or program is written over.
 */
function notEmptyQuestion(name: string): { readonly title: string; readonly body: ReactNode } {
  // Isolated once, and named, so the catalogue holds `{folderName}` rather than a positional `{0}`.
  const folderName = isolate(name);
  return {
    title: t`That folder is not empty`,
    body: (
      <p>
        <Trans>
          The folder “{folderName}” already has files in it, so nothing was saved there. A new folder for this project must be empty.
          Choose another folder, or make an empty one in the folder picker.
        </Trans>
      </p>
    ),
  };
}

/** Focus an element once the next frame has rendered it. */
function focusSoon(selector: string): void {
  requestAnimationFrame(() => {
    document.querySelector<HTMLElement>(selector)?.focus();
  });
}

/** The surface a delete was asked from: the binder's rows, or the corkboard's cards. */
type DeleteSurface = 'binder' | 'corkboard';

/** Where focus goes after a delete: the surface, and the node that takes the removed node's place (null for none). */
interface DeletePlace {
  readonly surface: DeleteSurface;
  readonly successor: string | null;
}

/** The sibling that takes a node's place when it is deleted: the next sibling, else the previous one, else the parent. */
function successorOf(state: ProjectState, nodeId: string): string | null {
  const node = nodeById(state, nodeId);
  if (!node || node.parentId === null) return null;
  const siblings = childrenOf(state, node.parentId);
  const at = siblings.findIndex((sibling) => sibling.id === nodeId);
  return siblings[at + 1]?.id ?? siblings[at - 1]?.id ?? node.parentId;
}

/**
 * Focus the row or card that took the removed node's place. It waits one turn, after the dialog has closed and returned focus to
 * the removed row (the deferred focus `keyboardMove` uses). On the corkboard, a parent that is not a card gives the first card.
 */
function focusAfterDelete(place: DeletePlace): void {
  setTimeout(() => {
    const root = place.surface === 'binder' ? '.binder-tree' : '.corkboard';
    const item = place.surface === 'binder' ? '[data-node-id]' : 'article.card[data-node-id]';
    const successor = place.successor === null ? null : document.querySelector<HTMLElement>(`${root} [data-node-id="${CSS.escape(place.successor)}"]`);
    (successor ?? document.querySelector<HTMLElement>(`${root} ${item}`))?.focus();
  }, 0);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** What the agent is doing: a turn working, a card waiting for the writer, or nothing. `idle` until the controller has loaded. */
function activityOf(agent: AgentController | null): AgentActivity {
  if (agent === null) return 'idle';
  const snapshot = agent.snapshot();
  if (snapshot.phase === 'parked-on-card' || snapshot.phase === 'parked-on-offer') return 'waiting';
  return snapshot.busy ? 'working' : 'idle';
}
