/**
 * The binder — ui-modules §2. A flat tree (ARIA `tree` with `aria-level` on each row)
 * over the two fixed sections, their folders and their documents. Folders nest: a part
 * is a folder that holds chapters (Part → Chapter → Scene, project-format §2), and its
 * row says "Part" in words, so the structure is read out as well as indented.
 *
 * Every change it makes is one dispatch (see `actions.ts`). What it owns is only what
 * the spec says it owns: the expansion overrides and selection (both bus view state),
 * and which row is being renamed, dragged or hovered (ephemeral UI state).
 */

import { plural, t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import {
  useRef,
  useState,
  useSyncExternalStore,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  lazy,
  Suspense,
} from 'react';
import { defaultTitleOf, isolate } from '@caotang/i18n';
import { isStructuralFolder, type ProjectState, type TreeNode } from '@caotang/store';

import {
  SECTION_IDS,
  childrenOf,
  dropRefusalText,
  isContainer,
  isMovable,
  newDocumentRefusalText,
  newFolderParent,
  newItemParent,
  nodeById,
  planDrop,
  planKeyboardMove,
  type KeyboardStep,
  resolveZone,
  synopsisPreview,
  visibleRows,
  wordCountOf,
  type BinderRow,
  type DropPlan,
  type DropRefusal,
  type DropZone,
} from '../app/binder-model.js';
import { accessibleText } from '../i18n/accessible-text.js';
import { uiIsRtl } from '../i18n/direction.js';
import { EMPTY_STATE_INTENTS } from '../app/empty-intents.js';
import { filterResultFor, furnitureFor } from '../app/furniture-store.js';
import { keyFacts, resolveKey } from '../app/keymap.js';
import { isImeEnter } from '../app/ime.js';
import type { ProjectSession } from '../app/session.js';
import { BinderFilterBar } from './BinderFilters.js';
import { accessLabel, accessMarker, accessOf, effectiveAccess } from '../app/agent-rules-model.js';
import { mediaCreateItems, type MediaCreateSpec } from '../media/create-menu.js';
import { newGroups, type NewKind } from '../app/new-menu.js';
import { openDialog } from './dialog-requests.js';
import { useNarrow } from './narrow.js';
import { EmptyState, InlineText, Menu, useReport, useSession, wordsLabel, type MenuAnchor, type MenuItem } from './shared.js';
import { PanelGlyph as Icon } from './panel-glyph.js';
import { ScriptImportActions } from './ScriptImport.js';
import {
  createNode,
  createdNodeId,
  explain,
  liveSelection,
  moveNode,
  renameNode,
  selectNode,
  setExpanded,
  setLabel,
  setStatus,
} from './actions.js';

// The manuscript import buttons and their handlers are a lazy chunk: nothing in them is needed until the writer opens Import….
const ManuscriptImportActions = lazy(() => import('./ManuscriptImport.js').then((module) => ({ default: module.ManuscriptImportActions })));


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

interface Hover {
  readonly nodeId: string;
  readonly zone: DropZone;
  readonly refusal: DropRefusal | null;
}

/** A drop plan the pre-checks accepted: the only shape a move may be dispatched from. */
type AcceptedDrop = Extract<DropPlan, { readonly ok: true }>;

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
  const [dragging, setDragging] = useState<string | null>(null);
  const [hover, setHover] = useState<Hover | null>(null);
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
    const refused = type === 'document' ? newDocumentRefusalText(parentId) : undefined;
    if (refused !== undefined) {
      report({ text: refused, tone: 'error' });
      return;
    }
    const outcome = createNode(session, parentId, type, title);
    const id = createdNodeId(outcome);
    if (!outcome.ok) {
      report({ text: explain(outcome.error), tone: 'error' });
      return;
    }
    if (id === undefined) return;
    choose(id);
    if (named === undefined) onRename(id);
  };

  /** A media node (screenplay, dialogue and storyboard; media-track.md): the bus checks the kind and the parent, and the new node is renamed like any other. */
  const createMedia = (parentId: string, spec: MediaCreateSpec): void => {
    // A comic book is made with its first page, so the page view has something to show (comics.md §3.2).
    const outcome =
      spec.kind === 'comic'
        ? session.dispatch('comic.createBook', { parentId, title: spec.title, pages: 1 })
        : session.dispatch('binder.create', {
            parentId,
            type: spec.type,
            title: spec.title,
            ...(spec.kind === undefined ? {} : { kind: spec.kind }),
          });
    if (!outcome.ok) {
      report({ text: explain(outcome.error), tone: 'error' });
      return;
    }
    const id = createdNodeId(outcome);
    if (id === undefined) return;
    choose(id);
    onRename(id);
  };

  const commitRename = (nodeId: string, text: string): void => {
    onRename(null);
    const node = nodeById(state, nodeId);
    // An empty or unchanged title is not a rename, and the command would refuse the empty one.
    if (!node || text.length === 0 || text === node.title) return;
    const outcome = renameNode(session, nodeId, text);
    if (!outcome.ok) report({ text: explain(outcome.error), tone: 'error' });
  };

  /* ------------------------------------------------------------------ *
   * Drag and drop
   * ------------------------------------------------------------------ */

  const dropAt = (event: DragEvent<HTMLElement>, node: TreeNode): { zone: DropZone; plan: DropPlan } | null => {
    if (dragging === null) return null;
    const rect = event.currentTarget.getBoundingClientRect();
    const fraction = rect.height === 0 ? 0.5 : (event.clientY - rect.top) / rect.height;
    const zone = resolveZone(node, fraction);
    return { zone, plan: planDrop(state, dragging, { nodeId: node.id, zone }) };
  };

  const onDragOver = (event: DragEvent<HTMLElement>, node: TreeNode): void => {
    const hit = dropAt(event, node);
    if (!hit) return;
    // Only a valid target takes the drop. An invalid one gets no `preventDefault`, so the
    // browser shows its no-drop cursor, which is the whole refusal (ui-modules §2.3).
    if (hit.plan.ok) {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
    }
    const next: Hover = {
      nodeId: node.id,
      zone: hit.zone,
      refusal: hit.plan.ok ? null : hit.plan.reason,
    };
    setHover((previous) => (sameHover(previous, next) ? previous : next));
  };

  /**
   * Puts one drop plan through the bus and leaves the moved node selected, so the next keystroke acts on what was dragged.
   * The row's own drop and the tree's recovery of a drop the browser hands to the ancestor above the row both come here, so
   * a move is dispatched exactly once.
   */
  const applyDrop = (moving: string, plan: AcceptedDrop, event: DragEvent<HTMLElement>): void => {
    event.preventDefault();
    const outcome = moveNode(session, moving, plan);
    if (!outcome.ok) {
      report({ text: explain(outcome.error), tone: 'error' });
      return;
    }
    session.dispatch('view.setSelection', { nodeIds: [moving] });
  };

  const onDrop = (event: DragEvent<HTMLElement>, node: TreeNode): void => {
    const hit = dropAt(event, node);
    const moving = dragging;
    setHover(null);
    setDragging(null);
    if (!hit || moving === null || !hit.plan.ok) return;
    applyDrop(moving, hit.plan, event);
  };

  /**
   * A drop the browser delivers to the tree rather than to the row whose `dragover` it accepted: Firefox retargets a native
   * release that way, and the row's own handler then never runs (#655). The accepted target is the row the last `dragover`
   * chose, and its plan is worked out again against the state as it is now, so a row that was refused, moved or deleted since
   * the pointer left it cannot be used for a move nobody asked for.
   */
  const onTreeDrop = (event: DragEvent<HTMLDivElement>): void => {
    // A drop a row received has already answered for it, and it bubbles here afterwards.
    if (event.target instanceof Element && event.target.closest('.row') !== null) return;
    const accepted = hover;
    const moving = dragging;
    setHover(null);
    setDragging(null);
    if (accepted === null || accepted.refusal !== null || moving === null) return;
    const plan = planDrop(state, moving, { nodeId: accepted.nodeId, zone: accepted.zone });
    if (!plan.ok) return;
    applyDrop(moving, plan, event);
  };

  /* ------------------------------------------------------------------ *
   * Keyboard inside the tree (ui-modules §2.5). Chords belong to the shell.
   * ------------------------------------------------------------------ */

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.target instanceof HTMLInputElement) return; // a rename field owns its keys
    if (event.ctrlKey || event.metaKey) return;
    const action = resolveKey(
      { ...keyFacts(event), ctrl: false, meta: false, composing: isImeEnter(event) },
      { inTextField: false, inBinder: true, rtl: uiIsRtl() },
    );
    // Escape means nothing to the tree itself: it is left to the panel around it (the narrow drawer, Modern's sidebar), which closes.
    if (action === null || action === 'escape') return;
    const index = rows.findIndex((row) => row.node.id === selected);
    const current = index === -1 ? undefined : rows[index];
    event.preventDefault();

    const step = (delta: number): void => {
      const next = rows[index + delta];
      if (index === -1) {
        const first = rows[0];
        if (first) {
          session.dispatch('view.setSelection', { nodeIds: [first.node.id] });
          focusRow(first.node.id);
        }
        return;
      }
      if (!next) return;
      session.dispatch('view.setSelection', { nodeIds: [next.node.id] });
      focusRow(next.node.id);
    };

    switch (action) {
      case 'move-down':
        step(1);
        return;
      case 'move-up':
        step(-1);
        return;
      case 'move-left': {
        if (!current) return;
        if (current.kind === 'node' && current.container && current.expanded) {
          setExpanded(session, current.node.id, false);
          return;
        }
        const parent = current.node.parentId === null ? undefined : nodeById(state, current.node.parentId);
        if (parent && parent.type !== 'root') {
          session.dispatch('view.setSelection', { nodeIds: [parent.id] });
          focusRow(parent.id);
        }
        return;
      }
      case 'move-right': {
        if (!current || current.kind !== 'node' || !current.container) return;
        if (!current.expanded) {
          setExpanded(session, current.node.id, true);
          return;
        }
        const first = childrenOf(state, current.node.id)[0];
        if (first) {
          session.dispatch('view.setSelection', { nodeIds: [first.id] });
          focusRow(first.id);
        }
        return;
      }
      case 'rename':
        if (current && isMovable(current.node)) onRename(current.node.id);
        return;
      case 'delete':
        if (current && isMovable(current.node)) onAskDelete(current.node.id);
        return;
      case 'reorder-up':
        if (current) keyboardMove(current.node.id, 'up');
        return;
      case 'reorder-down':
        if (current) keyboardMove(current.node.id, 'down');
        return;
      case 'reparent-out':
        if (current) keyboardMove(current.node.id, 'out');
        return;
      case 'reparent-in':
        if (current) keyboardMove(current.node.id, 'in');
        return;
      default:
        return;
    }
  };

  /**
   * A keyboard or menu move (ui-modules §2.5): the same plan a drop makes, dispatched as `binder.move`, with the moved row
   * kept in focus. A move with nowhere to go says why in the status line, and changes nothing.
   */
  const keyboardMove = (nodeId: string, step: KeyboardStep): void => {
    const plan = planKeyboardMove(state, nodeId, step);
    if (!plan.ok) {
      report({ text: dropRefusalText(plan.reason), tone: 'info' });
      return;
    }
    const outcome = session.dispatch('binder.move', { nodeId, newParentId: plan.newParentId, index: plan.index });
    if (!outcome.ok) {
      report({ text: explain(outcome.error), tone: 'error' });
      return;
    }
    // The row is re-rendered in its new place after this handler returns, so the focus moves once it is there. The row is
    // found in the document rather than through the tree's ref, which a menu item built during render must not read.
    setTimeout(() => {
      document.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(nodeId)}"]`)?.focus();
    }, 0);
  };

  /* ------------------------------------------------------------------ *
   * Pickers and the context menu
   * ------------------------------------------------------------------ */

  const pickerItems = (open: Picker): MenuItem[] => {
    const node = nodeById(state, open.nodeId);
    if (!node) return [];
    if (open.kind === 'status') {
      return [
        ...state.manifest.vocabulary.statuses.map((status) => ({
          key: `status-${status.id}`,
          label: status.name,
          checked: node.status === status.id,
          onSelect: () => apply(setStatus(session, node.id, status.id)),
        })),
        {
          key: 'status-none',
          label: t`No status`,
          checked: node.status === null,
          separatorBefore: true,
          onSelect: () => apply(setStatus(session, node.id, null)),
        },
        // "+ Add" opens the vocabulary editor (ui-modules §2.2).
        { key: 'status-add', label: t`+ Add status…`, separatorBefore: true, onSelect: () => openDialog({ kind: 'vocabulary', term: 'status' }) },
      ];
    }
    if (open.kind === 'label') {
      const labels = state.manifest.vocabulary.labels;
      // "+ Add" opens the vocabulary editor (ui-modules §2.2). With no label yet, it is the only entry.
      const addLabel: MenuItem = {
        key: 'label-add',
        label: t`+ Add label…`,
        separatorBefore: labels.length > 0,
        onSelect: () => openDialog({ kind: 'vocabulary', term: 'label' }),
      };
      if (labels.length === 0) return [addLabel];
      return [
        ...labels.map((label) => ({
          key: `label-${label.id}`,
          label: label.name,
          checked: node.label === label.id,
          onSelect: () => apply(setLabel(session, node.id, label.id)),
        })),
        {
          key: 'label-none',
          label: t`No label`,
          checked: node.label === null,
          separatorBefore: true,
          onSelect: () => apply(setLabel(session, node.id, null)),
        },
        addLabel,
      ];
    }
    return contextItems(node);
  };

  const apply = (outcome: ReturnType<typeof setStatus>): void => {
    if (!outcome.ok) report({ text: explain(outcome.error), tone: 'error' });
  };

  const contextItems = (node: TreeNode): MenuItem[] => {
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

  /* ------------------------------------------------------------------ *
   * Rendering
   * ------------------------------------------------------------------ */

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
        <Suspense fallback={null}>
          <ManuscriptImportActions />
        </Suspense>
      </ScriptImportActions>
      <BinderFilterBar session={session} />
      {filtered !== null && filtered.matchCount === 0 ? (
        <EmptyState
          title={t`No scenes match`}
          glyph={<Icon name="search" label={t`No matches`} />}
          actions={
            <button type="button" className="button is-quiet" onClick={() => furniture.clearFilter()}>
              <Trans>Clear filter</Trans>
            </button>
          }
        >
          <Trans>Nothing in the binder matches this filter. Clear it to see the whole binder.</Trans>
        </EmptyState>
      ) : null}

      <div
        ref={treeRef}
        role="tree"
        aria-label={t`Binder`}
        className="binder-tree"
        onKeyDown={onKeyDown}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setHover(null);
        }}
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
                setDragging(row.node.id);
              }}
              onDragEnd={() => {
                setDragging(null);
                setHover(null);
              }}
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
        <EmptyState
          title={t`The manuscript is empty`}
          glyph={<Icon name="manuscript" label={t`Empty manuscript`} />}
          actions={
            <>
              <button type="button" className="button is-primary" onClick={() => create('manuscript', 'folder', 'Chapter 1')}>
                <Trans>Create Chapter 1</Trans>
              </button>
              <button type="button" className="button" onClick={() => onAgentIntent(EMPTY_STATE_INTENTS.restructure)}>
                <Trans>Let the agent structure it</Trans>
              </button>
            </>
          }
        >
          <Trans>Chapters hold scenes. Start with one, then add scenes to it from the corkboard or here.</Trans>
        </EmptyState>
      ) : null}

      {researchEmpty ? (
        <EmptyState
          title={t`Research is empty`}
          glyph={<Icon name="codex" label={t`Empty research`} />}
          actions={
            <button type="button" className="button" onClick={() => create('research', 'document')}>
              <Trans>New research note</Trans>
            </button>
          }
        >
          <Trans>Research holds notes that stay out of the manuscript. Start with one note, written first.</Trans>
        </EmptyState>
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

function sameHover(a: Hover | null, b: Hover): boolean {
  return a !== null && a.nodeId === b.nodeId && a.zone === b.zone && a.refusal === b.refusal;
}

/** "1 item" or "3 items" — the count a folder or section shows beside its name. */
function itemsLabel(count: number): string {
  return plural(count, { one: '# item', other: '# items' });
}

interface RowViewProps {
  readonly row: BinderRow;
  readonly state: ProjectState;
  readonly selected: boolean;
  /** The row that is in the tab order (see `tabStopId` in `Binder`). */
  readonly focusable: boolean;
  readonly renaming: boolean;
  readonly hover: Hover | null;
  readonly onSelect: () => void;
  readonly onToggle: () => void;
  readonly onRenameStart: () => void;
  readonly onRenameCommit: (text: string) => void;
  readonly onRenameCancel: () => void;
  readonly onStatusPicker: (event: ReactMouseEvent<HTMLElement>) => void;
  readonly onLabelPicker: (event: ReactMouseEvent<HTMLElement>) => void;
  readonly onContextMenu: (event: ReactMouseEvent<HTMLElement>) => void;
  /** Opens the row's menu from a button, where the narrow layout has no right click. Absent on a wide window. */
  readonly onActions?: (event: ReactMouseEvent<HTMLElement>) => void;
  /** How far the agent may go here, when a rule limits it. */
  readonly agentAccess: 'read-only' | 'none' | null;
  readonly onDragStart: (event: DragEvent<HTMLElement>) => void;
  readonly onDragEnd: () => void;
  readonly onDragOver: (event: DragEvent<HTMLElement>) => void;
  readonly onDrop: (event: DragEvent<HTMLElement>) => void;
}

/**
 * One row. A section is a header (no chevron, not draggable, not renameable). A node
 * row carries its status chip, label chip, word count, and the synopsis tooltip.
 */
function BinderRowView(props: RowViewProps): ReactNode {
  useLingui();
  const { row, state, selected, renaming, hover } = props;
  const node = row.node;
  const vocabStatus = node.status === null ? undefined : state.manifest.vocabulary.statuses.find((s) => s.id === node.status);
  const vocabLabel = node.label === null ? undefined : state.manifest.vocabulary.labels.find((l) => l.id === node.label);
  const tooltip = synopsisPreview(node.synopsis);
  const statusName = vocabStatus?.name ?? (node.status === null ? t`none` : node.status);
  const labelName = vocabLabel?.name ?? node.label ?? '';
  const dropClass = hover ? ` is-drop-${hover.zone}${hover.refusal ? ' is-refused' : ''}` : '';
  // Writer content reads in the project's direction, independent of the UI (i18n.md §5.4).
  const contentLang = state.manifest.project.language;
  const content = { lang: contentLang, dir: 'auto' as const };

  if (row.kind === 'section') {
    const title = node.id === 'manuscript' ? t`Manuscript` : t`Research`;
    return (
      <div
        role="treeitem"
        aria-level={1}
        aria-expanded={true}
        aria-selected={selected}
        aria-label={title}
        tabIndex={props.focusable ? 0 : -1}
        className={`row is-section${selected ? ' is-selected' : ''}${dropClass}`}
        data-node-id={node.id}
        onClick={props.onSelect}
        onContextMenu={props.onContextMenu}
        onDragOver={props.onDragOver}
        onDrop={props.onDrop}
      >
        <span className="row-title">
          {title}
        </span>
        <span className="row-meta">
          {props.agentAccess === null ? null : (
            <span className="row-agent" data-agent-access={props.agentAccess}>
              <span aria-hidden="true">{props.agentAccess === 'none' ? '◌' : '▭'}</span> {accessMarker(props.agentAccess)}
            </span>
          )}
          {itemsLabel(childrenOf(state, node.id).length)}
        </span>
        <RowActions title={title} onActions={props.onActions} />
      </div>
    );
  }

  const movable = isMovable(node);
  const container = row.container;
  const count = container ? childrenOf(state, node.id).length : 0;
  const indent = 8 + row.depth * 18;

  return (
    <div
      role="treeitem"
      aria-level={row.depth + 2}
      aria-expanded={container ? row.expanded : undefined}
      aria-selected={selected}
      tabIndex={props.focusable ? 0 : -1}
      draggable={movable && !renaming}
      title={tooltip}
      className={`row${selected ? ' is-selected' : ''}${dropClass}`}
      data-node-id={node.id}
      data-type={node.type}
      data-role={row.role}
      style={{ paddingInlineStart: `${indent}px` }}
      onClick={props.onSelect}
      onDoubleClick={(event) => {
        if (movable) {
          event.stopPropagation();
          props.onRenameStart();
        }
      }}
      onContextMenu={props.onContextMenu}
      onDragStart={props.onDragStart}
      onDragEnd={props.onDragEnd}
      onDragOver={props.onDragOver}
      onDrop={props.onDrop}
    >
      {container ? (
        <button
          type="button"
          tabIndex={-1}
          className="row-toggle"
          aria-label={accessibleText(row.expanded ? t`Collapse ${{ title: isolate(node.title) }}` : t`Expand ${{ title: isolate(node.title) }}`)}
          onClick={(event) => {
            event.stopPropagation();
            props.onToggle();
          }}
        >
          <span aria-hidden="true" className={row.expanded ? undefined : 'icon-mirror'}>{row.expanded ? '▾' : '▸'}</span>
        </button>
      ) : (
        <span className="row-toggle-gap" aria-hidden="true" />
      )}

      {renaming && movable ? (
        <InlineText
          initial={node.title}
          label={accessibleText(t`Rename ${{ title: isolate(node.title) }}`)}
          className="row-rename"
          onCommit={props.onRenameCommit}
          onCancel={props.onRenameCancel}
        />
      ) : (
        <span className="row-title" {...content}>
          {node.title}
        </span>
      )}

      <span className="row-meta">
        {/* Every node carries a status, folders included (ui-modules §2.1, §4.2). An unset one is a bare dot, so the row keeps its room for the title. */}
        <button
          type="button"
          tabIndex={-1}
          className={`chip chip-status${vocabStatus ? '' : ' is-bare'}`}
          aria-haspopup="menu"
          aria-label={accessibleText(t`Status of ${{ title: isolate(node.title) }}: ${{ status: isolate(statusName) }}. Change status`)}
          title={vocabStatus?.name ?? (node.status === null ? t`No status` : t`Unknown status`)}
          onClick={props.onStatusPicker}
        >
          <span className="chip-dot" style={{ background: vocabStatus?.color ?? 'var(--dot-empty)' }} aria-hidden="true" />
          {vocabStatus ? vocabStatus.name : node.status === null ? null : t`Unknown status`}
        </button>
        {node.label !== null ? (
          <button
            type="button"
            tabIndex={-1}
            className="chip chip-label"
            aria-haspopup="menu"
            aria-label={accessibleText(t`Label of ${{ title: isolate(node.title) }}: ${{ label: isolate(labelName) }}. Change label`)}
            onClick={props.onLabelPicker}
          >
            {vocabLabel?.name ?? t`Unknown label`}
          </button>
        ) : null}
        {props.agentAccess === null ? null : (
          <span className="row-agent" data-agent-access={props.agentAccess}>
            <span aria-hidden="true">{props.agentAccess === 'none' ? '◌' : '▭'}</span> {accessMarker(props.agentAccess)}
          </span>
        )}
        {/* A part's role is in words, inside the row's name, so a screen reader hears "Part One, Part" and not only its level. */}
        {row.role === 'part' ? <span className="row-role"><Trans>Part</Trans></span> : null}
        {node.excludeFromCompile === true ? <span className="row-role"><Trans>Excluded from compile</Trans></span> : null}
        {node.type === 'document' ? <span className="row-count">{wordsLabel(wordCountOf(state, node.id))}</span> : null}
        {container ? <span className="row-count">{itemsLabel(count)}</span> : null}
      </span>
      <RowActions title={node.title} onActions={props.onActions} />
    </div>
  );
}

/** The Actions button of a row in the narrow layout. It is not a tab stop: the row's own menu key opens the same menu. */
function RowActions({ title, onActions }: { title: string; onActions: ((event: ReactMouseEvent<HTMLElement>) => void) | undefined }): ReactNode {
  useLingui();
  if (onActions === undefined) return null;
  return (
    <button type="button" tabIndex={-1} className="row-actions" aria-haspopup="menu" aria-label={t`Actions for ${title}`} onClick={onActions}>
      <span aria-hidden="true">⋯</span>
    </button>
  );
}
