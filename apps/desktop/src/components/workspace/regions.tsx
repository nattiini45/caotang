/**
 * The regions the writing workspace hands a shell (../Workspace.tsx, modern-interface.md §4.1): the feature elements built
 * once from the workspace's state and handlers, the shell actions, the view state, the status and save slots and the
 * palette's handlers. This is a pure builder — it keeps no state and changes nothing itself; it wires the workspace's own
 * handlers into the shape shell/regions.ts declares, so a shell only arranges them. The panels it names come from
 * workspace-views.tsx and load lazily on use; the handlers are the ones Workspace uses elsewhere.
 */
import { Suspense, type ReactNode } from 'react';
import { t } from '@lingui/core/macro';
import type { ProjectState, RuntimeStore, TreeNode } from '@caotang/store';
import type { ManuscriptPassageAttachment, SourcePassageAttachment } from '@caotang/harness';

import type { SubmitOptions } from '../../app/agent.js';
import { nodeById } from '../../app/binder-model.js';
import { openFindingCount, openFindingsOfScene } from '../../app/findings-model.js';
import type { DirectoryHandleLike } from '../../app/fs-access.js';
import type { saveStateWords } from '../../app/integrity-model.js';
import type { NewKind } from '../../app/new-menu.js';
import type { AppServices } from '../../app/services.js';
import type { AppSettings } from '../../app/settings.js';
import type { FolderBaseline, ProjectSession, SaveState } from '../../app/session.js';
import type { TargetProgress } from '../../app/session-progress.js';
import type { ShellAction } from '../../app/shell-actions.js';
import type { FolderWatch } from '../../app/use-folder-watch.js';
import { mediaKindOf } from '../../media/index.js';
import type { AgentPanelProps } from '../AgentPanel.js';
import type { ResearchRecord } from '@caotang/sources';
import type { CenterMode } from '../Binder.js';
import { Binder } from '../Binder.js';
import { BinderFooter } from '../BinderFooter.js';
import type { FindingsPanelProps } from '../FindingsPanel.js';
import { Inspector } from '../Inspector.js';
import { LazyBoundary } from '../lazy-view.js';
import type { SettingsSection } from '../LazySettings.js';
import type { SourcePassageTarget } from '../SourceReader.js';
import type { StatusMessage } from '../shared.js';
import type { DeleteQuestion } from '../workspace-delete.js';
import { focusSoon } from '../workspace-delete.js';
import type { BundleExport } from '../workspace-export.js';
import { railTabId } from '../shell/ClassicShell.js';
import { minimapDots } from '../shell/minimap.js';
import type { RailTab, ShellRegions, ShellView } from '../shell/regions.js';
import type { usePanelRequests } from '../use-panel-requests.js';
import { selectNode } from '../actions.js';
import {
  ActivityPanel,
  AgentPanel,
  CarriedExtensionNotice,
  CodexPanel,
  FindingsPanel,
  FolderChangeStatus,
  HostedSaveNotice,
  PictureBoard,
  SourceShelf,
  TimelineView,
  TracePanel,
  WindowAgentPanel,
} from '../workspace-views.js';
import { SaveIndicator } from '../workspace-folder-questions.js';
import { ReviewStatus, StatusLine } from '../workspace-status.js';
import type { Renaming } from '../Workspace.js';

/* lingui-set comment="Interpolated values: backup, badge, count, descendants, documents, error, file, folder, folderName, kind, label, position, shortcut, title, words" */

export interface WorkspaceRegionsDeps {
  readonly session: ProjectSession;
  readonly store: RuntimeStore;
  readonly state: ProjectState;
  readonly services: AppServices;
  readonly shellView: ShellView;
  readonly actions: readonly ShellAction[];
  readonly mediaView: ReactNode;
  readonly mediaNode: TreeNode | undefined;
  readonly activeDoc: string | null;
  readonly activeDocId: string | null;
  readonly newTargetTitle: string | null;
  readonly makeNew: (kind: NewKind) => void;
  readonly createOrder: readonly string[] | undefined;
  readonly viewOrder: readonly string[] | undefined;
  readonly renaming: Renaming | null;
  readonly renameOn: (surface: Renaming['surface']) => (nodeId: string | null) => void;
  readonly deletion: DeleteQuestion;
  readonly showCenter: (mode: CenterMode) => void;
  readonly bumpBinderChoice: () => void;
  readonly bumpRailRequest: () => void;
  readonly openSynopsis: () => void;
  readonly runAgentIntent: (intent: string, options?: SubmitOptions) => void;
  readonly requests: ReturnType<typeof usePanelRequests>;
  readonly setCodexShown: (entryId: string | null) => void;
  readonly coherence: AppSettings['coherence'];
  readonly agent: FindingsPanelProps['controller'];
  readonly openAgent: () => void;
  readonly hallChecks: FindingsPanelProps['hallChecks'];
  readonly selected: string | null;
  readonly bundle: BundleExport;
  readonly editorPane: (docId: string | null, visible: boolean, keepsCaret?: boolean) => ReactNode;
  readonly proseDoc: (docId: string | null) => string | null;
  readonly corkboardOf: (scope: { readonly folderId?: string }) => ReactNode;
  readonly codexShown: string | null;
  readonly discussPassage: (attachment: SourcePassageAttachment | ManuscriptPassageAttachment) => void;
  readonly shelfPassage: SourcePassageTarget | null;
  readonly consumeShelfPassage: (target: SourcePassageTarget) => void;
  readonly recordTarget: { readonly recordId: string; readonly serial: number } | null;
  readonly onContinueFromRecord: (record: ResearchRecord) => void;
  readonly agentProps: Omit<AgentPanelProps, 'open'> | null;
  readonly openProviders: () => void;
  readonly storageBanner: ReactNode;
  readonly message: StatusMessage | null;
  readonly folderSaving: boolean;
  readonly reviewRunning: boolean;
  readonly folderWatch: FolderWatch;
  readonly hosted: boolean;
  readonly setFocusMode: (on: boolean) => void;
  readonly revealRail: (tab: RailTab) => void;
  readonly dismissMessage: () => void;
  readonly folderCopy: FolderBaseline['folder'] | null;
  readonly onReopenFolder: (folder: DirectoryHandleLike) => void;
  readonly onReopenAccount?: () => void;
  readonly saveState: SaveState;
  readonly saveWords: ReturnType<typeof saveStateWords> | null;
  readonly saveTarget: (words: number) => void;
  readonly setSettingsSection: (section: SettingsSection) => void;
  readonly setAgentDraft: (value: { readonly text: string }) => void;
  readonly setFocusDocId: (docId: string | null) => void;
  readonly target: TargetProgress;
}

export function buildWorkspaceRegions(deps: WorkspaceRegionsDeps): ShellRegions {
  const {
    session, store, state, services, shellView, actions, mediaView, mediaNode, activeDoc, activeDocId,
    newTargetTitle, makeNew, createOrder, viewOrder, renaming, renameOn, deletion, showCenter,
    bumpBinderChoice, bumpRailRequest, openSynopsis, runAgentIntent, requests, setCodexShown, coherence,
    agent, openAgent, hallChecks, selected, bundle, editorPane, proseDoc, corkboardOf, codexShown,
    discussPassage, shelfPassage, consumeShelfPassage, recordTarget, onContinueFromRecord, agentProps, openProviders, storageBanner, message, folderSaving,
    reviewRunning, folderWatch, hosted, setFocusMode, revealRail, dismissMessage, folderCopy,
    onReopenFolder, onReopenAccount, saveState, saveWords, saveTarget, setSettingsSection,
    setAgentDraft, setFocusDocId, target,
  } = deps;

  return {
    documentKind: mediaView !== null && mediaNode !== undefined ? mediaKindOf(mediaNode) : activeDoc === null ? null : 'scene',
    create: {
      target: newTargetTitle,
      make: makeNew,
      ...(createOrder === undefined ? {} : { order: createOrder }),
    },
    ...(viewOrder === undefined ? {} : { viewOrder }),
    codexTypeLabels: state.manifest.codexTypeLabels ?? {},
    projectName: state.manifest.project.name,
    actions,
    view: shellView,
    binder: (
      <Binder
        session={session}
        renaming={renaming?.surface === 'binder' ? renaming.nodeId : null}
        onRename={renameOn('binder')}
        onAskDelete={deletion.ask}
        onShowCenter={showCenter}
        onOpened={() => {
          shellView.setPanel(null);
          bumpBinderChoice();
        }}
        onFocusSynopsis={openSynopsis}
        onAgentIntent={runAgentIntent}
        onNew={(kind) => makeNew(kind)}
        {...(createOrder === undefined ? {} : { newOrder: createOrder })}
      />
    ),
    binderFooter: <BinderFooter session={session} runtime={store} target={target} />,
    minimap: minimapDots(state, activeDoc),
    codex: <CodexPanel session={session} onOpenDocument={requests.openDocument} focus={requests.codexFocus} onAgentIntent={runAgentIntent} onShow={setCodexShown} />,
    codexFor: (entryId, serial) => (
      <CodexPanel session={session} onOpenDocument={requests.openDocument} focus={{ entryId, serial }} onAgentIntent={runAgentIntent} />
    ),
    findings: (
      <FindingsPanel
        session={session}
        onReveal={requests.revealPassage}
        settings={coherence}
        providers={services.providers}
        controller={agent}
        onOpenAgent={openAgent}
        onOpenDocument={requests.openDocument}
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
      bumpRailRequest();
      requests.openInFindings(factGroup);
    },
    activity: <ActivityPanel session={session} onExport={() => void bundle.exportActivity()} onResumeRun={() => shellView.setAgentOpen(true)} />,
    trace: <TracePanel services={services} session={session} projectName={state.manifest.project.name} />,
    inspector: (
      <Inspector session={session} nodeId={selected} onOpenCodex={requests.openCodexEntry} onAgentIntent={runAgentIntent} onOpenPicture={requests.openPictureBoard} />
    ),
    editor: editorPane(activeDoc, shellView.center === 'editor' && mediaView === null),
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
        onOpenDocument={requests.openDocument}
        onOpenFindings={requests.openInFindings}
        focusRequest={requests.timelineFocus}
        onFocusHandled={requests.clearTimelineFocus}
      />
    ),
    pictures: (
      <PictureBoard session={session} focus={requests.pictureFocus} onFocusHandled={requests.clearPictureFocus} onOpenNode={requests.openPictureNode} />
    ),
    sources: <SourceShelf session={session} onDiscussPassage={discussPassage} passageTarget={shelfPassage} onPassageTargetConsumed={consumeShelfPassage} recordTarget={recordTarget} onContinueFromRecord={onContinueFromRecord} />,
    media: mediaView,
    // The agent arrives with its lazy chunk; until it exists the boundary shows nothing.
    agent: agentProps === null ? null : <AgentPanel {...agentProps} open={shellView.agentOpen} />,
    // The same panel for a shell that hosts it in a window of its own (Modern's companion, modern-interface.md §7.4, §8.10): always open,
    // with Close in its header. Only the shell that places it mounts it.
    agentWindow:
      agentProps === null ? null : (
        <WindowAgentPanel {...agentProps} open onClose={() => shellView.setAgentOpen(false)} onAddProvider={openProviders} placement="window" />
      ),
    storageBanner,
    // The carried banner is not part of the status slot: a toast may cover, this may not (extensions.md §7).
    carriedBanner: session.carriedNotices().length === 0 ? null : (
      <LazyBoundary label={t`the carried extensions`} variant="notice">
        <CarriedExtensionNotice session={session} services={services} />
      </LazyBoundary>
    ),
    status: message === null && !folderSaving && !reviewRunning && folderWatch.changed === null && !hosted ? null : (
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
              onExport={bundle.exportOffering}
            />
          </Suspense>
        )}
      </>
    ),
    saveState: saveWords === null ? (
      <LazyBoundary label={null}><HostedSaveNotice session={session} localSaving={saveState === 'saving'} /></LazyBoundary>
    ) : <SaveIndicator state={saveState} words={saveWords} onExport={bundle.exportNow} />,
    progress: { target, setTarget: saveTarget, saveState, saveWords, exportBackup: bundle.exportNow },
    search: {
      state,
      activeDocId,
      openNode: (nodeId) => {
        const node = nodeById(state, nodeId);
        if (node === undefined) return;
        selectNode(session, nodeId);
        shellView.setPanel(null);
        if (node.type !== 'document') {
          showCenter('corkboard');
          return;
        }
        shellView.setCenter('editor');
        if (mediaKindOf(node) === null) setFocusDocId(nodeId);
      },
      openCodexEntry: requests.openCodexEntry,
      openSettings: setSettingsSection,
      openAgent: (text) => {
        openAgent();
        if (text !== null) setAgentDraft({ text });
      },
      openSceneInfo: openSynopsis,
    },
  };
}
