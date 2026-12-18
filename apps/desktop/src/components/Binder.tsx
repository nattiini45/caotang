/**
 * The binder — ui-modules §2. A flat tree (ARIA `tree` with `aria-level` on each row)
 * over the two fixed sections, their folders and their documents. Folders nest: a part
 * is a folder that holds chapters (Part → Chapter → Scene, project-format §2), and its
 * row says "Part" in words, so the structure is read out as well as indented.
 *
 * Every change it makes is one dispatch (see `actions.ts`). What it owns is only what
 * the spec says it owns: the expansion overrides and selection (both bus view state),
 * and which row is being renamed, dragged or hovered (ephemeral UI state).
 *
 * This file is the composition: the toolbar, the tree of rows, the pickers and the new
 * menu. The parts live beside it under binder/: the row view in binder/row-view.tsx, the
 * row context menu builder in binder/context-menu.ts, drag and drop in
 * binder/use-binder-drag.ts, tree keys in binder/use-binder-keys.ts, and the empty states
 * in binder/empty-states.tsx. The tree model is app/binder-model.ts.
 */

import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import {
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import { defaultTitleOf, isolate } from '@caotang/i18n';

import {
  childrenOf,
  dropRefusalText,
  isContainer,
  newFolderParent,
  newItemParent,
  nodeById,
  visibleRows,
  type KeyboardStep,
} from '../app/binder-model.js';
import { filterResultFor, furnitureFor } from '../app/furniture-store.js';
import type { ProjectSession } from '../app/session.js';
import { BinderFilterBar } from './BinderFilters.js';
import { accessOf } from '../app/agent-rules-model.js';
import type { MediaCreateSpec } from '../media/create-menu.js';
import { newGroups, type NewKind } from '../app/new-menu.js';
import { useNarrow } from './narrow.js';
import { Menu, useReport, useSession, type MenuAnchor, type MenuItem } from './shared.js';
import { ManuscriptImportActions } from './ManuscriptImport.js';
import { ScriptImportActions } from './ScriptImport.js';
import {
  commitTitle,
  createFromSpec,
  createdId,
  keyboardMove as moveByKey,
  liveSelection,
  newNode,
  selectNode,
  setExpanded,
  setLabel,
  setStatus,
  succeeded,
} from './actions.js';
import { vocabularyItems } from './vocabulary-menu.js';
import { contextItems } from './binder/context-menu.js';
import { FilterEmpty, ManuscriptEmpty, ResearchEmpty } from './binder/empty-states.js';
import { BinderRowView } from './binder/row-view.js';
import { useBinderDrag } from './binder/use-binder-drag.js';
import { useBinderKeys } from './binder/use-binder-keys.js';

/* lingui-set comment="Binder row labels. Interpolated values: access is an access level's name, from is the node the rule was set on, title is a row's title." */
export type CenterMode = 'editor' | 'corkboard' | 'timeline' | 'pictures' | 'sources';

export interface BinderProps {
  readonly session: ProjectSession;
  readonly renaming: string | null;
  readonly onRename: (nodeId: string | null) => void;
  readonly onAskDelete: (nodeId: string) => void;
  readonly onShowCenter: (mode: CenterMode) => void;
  /** A document was chosen to be written in, from a row or its menu (not made by "New document"). The narrow layout closes the drawer on it. */
  readonly onOpened?: () => void;
  readonly onFocusSynopsis: () => void;
  /** Sends a plain-language request to the agent: the empty states' next step (ui-modules §0.3). Opens the agent panel. */
  readonly onAgentIntent: (intent: string) => void;
  /** The one New (app/new-menu.ts): Classic's **New document ▾** lists it (#481). Modern's own **+ New** is in the top ornament. */
  readonly onNew?: (kind: NewKind) => void;
  /** A hall's preferred order of the New kinds (halls.md §6.2); none keeps the base order, and nothing is removed. */
  readonly newOrder?: readonly string[];
}

type Picker =
  | { readonly kind: 'context'; readonly nodeId: string; readonly anchor: MenuAnchor }
  | { readonly kind: 'status'; readonly nodeId: string; readonly anchor: MenuAnchor }
  | { readonly kind: 'label'; readonly nodeId: string; readonly anchor: MenuAnchor };

export function Binder(props: BinderProps): ReactNode {
  useLingui();
  const { session, renaming, onRename, onAskDelete, onShowCenter, onOpened, onFocusSynopsis, onAgentIntent, onNew, newOrder } = props;
  useSession(session);
  const narrow = useNarrow();
  const report = useReport();
  const { state, view } = session;
  const furniture = furnitureFor(session);
  const applied = useSyncExternalStore(furniture.subscribe, furniture.snapshot).applied;
  // binder-filters §3: a filter shows its matches with their ancestors, and both roots. Every container is opened for it, so a
  // match inside a folder the writer had closed is not hidden. Without a filter the binder shows what the writer has opened.
  const filtered = applied === null ? null : filterResultFor(state, applied.criteria, new Date());
  const filteredIds = filtered === null ? null : new Set(filtered.visible);
  const rows =
    filteredIds === null
      ? visibleRows(state, view.expanded)
      : visibleRows(state, Object.fromEntries(state.manifest.tree.filter(isContainer).map((node) => [node.id, true]))).filter((row) =>
          filteredIds.has(row.node.id),
        );
  const selected = liveSelection(state, view.selection);
  const { drag, hover, onDragOver, onDrop, onTreeDrop } = useBinderDrag(session, report, state);
  const [picker, setPicker] = useState<Picker | null>(null);
  const [newMenu, setNewMenu] = useState<MenuAnchor | null>(null);
  const treeRef = useRef<HTMLDivElement>(null);

  // Read only from event handlers: the row elements are found in the tree when focus moves.
  const focusRow = (nodeId: string): void => {
    const row = treeRef.current?.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(nodeId)}"]`);
    row?.focus();
  };

  /**
   * A click: select the node, and show what it is — a document in the editor, a container on the corkboard. A dialogue
   * container is a document-like node with its own view in the editor (media/README.md), so it shows there too.
   */
  const choose = (nodeId: string): void => {
    selectNode(session, nodeId);
    const node = nodeById(state, nodeId);
    onShowCenter(node?.type === 'document' || node?.type === 'dialogue' ? 'editor' : 'corkboard');
  };

  /**
   * Create a node and put its title in rename mode, so the writer can type the name at
   * once. A named create (the empty state's "Chapter 1") skips the rename, because the
   * name is already the one it wants.
   */
  const create = (parentId: string, type: 'folder' | 'document', named?: string): void => {
    const title = named ?? defaultTitleOf('document', session.state.manifest.project.language);
    const id = newNode(session, report, parentId, type, title);
    if (id === undefined) return;
    choose(id);
    if (named === undefined) onRename(id);
  };

  /** A media node (screenplay, dialogue and storyboard; media-track.md): the bus checks the kind and the parent, and the new node is renamed like any other. */
  const createMedia = (parentId: string, spec: MediaCreateSpec): void => {
    const id = createdId(createFromSpec(session, parentId, spec), report);
    if (id === undefined) return;
    choose(id);
    onRename(id);
  };

  const commitRename = (nodeId: string, text: string): void => {
    onRename(null);
    commitTitle(session, report, nodeId, text);
  };

  /** A keyboard or menu move, with the moved row kept in focus. */
  const keyboardMove = (nodeId: string, step: KeyboardStep): void => {
    if (!moveByKey(session, report, nodeId, step)) return;
    // The row is re-rendered in its new place after this handler returns, so the focus moves once it is there. The row is
    // found in the document rather than through the tree's ref, which a menu item built during render must not read.
    setTimeout(() => {
      document.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(nodeId)}"]`)?.focus();
    }, 0);
  };

  // Keyboard inside the tree (ui-modules §2.5). Chords belong to the shell.
  const onKeyDown = useBinderKeys({ rows, selected, session, focusRow, onRename, onAskDelete, keyboardMove });

  // Pickers and the context menu

  const pickerItems = (open: Picker): MenuItem[] => {
    const node = nodeById(state, open.nodeId);
    if (!node) return [];
    const { statuses, labels } = state.manifest.vocabulary;
    if (open.kind === 'status') return vocabularyItems('status', statuses, node.status, (id) => succeeded(setStatus(session, node.id, id), report), true);
    if (open.kind === 'label') return vocabularyItems('label', labels, node.label, (id) => succeeded(setLabel(session, node.id, id), report));
    return contextItems(node, {
      session,
      state,
      create,
      createMedia,
      choose,
      keyboardMove,
      onRename,
      onAskDelete,
      onShowCenter,
      onOpened,
      onFocusSynopsis,
    });
  };

  const openPicker = (event: ReactMouseEvent<HTMLElement>, kind: Picker['kind'], nodeId: string): void => {
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    setPicker({ kind, nodeId, anchor: { x: rect.left, y: rect.bottom + 4 } });
  };

  /**
   * The row's Actions button, shown in the narrow layout: a touch screen has no right click, and a long press opens no menu on every
   * browser. It opens the row's own menu under the button.
   */
  const actionsAt = (event: ReactMouseEvent<HTMLElement>, nodeId: string): void => {
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    session.dispatch('view.setSelection', { nodeIds: [nodeId] });
    setPicker({ kind: 'context', nodeId, anchor: { x: Math.max(8, rect.right - 220), y: rect.bottom + 4 } });
  };

  const contextMenuAt = (event: ReactMouseEvent<HTMLElement>, nodeId: string): void => {
    event.preventDefault();
    event.stopPropagation();
    session.dispatch('view.setSelection', { nodeIds: [nodeId] });
    setPicker({ kind: 'context', nodeId, anchor: { x: event.clientX, y: event.clientY } });
  };

  const agentRules = session.agentRules();
  const agentAccessOf = (nodeId: string): 'read-only' | 'none' | null => {
    const access = accessOf(agentRules, nodeId);
    return access === 'full' ? null : access;
  };
  const parentForNew = newItemParent(state, selected);
  const parentForNewFolder = newFolderParent(state, selected);
  // Roving focus (ui-modules §2.5): one row is in the tab order, the selected one when it is showing, and
  // otherwise the first. Without that, a load with nothing selected leaves no row for Tab to reach.
  const tabStopId = rows.some((row) => row.node.id === selected) ? selected : (rows[0]?.node.id ?? null);
  const manuscriptEmpty = childrenOf(state, 'manuscript').length === 0;
  const researchEmpty = childrenOf(state, 'research').length === 0;
  const openPickerNode = picker ? nodeById(state, picker.nodeId) : undefined;
  // A refused drag says why, in words, beside the tree: the cursor alone is not enough.
  const refusalNote = hover?.refusal ? dropRefusalText(hover.refusal) : null;

  return (
    <div className="binder">
      <div className="binder-toolbar" role="toolbar" aria-label={t`Binder actions`}>
        <button type="button" className="button" onClick={() => create(parentForNew, 'document')} aria-keyshortcuts="Control+N">
          <Trans>New document</Trans>
        </button>
        {onNew === undefined ? null : (
          <button
            type="button"
            className="button binder-new-more"
            aria-label={t`More things to make`}
            title={t`More things to make`}
            aria-haspopup="menu"
            aria-expanded={newMenu !== null}
            data-testid="binder-new-more"
            onClick={(event) => {
              const box = event.currentTarget.getBoundingClientRect();
              setNewMenu({ x: box.left, y: box.bottom });
            }}
          >
            ▾
          </button>
        )}
        <button type="button" className="button" onClick={() => create(parentForNewFolder, 'folder')}>
          <Trans>New folder</Trans>
        </button>
      </div>
      <ScriptImportActions session={session}>
        <ManuscriptImportActions />
      </ScriptImportActions>
      <BinderFilterBar session={session} />
      {filtered !== null && filtered.matchCount === 0 ? <FilterEmpty onClearFilter={() => furniture.clearFilter()} /> : null}

      <div
        ref={treeRef}
        role="tree"
        aria-label={t`Binder`}
        className="binder-tree"
        onKeyDown={onKeyDown}
        onDragLeave={drag.leave}
        onDrop={onTreeDrop}
      >
        {rows.map((row) => {
          const isSelected = row.node.id === selected;
          const isRenaming = renaming === row.node.id;
          const rowHover = hover?.nodeId === row.node.id ? hover : null;
          return (
            <BinderRowView
              key={row.node.id}
              row={row}
              state={state}
              selected={isSelected}
              focusable={row.node.id === tabStopId}
              renaming={isRenaming}
              hover={rowHover}
              onSelect={() => {
                choose(row.node.id);
                if (row.node.type === 'document' || row.node.type === 'dialogue') onOpened?.();
              }}
              onToggle={() => setExpanded(session, row.node.id, row.kind === 'node' ? !row.expanded : true)}
              onRenameStart={() => onRename(row.node.id)}
              onRenameCommit={(text) => commitRename(row.node.id, text)}
              onRenameCancel={() => onRename(null)}
              onStatusPicker={(event) => openPicker(event, 'status', row.node.id)}
              onLabelPicker={(event) => openPicker(event, 'label', row.node.id)}
              onContextMenu={(event) => contextMenuAt(event, row.node.id)}
              onActions={narrow ? (event) => actionsAt(event, row.node.id) : undefined}
              agentAccess={agentAccessOf(row.node.id)}
              onDragStart={(event) => {
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', row.node.id);
                drag.start(row.node.id);
              }}
              onDragEnd={drag.end}
              onDragOver={(event) => onDragOver(event, row.node)}
              onDrop={(event) => onDrop(event, row.node)}
            />
          );
        })}
      </div>

      <p className="drop-note" role="status" aria-live="polite">
        {refusalNote ?? ''}
      </p>

      {manuscriptEmpty ? (
        <ManuscriptEmpty onCreateChapter={() => create('manuscript', 'folder', 'Chapter 1')} onAgentIntent={onAgentIntent} />
      ) : null}

      {researchEmpty ? (
        <ResearchEmpty onCreateNote={() => create('research', 'document')} />
      ) : null}

      {newMenu !== null && onNew !== undefined ? (
        <Menu
          label={t`New`}
          anchor={newMenu}
          items={newGroups(newOrder).flatMap((group, at) =>
            group.entries.map((entry, index) => ({
              key: entry.testId,
              label: entry.label,
              onSelect: () => onNew(entry.kind),
              ...(at > 0 && index === 0 ? { separatorBefore: true } : {}),
            })),
          )}
          onClose={() => setNewMenu(null)}
        />
      ) : null}
      {picker && openPickerNode ? (
        <Menu
          label={
            picker.kind === 'status' ? t`Status` : picker.kind === 'label' ? t`Label` : t`Actions for ${{ title: isolate(openPickerNode.title) }}`
          }
          anchor={picker.anchor}
          items={pickerItems(picker)}
          onClose={() => setPicker(null)}
        />
      ) : null}
    </div>
  );
}
