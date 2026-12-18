/**
 * The screenplay view's reading forms (screenplay.md §3): the title page and each parsed unit drawn as the script reads —
 * elements in their own classes, dialogue blocks, dual dialogue side by side. Pure rendering: ScreenplayView owns the
 * draft, the tabs and the keys, and ScreenplaySide the navigator beside it.
 */

import { t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import type { ReactNode } from 'react';

import { printedOf, type DialogueBlock, type ScreenplayUnit } from '../screenplay-model.js';
import type { LocatedElement } from '../engines.js';

/* lingui-set comment="The screenplay view. Interpolated values: title is the writer's own title; names lists character spellings the writer wrote; pages, minutes and chords are a page count, minutes and a key range." */
export function keyOf(unit: ScreenplayUnit): string {
  if (unit.kind === 'element') return `e${unit.element.range.from}`;
  if (unit.kind === 'block') return `b${unit.block.cue.range.from}`;
  return `d${unit.left.cue.range.from}`;
}

export function TitlePage({ entries }: { readonly entries: Readonly<Record<string, string>> }): ReactNode {
  return (
    <header className="sp-title-page">
      {Object.entries(entries).map(([key, value]) => (
        <p key={key}>
          <span className="sp-title-key">{key}</span> {value}
        </p>
      ))}
    </header>
  );
}

export function UnitView({ unit }: { readonly unit: ScreenplayUnit }): ReactNode {
  if (unit.kind === 'block') return <BlockView block={unit.block} />;
  if (unit.kind === 'dual') {
    return (
      <div className="sp-dual">
        <BlockView block={unit.left} />
        <BlockView block={unit.right} />
      </div>
    );
  }
  return <ElementView element={unit.element} />;
}

function BlockView({ block }: { readonly block: DialogueBlock }): ReactNode {
  return (
    <div className="sp-block">
      <p className="sp-character">{printedOf(block.cue)}</p>
      {block.lines.map((line) => (
        <LineView key={line.range.from} line={line} />
      ))}
    </div>
  );
}

function LineView({ line }: { readonly line: LocatedElement }): ReactNode {
  if (line.type === 'parenthetical') return <p className="sp-parenthetical">{printedOf(line)}</p>;
  return <p className="sp-dialogue">{printedOf(line)}</p>;
}

/** One element that stands alone. Each type has its own class, so the styling is the classification (screenplay.md §3). */
function ElementView({ element }: { readonly element: LocatedElement }): ReactNode {
  useLingui();
  switch (element.type) {
    case 'scene_heading':
      return <h3 className="sp-scene">{printedOf(element)}</h3>;
    case 'transition':
      return <p className="sp-transition">{printedOf(element)}</p>;
    case 'centered':
      return <p className="sp-centered">{printedOf(element)}</p>;
    case 'page_break':
      return <hr className="sp-break" aria-label={t`Page break`} />;
    case 'section':
      return <p className="sp-section">{printedOf(element)}</p>;
    default:
      return <p className="sp-action">{printedOf(element)}</p>;
  }
}
