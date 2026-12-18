/**
 * One row of the binder tree (../Binder.tsx, ui-modules §2): a section header, or a node row with its status and label chips,
 * agent-access marker, part or excluded roles, word count and synopsis tooltip, and rename field. The row's narrow-layout
 * Actions button and the agent marker live here too; the binder hands the row its handlers.
 */
import { plural, t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import type { DragEvent, MouseEvent as ReactMouseEvent, ReactNode } from 'react';
import { isolate } from '@caotang/i18n';
import type { ProjectState } from '@caotang/store';
import {
  childrenOf,
  isMovable,
  synopsisPreview,
  wordCountOf,
  type BinderRow,
  type DropRefusal,
  type DropZone,
} from '../../app/binder-model.js';
import { accessMarker } from '../../app/agent-rules-model.js';
import { accessibleText } from '../../i18n/accessible-text.js';
import { InlineText, wordsLabel } from '../shared.js';

/* lingui-set comment="Binder row labels. Interpolated values: access is an access level's name, from is the node the rule was set on, title is a row's title." */

/** The drag hover the binder keeps for the row under the pointer: the target node, its drop zone and any refusal (ui-modules §2.3). */
export interface Hover {
  readonly nodeId: string;
  readonly zone: DropZone;
  readonly refusal: DropRefusal | null;
}

export interface RowViewProps {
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
export function BinderRowView(props: RowViewProps): ReactNode {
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
          <AgentMarker access={props.agentAccess} />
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
        <AgentMarker access={props.agentAccess} />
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

/** How far the agent may go here, when a rule limits it. */
function AgentMarker({ access }: { access: 'read-only' | 'none' | null }): ReactNode {
  if (access === null) return null;
  return (
    <span className="row-agent" data-agent-access={access}>
      <span aria-hidden="true">{access === 'none' ? '◌' : '▭'}</span> {accessMarker(access)}
    </span>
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

/** "1 item" or "3 items" — the count a folder or section shows beside its name. */
function itemsLabel(count: number): string {
  return plural(count, { one: '# item', other: '# items' });
}
