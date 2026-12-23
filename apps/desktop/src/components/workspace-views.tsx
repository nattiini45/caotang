/**
 * The views the workspace draws only when the writer reaches them, each its own download (lazy-view.tsx), and the panels the toolbar
 * opens over the page through a dialog request (dialog-requests.ts).
 */
/* lingui-set comment="Interpolated values: backup, badge, count, descendants, documents, error, file, folder, folderName, kind, label, position, shortcut, title, words" */

import { lazy, type ReactNode } from 'react';
import { t } from '@lingui/core/macro';

import type { AppServices } from '../app/services.js';
import type { ProjectSession } from '../app/session.js';
import { closeDialog, useDialogRequest, type DialogRequest } from './dialog-requests.js';
import { LazyBoundary, lazyNamed, lazyView } from './lazy-view.js';

/**
 * The account's save notice is loaded when a hosted project first has something to say, which is the only time it exists: the app's own
 * projects never render it, so its code and its states stay out of the first load (hosted.md §7.2).
 */
export const HostedSaveNotice = lazyView(() => import('./HostedSaveNotice.js'));
export const BrowserNotices = lazyView(() => import('./BrowserStorageBanner.js'));
export const CarriedExtensionNotice = lazyView(async () => {
  const module = await import('./CarriedExtensionNotice.js');
  // The notice shares the Settings dialogue's catalogue (its review card is the install card), in place before it draws.
  const { settingsCatalogueReady } = await import('./settings-catalogue.js');
  await settingsCatalogueReady;
  return module;
});

/**
 * The folder-change offer and the watcher behind it load only while a native folder is open (desktop.md §External folder
 * changes): the website neither watches a folder nor fetches this chunk.
 */
export const FolderChangeStatus = lazy(() => import('./FolderChangeStatus.js').then((module) => ({ default: module.FolderChangeStatus })));

export const PictureBoard = lazyNamed(() => import('../media/PictureBoard.js'), 'PictureBoard');
export const SourceShelf = lazyNamed(() => import('./SourceShelf.js'), 'SourceShelf', (module) => module.sourcesCatalogueReady);
export const TimelineView = lazyNamed(() => import('./timeline/TimelineView.js'), 'TimelineView', (module) => module.timelineCatalogueReady);
export const AgentPanel = lazyNamed(() => import('./AgentPanel.js'), 'AgentPanel', (module) => module.agentCatalogueReady);
export const WindowAgentPanel = lazyView(async () => {
  const module = await import('./shell/modern/window-agent.js');
  const { agentCatalogueReady } = await import('./AgentPanel.js');
  await agentCatalogueReady;
  return module;
});
export const ExportDialog = lazyNamed(() => import('./ExportDialog.js'), 'ExportDialog', (module) => module.exportDialogCatalogueReady);
// The Findings and Activity tabs carry the coherence review and the agent's turn reports, which the first screen does not read.
export const FindingsPanel = lazyNamed(() => import('./FindingsPanel.js'), 'FindingsPanel');
export const ActivityPanel = lazyNamed(() => import('./ActivityPanel.js'), 'ActivityPanel');
export const TracePanel = lazyNamed(() => import('./TracePanel.js'), 'TracePanel');
// The Codex rail and the corkboard are views the writer switches to; both load with the switch, as the timeline and the pictures do.
export const CodexPanel = lazyNamed(() => import('./CodexPanel.js'), 'CodexPanel');
export const Corkboard = lazyNamed(() => import('./Corkboard.js'), 'Corkboard');

const ProjectPanel = lazyNamed(() => import('./ProjectPanel.js'), 'ProjectPanel', (module) => module.projectPanelCatalogueReady);
const SkillsPanel = lazyNamed(() => import('./SkillsPanel.js'), 'SkillsPanel');
const AgentInstructionsPanel = lazyNamed(() => import('./AgentInstructionsPanel.js'), 'AgentInstructionsPanel');
const VocabularyEditor = lazyNamed(() => import('./VocabularyEditor.js'), 'VocabularyEditor');

/** The panel a dialog request opens, and what a failed load of its code calls it. */
function requestedPanel(
  kind: DialogRequest['kind'],
  { session, services, onAgentIntent }: DialogRequestPanelProps,
): { readonly label: string; readonly panel: ReactNode } {
  const panels: Record<DialogRequest['kind'], () => { readonly label: string; readonly panel: ReactNode }> = {
    project: () => ({ label: t`the project panel`, panel: <ProjectPanel session={session} /> }),
    skills: () => ({ label: t`the Skills panel`, panel: <SkillsPanel session={session} /> }),
    'agent-instructions': () => ({
      label: t`the agent instructions`,
      panel: <AgentInstructionsPanel session={session} services={services} onAgentIntent={onAgentIntent} />,
    }),
    vocabulary: () => ({ label: t`the vocabulary editor`, panel: <VocabularyEditor session={session} /> }),
  };
  return panels[kind]();
}

interface DialogRequestPanelProps {
  readonly session: ProjectSession;
  readonly services: AppServices;
  readonly onAgentIntent: (intent: string) => void;
}

/** The panel the open dialog request names: each is read when its request opens, so its code stays out of the first load. */
export function DialogRequestPanel(props: DialogRequestPanelProps): ReactNode {
  const dialog = useDialogRequest();
  if (dialog === null) return null;
  const { label, panel } = requestedPanel(dialog.kind, props);
  return (
    <LazyBoundary key={dialog.kind} label={label} variant="toast" onDismiss={closeDialog}>
      {panel}
    </LazyBoundary>
  );
}
