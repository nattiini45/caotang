/**
 * The corkboard — ui-modules §3. The children of one container, as cards in sibling
 * order. It has no commands of its own: every gesture here is a binder command
 * (`binder.move`, `binder.create`, `binder.rename`, `binder.setSynopsis`), and the
 * only things it owns are the scope it shows and the card size, both view state.
 */

import { useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { accessibleText } from '../i18n/accessible-text.js';
import { inlineKey, uiIsRtl } from '../i18n/direction.js';
import type { TreeNode } from '@caotang/store';
import { cardAssetOf, linksOf } from '@caotang/pictures';

import {
  childrenOf,
  dropRefusalText,
  isMovable,
  isPart,
  planKeyboardMove,
  wordCountOf,
  type DropRefusal,
  type DropZone,
  type KeyboardStep,
} from '../app/binder-model.js';
import { keyFacts, resolveKey } from '../app/keymap.js';
import { isImeEnter } from '../app/ime.js';
import {
  cardsOf,
  planCardDrop,
  resolveScope,
  scopePath,
  zoneForCard,
  type ZoomLevel,
} from '../app/corkboard-model.js';
import type { ProjectSession } from '../app/session.js';
import { altOf, dragKindOf, PICTURE_DRAG_TYPE } from '../media/picture-board-model.js';
import { placePicture, removePlacement } from '../media/picture-actions.js';
import { usePictureImage, usePictureImporter } from '../media/picture-hooks.js';
import '../media/pictures.css';
import { LazyBoundary, lazyView } from './lazy-view.js';
import { SynopsisField } from './SynopsisField.js';
import { ZoomControl } from './ZoomControl.js';
import { createNode, createdNodeId, explain, moveNode, renameNode, selectNode } from './actions.js';
import {
  EmptyState,
  InlineText,
  Menu,
  formatCount,
  useReport,
  useSession,
  wordsLabel,
  type MenuAnchor,
  type MenuItem,
} from './shared.js';

/* lingui-set comment="Interpolated values: scope, title" */

export interface CorkboardProps {
  readonly session: ProjectSession;
  readonly zoom: ZoomLevel;
  readonly onZoom: (zoom: ZoomLevel) => void;
  readonly renaming: string | null;
  readonly onRename: (nodeId: string | null) => void;
  /**
   * Asks for a card's deletion through the binder's confirm (ui-modules §2.2). Delete on a card and its menu's Delete call it.
   * Required, so a board that is rendered without it fails the typecheck rather than silently ignoring Delete.
   */
  readonly onAskDelete: (nodeId: string) => void;
  /** The folder this board shows; without it the board follows the binder's choice. The windowed desktop's board windows (window-manager.md §5.10). */
  readonly folderId?: string;
}

interface Hover {
  readonly cardId: string;
  readonly zone: DropZone;
  readonly refusal: DropRefusal | null;
}

/** The card's picture picker, read when a card asks for one: the first paint draws cards, never the picker. */
const CardPictureDialog = lazyView(() => import('./CardPictureDialog.js').then((module) => ({ default: module.CardPictureDialog })));

export function Corkboard(props: CorkboardProps): ReactNode {
  const { session, zoom, onZoom, renaming, onRename, onAskDelete, folderId } = props;
  useSession(session);
  const report = useReport();
  const { state, view } = session;
  const scope = resolveScope(state, folderId ?? view.corkboardScope);
  const cards = cardsOf(state, scope);
  const [dragging, setDragging] = useState<string | null>(null);
  const [hover, setHover] = useState<Hover | null>(null);
  const [menuAt, setMenuAt] = useState<MenuAnchor | null>(null);
  /** The menu Shift+F10 opened on a card: its name, where it sits, and its items as they were when it opened (ui-modules §2.5). */
  const [cardMenu, setCardMenu] = useState<{
    readonly label: string;
    readonly anchor: MenuAnchor;
    readonly items: readonly MenuItem[];
  } | null>(null);
  const boardRef = useRef<HTMLOListElement>(null);
  const importer = usePictureImporter(session);
  /** The card a picture is being dragged over, and the card whose picture dialog is open. */
  const [pictureHover, setPictureHover] = useState<string | null>(null);
  const [pictureFor, setPictureFor] = useState<string | null>(null);
  /** The card that holds the roving focus, so one card at a time is in the tab order (ui-modules §0.4). */
  const [focusId, setFocusId] = useState<string | null>(null);
  const rovingId = cards.some((card) => card.id === focusId) ? focusId : (cards[0]?.id ?? null);

  // The manuscript's children are chapters (ui-modules §2.4), so a card made on the manuscript board is a chapter. A scene
  // made there would sit directly under the manuscript, with no chapter for it to belong to. A part's board shows its chapters
  // (project-format §2), so a card made there is a chapter too.
  const create = (): void => {
    const outcome = createNode(session, scope.id, scope.id === 'manuscript' || isPart(state, scope.id) ? 'folder' : 'document');
    const id = createdNodeId(outcome);
    if (!outcome.ok) {
      report({ text: explain(outcome.error), tone: 'error' });
      return;
    }
    if (id !== undefined) {
      selectNode(session, id);
      onRename(id);
    }
  };

  const commitRename = (node: TreeNode, text: string): void => {
    onRename(null);
    if (text.length === 0 || text === node.title) return;
    const outcome = renameNode(session, node.id, text);
    if (!outcome.ok) report({ text: explain(outcome.error), tone: 'error' });
  };

  /**
   * Alt+arrow on a card moves it among its siblings, by the same plan the binder's keys make (ui-modules §3.2). The card keeps
   * focus, so a second press moves it again.
   */
  const keyboardReorder = (nodeId: string, step: KeyboardStep): void => {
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
    setTimeout(() => focusCard(nodeId), 0);
  };

  /** Makes a picture the card picture of a binder item: one `asset.link`, which also demotes the earlier card picture. */
  const setCardPicture = (nodeId: string, assetId: string): boolean => {
    if (cardAssetOf(state.manifest.assetLinks ?? [], nodeId) === assetId) return true;
    return placePicture(session, report, assetId, { kind: 'node', nodeId }, true);
  };

  /** Pictures dropped from the desktop are imported onto the card, and the first becomes its card picture. */
  const importForCard = async (nodeId: string, files: readonly File[]): Promise<void> => {
    const done = await importer.importFiles(files, { links: [{ kind: 'node', nodeId }] });
    const first = done.status === 'imported' ? done.assetIds[0] : undefined;
    if (first !== undefined) setCardPicture(nodeId, first);
  };

  const dropPicture = (event: DragEvent<HTMLElement>, nodeId: string): void => {
    const assetId = event.dataTransfer.getData(PICTURE_DRAG_TYPE);
    if (assetId !== '') {
      setCardPicture(nodeId, assetId);
      return;
    }
    const files = Array.from(event.dataTransfer.files);
    if (files.length > 0) void importForCard(nodeId, files);
  };

  const focusCard = (nodeId: string): void => {
    const card = boardRef.current?.querySelector<HTMLElement>(`article[data-node-id="${CSS.escape(nodeId)}"]`);
    card?.focus();
  };

  /**
   * The card's menu, as the binder's row menu offers it for the same node (ui-modules §2.5): rename, the moves, and delete through the
   * binder's confirm. Nothing is offered for a reserved root, which a card never is.
   */
  const cardMenuItems = (node: TreeNode): MenuItem[] => {
    if (!isMovable(node)) return [];
    const items: MenuItem[] = [
      { key: 'rename', label: t`Rename`, onSelect: () => onRename(node.id) },
      { key: 'card-picture', label: t`Card picture…`, onSelect: () => setPictureFor(node.id) },
      { key: 'move-up', label: t`Move up`, onSelect: () => keyboardReorder(node.id, 'up') },
      { key: 'move-down', label: t`Move down`, onSelect: () => keyboardReorder(node.id, 'down') },
    ];
    items.push({ key: 'delete', label: t`Delete…`, danger: true, separatorBefore: true, onSelect: () => onAskDelete(node.id) });
    return items;
  };

  /**
   * Keys on a focused card (ui-modules §2.5, §3.2). Only a key pressed on the card itself is the card's: a key typed in its synopsis or
   * its rename field belongs to that field. Arrows move the focus along the board, Alt+arrow reorders the card, Enter or Space selects
   * it, F2 renames it, Delete asks for its deletion through the binder's confirm, and Shift+F10 opens its menu.
   */
  const onCardKey = (event: KeyboardEvent<HTMLElement>, nodeId: string): void => {
    if (event.target !== event.currentTarget) return;
    const action = resolveKey(
      { ...keyFacts(event), composing: isImeEnter(event) },
      { inTextField: false, inBinder: false, inCorkboard: true, rtl: uiIsRtl() },
    );
    if (action === 'reorder-up' || action === 'reorder-down') {
      event.preventDefault();
      keyboardReorder(nodeId, action === 'reorder-up' ? 'up' : 'down');
      return;
    }
    const node = cards.find((card) => card.id === nodeId);
    if (action === 'select-card') {
      event.preventDefault();
      selectNode(session, nodeId);
      return;
    }
    if (action === 'rename' && node !== undefined && isMovable(node)) {
      event.preventDefault();
      onRename(nodeId);
      return;
    }
    if (action === 'delete' && node !== undefined && isMovable(node)) {
      event.preventDefault();
      onAskDelete(nodeId);
      return;
    }
    if (action === 'open-menu') {
      event.preventDefault();
      if (node === undefined) return;
      const items = cardMenuItems(node);
      if (items.length === 0) return;
      const rect = event.currentTarget.getBoundingClientRect();
      setCardMenu({ label: t`Actions for ${{ title: accessibleText(node.title) }}`, anchor: { x: rect.left + 24, y: rect.top + 24 }, items });
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const arrow = inlineKey(event.key);
    const step = arrow === 'ArrowLeft' || arrow === 'ArrowUp' ? -1 : arrow === 'ArrowRight' || arrow === 'ArrowDown' ? 1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const cardIds = cards.map((card) => card.id);
    const next = cardIds[cardIds.indexOf(nodeId) + step];
    if (next === undefined) return;
    setFocusId(next);
    focusCard(next);
  };

  /** The plan for a drag over a card (by horizontal half) or over the empty space (append). */
  const planFor = (
    event: DragEvent<HTMLElement>,
    target: { cardId: string } | 'board',
  ): { zone: DropZone; plan: ReturnType<typeof planCardDrop> } | null => {
    if (dragging === null) return null;
    if (target === 'board') {
      return { zone: 'into', plan: planCardDrop(state, dragging, { scopeId: scope.id }) };
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const fraction = rect.width === 0 ? 0.5 : (event.clientX - rect.left) / rect.width;
    const zone = zoneForCard(fraction);
    return { zone, plan: planCardDrop(state, dragging, { cardId: target.cardId, zone }) };
  };

  const onCardDragOver = (event: DragEvent<HTMLElement>, cardId: string): void => {
    // A picture (one dragged from the board, or files from the desktop) is the card's picture, not a card to reorder.
    const kind = dragging === null ? dragKindOf(event.dataTransfer.types) : null;
    if (kind !== null) {
      event.preventDefault();
      event.dataTransfer.dropEffect = kind === 'files' ? 'copy' : 'link';
      setPictureHover(cardId);
      return;
    }
    const hit = planFor(event, { cardId });
    if (!hit) return;
    if (hit.plan.ok) {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
    }
    const next: Hover = { cardId, zone: hit.zone, refusal: hit.plan.ok ? null : hit.plan.reason };
    setHover((previous) => (sameHover(previous, next) ? previous : next));
  };

  const onDropPlan = (event: DragEvent<HTMLElement>, target: { cardId: string } | 'board'): void => {
    if (dragging === null && target !== 'board' && dragKindOf(event.dataTransfer.types) !== null) {
      event.preventDefault();
      setPictureHover(null);
      dropPicture(event, target.cardId);
      return;
    }
    const hit = planFor(event, target);
    const moving = dragging;
    setHover(null);
    setDragging(null);
    if (!hit || moving === null || !hit.plan.ok) return;
    event.preventDefault();
    const outcome = moveNode(session, moving, hit.plan);
    if (!outcome.ok) {
      report({ text: explain(outcome.error), tone: 'error' });
      return;
    }
    session.dispatch('view.setSelection', { nodeIds: [moving] });
  };

  const path = scopePath(state, scope);
  const refusalNote = hover?.refusal ? dropRefusalText(hover.refusal) : null;
  return (
    <div
      className="corkboard"
      onContextMenu={(event) => {
        // The empty board's own menu (ui-modules §3.2): a card, a button or a field keeps its own.
        const target = event.target as HTMLElement;
        if (target.closest('.card, button, textarea, input')) return;
        event.preventDefault();
        setMenuAt({ x: event.clientX, y: event.clientY });
      }}
    >
      <header className="corkboard-head">
        <nav aria-label={t`Corkboard scope`}>
          <ol className="crumbs">
            {path.map((name, index) => (
              <li key={`${index}-${name}`}>{name}</li>
            ))}
          </ol>
        </nav>
        <div className="corkboard-controls">
          <ZoomControl zoom={zoom} onZoom={onZoom} />
          <button type="button" className="button is-primary" onClick={create}>
            <Trans>New card</Trans>
          </button>
        </div>
      </header>

      {cards.length === 0 ? (
        <EmptyState
          title={t`No cards yet`}
          actions={
            <button type="button" className="button is-primary" onClick={create}>
              <Trans>New card</Trans>
            </button>
          }
        >
          <Trans>
            Drag scenes in from the binder, or create one. Each card holds a scene’s synopsis, and the order here is the order in the
            manuscript.
          </Trans>
        </EmptyState>
      ) : (
        <ol
          ref={boardRef}
          className={`cards zoom-${zoom}`}
          aria-label={t`Cards in ${{ scope: accessibleText(scope.title) }}`}
          onDragOver={(event) => {
            // Empty space below the cards appends to the scope.
            if (event.target !== event.currentTarget) return;
            const hit = planFor(event, 'board');
            if (hit?.plan.ok) {
              event.preventDefault();
              event.dataTransfer.dropEffect = 'move';
            }
          }}
          onDrop={(event) => {
            if (event.target !== event.currentTarget) return;
            onDropPlan(event, 'board');
          }}
        >
          {cards.map((node) => {
            const cardHover = hover?.cardId === node.id ? hover : null;
            return (
              <li key={node.id} className="card-slot">
                <Card
                  session={session}
                  node={node}
                  zoom={zoom}
                  focusable={rovingId === node.id}
                  onFocusCard={() => setFocusId(node.id)}
                  onCardKey={(event) => onCardKey(event, node.id)}
                  selected={view.selection.includes(node.id)}
                  renaming={renaming === node.id && isMovable(node)}
                  dropZone={cardHover ? cardHover.zone : null}
                  dropRefused={cardHover !== null && cardHover.refusal !== null}
                  pictureDrop={pictureHover === node.id}
                  onPictureLeave={() => setPictureHover((now) => (now === node.id ? null : now))}
                  onRenameStart={() => onRename(node.id)}
                  onRenameCommit={(text) => commitRename(node, text)}
                  onRenameCancel={() => onRename(null)}
                  onGripStart={(event) => {
                    event.dataTransfer.effectAllowed = 'move';
                    event.dataTransfer.setData('text/plain', node.id);
                    const card = event.currentTarget.closest('.card');
                    if (card instanceof HTMLElement) event.dataTransfer.setDragImage(card, 16, 16);
                    setDragging(node.id);
                  }}
                  onGripEnd={() => {
                    setDragging(null);
                    setHover(null);
                  }}
                  onDragOver={(event) => onCardDragOver(event, node.id)}
                  onDrop={(event) => onDropPlan(event, { cardId: node.id })}
                />
              </li>
            );
          })}
        </ol>
      )}

      <p className="drop-note" role="status" aria-live="polite">
        {refusalNote ?? ''}
      </p>

      {menuAt ? (
        <Menu
          label={t`Cards in ${{ scope: accessibleText(scope.title) }}`}
          anchor={menuAt}
          items={[{ key: 'new-card', label: t`New card`, onSelect: create }]}
          onClose={() => setMenuAt(null)}
        />
      ) : null}
      {cardMenu !== null ? (
        <Menu label={cardMenu.label} anchor={cardMenu.anchor} items={cardMenu.items} onClose={() => setCardMenu(null)} />
      ) : null}
      {pictureFor !== null ? (
        <LazyBoundary label={t`the picture picker`} variant="toast" onDismiss={() => setPictureFor(null)}>
          <CardPictureDialog
            session={session}
            nodeId={pictureFor}
            title={cards.find((card) => card.id === pictureFor)?.title ?? ''}
            currentAssetId={cardAssetOf(state.manifest.assetLinks ?? [], pictureFor)}
            busy={importer.busy}
            onUse={(assetId) => {
              if (setCardPicture(pictureFor, assetId)) setPictureFor(null);
            }}
            onChooseFiles={(files) => {
              const nodeId = pictureFor;
              setPictureFor(null);
              void importForCard(nodeId, files);
            }}
            onTakeOff={() => {
              const link = linksOf(state.manifest.assetLinks ?? [], { kind: 'node', nodeId: pictureFor }).find((candidate) => candidate.role === 'card');
              if (link !== undefined && removePlacement(session, report, link.id)) setPictureFor(null);
            }}
            onClose={() => {
              const nodeId = pictureFor;
              setPictureFor(null);
              requestAnimationFrame(() => focusCard(nodeId));
            }}
          />
        </LazyBoundary>
      ) : null}
      {importer.dialog}
    </div>
  );
}

/** The picture a binder item's card carries (M and L). Read lazily, and released with the card. */
function CardPicture({ session, nodeId }: { readonly session: ProjectSession; readonly nodeId: string }): ReactNode {
  const manifest = session.state.manifest;
  const assetId = cardAssetOf(manifest.assetLinks ?? [], nodeId);
  const record = assetId === undefined ? undefined : (manifest.assets ?? []).find((candidate) => candidate.id === assetId);
  const image = usePictureImage(session, record, record !== undefined, session.assetsVersion());
  if (record === undefined) return null;
  if (image.url !== null) return <img className="card-picture" src={image.url} alt={altOf(record)} draggable={false} />;
  if (image.state === 'missing' || image.state === 'error') {
    return (
      <div className="card-picture-missing" role="img" aria-label={t`The card picture is missing from the project`}>
        <Trans>Picture file missing</Trans>
      </div>
    );
  }
  return <div className="card-picture" aria-hidden="true" />;
}

function sameHover(a: Hover | null, b: Hover): boolean {
  return a !== null && a.cardId === b.cardId && a.zone === b.zone && a.refusal === b.refusal;
}

interface CardProps {
  readonly session: ProjectSession;
  readonly node: TreeNode;
  readonly zoom: ZoomLevel;
  /** The one card in the tab order: the board's roving focus (ui-modules §0.4). */
  readonly focusable: boolean;
  readonly onFocusCard: () => void;
  readonly onCardKey: (event: KeyboardEvent<HTMLElement>) => void;
  readonly selected: boolean;
  readonly renaming: boolean;
  readonly dropZone: DropZone | null;
  readonly dropRefused: boolean;
  /** A picture is being dragged over the card. */
  readonly pictureDrop: boolean;
  readonly onPictureLeave: () => void;
  readonly onRenameStart: () => void;
  readonly onRenameCommit: (text: string) => void;
  readonly onRenameCancel: () => void;
  readonly onGripStart: (event: DragEvent<HTMLElement>) => void;
  readonly onGripEnd: () => void;
  readonly onDragOver: (event: DragEvent<HTMLElement>) => void;
  readonly onDrop: (event: DragEvent<HTMLElement>) => void;
}

function Card(props: CardProps): ReactNode {
  const { session, node, zoom, selected, renaming, dropZone } = props;
  const { state } = session;
  const status = node.status === null ? undefined : state.manifest.vocabulary.statuses.find((s) => s.id === node.status);
  const label = node.label === null ? undefined : state.manifest.vocabulary.labels.find((l) => l.id === node.label);
  const isContainerCard = node.type !== 'document';
  const childCount = isContainerCard ? childrenOf(state, node.id).length : 0;
  // Small cards are title only (ui-modules §3.2): no synopsis, no status and no footer count.
  const titleOnly = zoom === 'S';
  const dropClass = dropZone ? ` is-drop-${dropZone}${props.dropRefused ? ' is-refused' : ''}` : '';
  // Writer content reads in the project's direction, independent of the UI (i18n.md §5.4).
  const contentLang = state.manifest.project.language;

  return (
    <article
      className={`card${selected ? ' is-selected' : ''}${dropClass}${props.pictureDrop ? ' is-picture-drop' : ''}`}
      data-node-id={node.id}
      data-type={node.type}
      aria-label={node.title}
      tabIndex={props.focusable ? 0 : -1}
      onFocus={props.onFocusCard}
      onKeyDown={props.onCardKey}
      onClick={() => selectNode(session, node.id)}
      onDragOver={props.onDragOver}
      onDragLeave={props.onPictureLeave}
      onDrop={props.onDrop}
    >
      <header className="card-head">
        <span
          className="card-grip"
          draggable={isMovable(node) && !renaming}
          role="img"
          aria-label={t`Drag ${{ title: accessibleText(node.title) }} to reorder`}
          onDragStart={props.onGripStart}
          onDragEnd={props.onGripEnd}
        >
          ⋮⋮
        </span>
        {renaming ? (
          <InlineText
            initial={node.title}
            label={t`Rename ${{ title: accessibleText(node.title) }}`}
            className="card-rename"
            onCommit={props.onRenameCommit}
            onCancel={props.onRenameCancel}
          />
        ) : (
          <h3
            className="card-title"
            lang={contentLang}
            dir="auto"
            onDoubleClick={(event) => {
              if (!isMovable(node)) return;
              event.stopPropagation();
              props.onRenameStart();
            }}
          >
            {node.title}
          </h3>
        )}
        {titleOnly ? null : (
          // Every node carries a status, folders included (ui-modules §3.1).
          <span className="chip chip-status" title={t`Status`}>
            <span className="chip-dot" style={{ background: status?.color ?? 'var(--dot-empty)' }} aria-hidden="true" />
            {status?.name ?? (node.status === null ? t`No status` : t`Unknown status`)}
          </span>
        )}
      </header>

      {titleOnly ? null : <CardPicture session={session} nodeId={node.id} />}

      {titleOnly ? null : <SynopsisField session={session} nodeId={node.id} variant="card" />}

      {zoom === 'L' ? (
        <div className="card-labels">
          {label ? <span className="chip chip-label">{label.name}</span> : null}
          {node.keywords.map((keyword) => (
            <span key={keyword} className="chip chip-keyword">
              {keyword}
            </span>
          ))}
        </div>
      ) : null}

      {titleOnly ? null : (
        <footer className="card-foot">
          {isContainerCard ? (
            <span>{childCount === 1 ? t`1 item` : t`${{ count: formatCount(childCount) }} items`}</span>
          ) : (
            <span>{wordsLabel(wordCountOf(state, node.id))}</span>
          )}
        </footer>
      )}
    </article>
  );
}
