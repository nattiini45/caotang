/**
 * The binder row context menu (../Binder.tsx): the entries a right click or the narrow row's Actions button shows for a
 * node — open, the new document, folder and media kinds it takes, edit synopsis, rename, the agent's access rule, the
 * keyboard's moves as entries and delete. The entries call back into the binder's own actions; only the agent access rule
 * is dispatched from here (session.setAgentAccess).
 */
import { t } from '@lingui/core/macro';
import { isStructuralFolder, type ProjectState, type TreeNode } from '@caotang/store';
import type { ProjectSession } from '../../app/session.js';
import { SECTION_IDS, isContainer, isMovable, type KeyboardStep } from '../../app/binder-model.js';
import { accessLabel, effectiveAccess } from '../../app/agent-rules-model.js';
import { mediaCreateItems, type MediaCreateSpec } from '../../media/create-menu.js';
import type { MenuItem } from '../shared.js';
import type { CenterMode } from '../Binder.js';

/* lingui-set comment="Binder row labels. Interpolated values: access is an access level's name, from is the node the rule was set on, title is a row's title." */

export interface ContextMenuDeps {
  readonly session: ProjectSession;
  readonly state: ProjectState;
  readonly create: (parentId: string, type: 'folder' | 'document', named?: string) => void;
  readonly createMedia: (parentId: string, spec: MediaCreateSpec) => void;
  readonly choose: (nodeId: string) => void;
  readonly keyboardMove: (nodeId: string, step: KeyboardStep) => void;
  readonly onRename: (nodeId: string | null) => void;
  readonly onAskDelete: (nodeId: string) => void;
  readonly onShowCenter: (mode: CenterMode) => void;
  readonly onOpened?: () => void;
  readonly onFocusSynopsis: () => void;
}

export function contextItems(node: TreeNode, deps: ContextMenuDeps): MenuItem[] {
  const { session, state, create, createMedia, choose, keyboardMove, onRename, onAskDelete, onShowCenter, onOpened, onFocusSynopsis } = deps;
  const items: MenuItem[] = [];
  const isSection = (SECTION_IDS as readonly string[]).includes(node.id);
  if (node.type === 'document') {
    items.push({
      key: 'open',
      label: t`Open in editor`,
      onSelect: () => {
        session.dispatch('view.setActiveDoc', { docId: node.id });
        onShowCenter('editor');
        onOpened?.();
      },
    });
  }
  if (isContainer(node)) {
    // The manuscript takes chapters only, so a document there would be refused: the menu offers it on a chapter or research.
    if (node.id !== 'manuscript') {
      items.push({ key: 'new-document', label: t`New document here`, onSelect: () => create(node.id, 'document') });
    }
    // Folders nest (project-format §2): a section takes a chapter or a part, a part takes a chapter, and a folder made inside a
    // chapter turns that chapter into a part. A storyboard holds shots only, so it offers no folder.
    if (isSection || isStructuralFolder(node)) {
      items.push({ key: 'new-folder', label: t`New folder here`, onSelect: () => create(node.id, 'folder') });
    }
  }
  // The media kinds a folder or a storyboard earns (media/create-menu.ts). A section gets the same entries as a folder.
  items.push(...mediaCreateItems(node, createMedia, session.state.manifest.project.language));
  if (!isSection) {
    items.push({
      key: 'synopsis',
      label: t`Edit synopsis`,
      separatorBefore: items.length > 0,
      onSelect: () => {
        choose(node.id);
        onFocusSynopsis();
      },
    });
    items.push({ key: 'rename', label: t`Rename`, onSelect: () => onRename(node.id) });
  }
  // How far the agent may go here (agent-harness §4, Rules): one project rule, kept in the project's file. A section is not a place the
  // writer restricts as a whole, but its folders are, so the manuscript and research roots offer it too.
  const held = effectiveAccess(session.agentRules(), state, node.id);
  if (held.inheritedFrom !== undefined) {
    items.push({
      key: 'agent-inherited',
      label: t`${{ access: accessLabel(held.access) }} (set on ${{ from: held.inheritedFrom.title }})`,
      onSelect: () => undefined,
      disabled: true,
      separatorBefore: true,
    });
  } else {
    for (const [index, access] of (['full', 'read-only', 'none'] as const).entries()) {
      items.push({
        key: `agent-${access}`,
        label: accessLabel(access),
        checked: held.access === access,
        ...(index === 0 ? { separatorBefore: true } : {}),
        onSelect: () => session.setAgentAccess(node.id, access),
      });
    }
  }
  if (isMovable(node)) {
    // The keyboard's moves, as menu entries, so a writer who does not use Alt+arrow still reorders (ui-modules §0.4).
    items.push(
      { key: 'move-up', label: t`Move up`, separatorBefore: true, onSelect: () => keyboardMove(node.id, 'up') },
      { key: 'move-down', label: t`Move down`, onSelect: () => keyboardMove(node.id, 'down') },
      { key: 'move-out', label: t`Move out of folder`, onSelect: () => keyboardMove(node.id, 'out') },
      { key: 'move-in', label: t`Move into folder above`, onSelect: () => keyboardMove(node.id, 'in') },
    );
    items.push({
      key: 'delete',
      label: t`Delete…`,
      danger: true,
      separatorBefore: true,
      onSelect: () => onAskDelete(node.id),
    });
  }
  return items;
}
