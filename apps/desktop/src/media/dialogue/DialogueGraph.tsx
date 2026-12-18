/**
 * The dialogue container's layered graph (dialogue-narrative.md §3): the engine's placement for each knot, stitch and root
 * as a card, the arrows between them with each choice's label on its arrow, and the finding badges on the cards that hold
 * one. View-only: no drag, and each card calls back to select it and show its text.
 */

import type { CSSProperties, ReactNode } from 'react';

import { LAYOUT_COLUMN_WIDTH, LAYOUT_ROW_HEIGHT } from '../engines.js';
import type { DialogueModel } from '../dialogue-model.js';
import { FindingBadge } from './DialogueDetail.js';

/** Inset of a card inside its layout cell, so the arrows have room between cards. */
const CARD_INSET = 16;

/** The longest a choice's label reads on its edge. The full label is the edge's tooltip, and the choices list shows it whole. */
const EDGE_LABEL_CHARS = 28;

export function countLabel(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

/** A choice's label cut to the room an edge has, with an ellipsis. The whole label is the edge's tooltip, and the choices list shows it whole. */
function shortLabelOf(label: string): string {
  const chars = [...label];
  return chars.length <= EDGE_LABEL_CHARS ? label : `${chars.slice(0, EDGE_LABEL_CHARS - 1).join('')}…`;
}

interface GraphProps {
  readonly model: DialogueModel;
  readonly selectedId: string;
  readonly onSelect: (id: string) => void;
}

/** The layered graph: the engine's placement for each card, arrows between cards, and no drag (view-only, §3). */
export function Graph({ model, selectedId, onSelect }: GraphProps): ReactNode {
  const { layout } = model;
  const placed = new Map(layout.placements.map((placement) => [placement.id, placement]));
  const byId = new Map(model.outline.map((item) => [item.id, item]));
  const cardWidth = LAYOUT_COLUMN_WIDTH - CARD_INSET * 2;
  const cardHeight = LAYOUT_ROW_HEIGHT - CARD_INSET * 2;

  return (
    <div className="dlg-canvas" style={{ width: layout.width, height: layout.height }}>
      <svg className="dlg-edges" width={layout.width} height={layout.height} aria-hidden="true">
        <defs>
          <marker id="dlg-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10 z" className="dlg-arrowhead" />
          </marker>
        </defs>
        {model.edges.map((edge) => {
          const from = placed.get(edge.from);
          const to = placed.get(edge.to);
          if (from === undefined || to === undefined) return null;
          const x1 = from.x + LAYOUT_COLUMN_WIDTH / 2;
          const y1 = from.y + LAYOUT_ROW_HEIGHT - CARD_INSET;
          const x2 = to.x + LAYOUT_COLUMN_WIDTH / 2;
          const y2 = to.y + CARD_INSET;
          const bend = Math.max(24, Math.abs(y2 - y1) / 2);
          // The curve's midpoint is the mean of its two ends, which is where a choice's label sits on the edge (§3: choice labels as edges).
          const midX = (x1 + x2) / 2;
          const midY = (y1 + y2) / 2;
          return (
            <g key={`${edge.kind}:${edge.from}:${edge.to}:${edge.label}`}>
              <path d={`M ${x1} ${y1} C ${x1} ${y1 + bend}, ${x2} ${y2 - bend}, ${x2} ${y2}`} className={`dlg-edge is-${edge.kind}`} markerEnd="url(#dlg-arrow)" />
              {edge.kind === 'choice' && edge.label !== '' ? (
                <text className="dlg-edge-label" x={midX} y={midY} textAnchor="middle" dominantBaseline="central">
                  <title>{edge.label}</title>
                  {shortLabelOf(edge.label)}
                </text>
              ) : null}
            </g>
          );
        })}
      </svg>
      {layout.placements.map((placement) => {
        const item = byId.get(placement.id);
        if (item === undefined) return null;
        const style: CSSProperties = {
          left: placement.x + CARD_INSET,
          top: placement.y + CARD_INSET,
          width: cardWidth,
          height: cardHeight,
        };
        const flagged = item.findings.length > 0;
        return (
          <button
            key={item.id}
            type="button"
            className={`dlg-node${item.id === selectedId ? ' is-selected' : ''}${item.reached ? '' : ' is-unreached'}${flagged ? ' is-flagged' : ''}`}
            style={style}
            aria-pressed={item.id === selectedId}
            aria-label={`${item.name}: ${countLabel(item.lines.length, 'line')}, ${countLabel(item.choices.length, 'choice')}${flagged ? ', has a finding' : ''}`}
            onClick={() => onSelect(item.id)}
          >
            <span className="dlg-node-name">{item.name}</span>
            <span className="dlg-node-meta">
              {countLabel(item.lines.length, 'line')} · {countLabel(item.choices.length, 'choice')}
            </span>
            {item.findings.map((finding, index) => (
              <FindingBadge key={index} finding={finding} />
            ))}
          </button>
        );
      })}
    </div>
  );
}

