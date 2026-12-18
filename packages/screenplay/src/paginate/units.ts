/**
 * Elements to units. A cue with its parentheticals and dialogue is one dialogue unit, a scene heading leads the unit
 * after it, a transition glues to the unit before, and a dual-dialogue pair becomes one dual unit with its fallback.
 * `paginate.ts` hands these units to the pager.
 */

import type { Direction } from '@caotang/pdf-fonts/bidi';

import { printedText, sceneNumberOf, stripSceneNumber } from '../classify.js';
import type { LocatedElement, ScreenplayElement, ScreenplayElementType, TextRange } from '../types.js';
import { joinLines, makePara } from './measure.js';
import { LAYOUT, type DualSide, type OpenCue, type Para, type Unit } from './model.js';

/** Elements that print nothing and do not interrupt a block: the title page, sections, synopses and annotations. */
const SILENT_TYPES: ReadonlySet<ScreenplayElementType> = new Set(['title_page', 'section', 'synopsis', 'note', 'boneyard']);

function closeCue(open: OpenCue): Unit {
  if (open.items.length === 0) return { kind: 'paras', paras: [...open.lead, open.cue, ...open.parens] };
  return { kind: 'dialogue', lead: open.lead, cue: open.cue, parens: open.parens, items: open.items, trailer: [] };
}

/** A cue block rewrapped to one column of a dual-dialogue pair. */
function dualSide(open: OpenCue, column: 'left' | 'right'): DualSide {
  const at = LAYOUT.dual[column];
  const width = LAYOUT.dual.width;
  const rewrap = (para: Para, kind: 'parenthetical' | 'dialogue'): Para =>
    makePara(kind, joinLines(para), false, { indent: at[kind], width: width[kind], dir: para.dir, source: para.source });
  return {
    cue: makePara('character', open.cue.cueName, true, { cueName: open.cue.cueName, indent: at.character, width: width.character, dir: open.cue.dir, source: open.cue.source }),
    body: [...open.parens, ...open.items].map((para) => rewrap(para, para.kind === 'parenthetical' ? 'parenthetical' : 'dialogue')),
  };
}

/** The first speaker of a dual pair and the second, as one unit (screenplay.md §2.2: side-by-side columns at render). */
function closeDual(left: OpenCue, right: OpenCue): Unit {
  return {
    kind: 'dual',
    lead: left.lead,
    left: dualSide(left, 'left'),
    right: dualSide(right, 'right'),
    fallback: [closeCue(left), closeCue(right)],
    trailer: [],
  };
}

/**
 * A transition is kept with the element before it, so it never starts a page (screenplay.md §5.3).
 * The element before it may be any unit, and a unit keeps its own splitting: the transition joins
 * the unit's trailer rather than turning the unit atomic. A forced break is not an element, so the
 * transition goes before the break, and the break still starts the next page.
 */
function glueToPrevious(units: Unit[], para: Para): void {
  const breaks: Unit[] = [];
  while (units.length > 0 && units[units.length - 1]?.kind === 'break') breaks.unshift(units.pop() as Unit);
  const last = units[units.length - 1];
  if (last !== undefined && last.kind === 'paras') {
    units[units.length - 1] = { kind: 'paras', paras: [...last.paras, para] };
  } else if (last !== undefined && last.kind !== 'break') {
    units[units.length - 1] = { ...last, trailer: [...last.trailer, para] };
  } else {
    units.push({ kind: 'paras', paras: [para] });
  }
  units.push(...breaks);
}

/**
 * Elements to units. A cue with its parentheticals and dialogue is one dialogue unit, and a scene
 * heading leads the unit after it. Annotations and the title page print nothing, so they do not
 * interrupt a block; an element that prints no text closes a block but adds no unit.
 */
export function buildUnits(elements: readonly ScreenplayElement[], neutral: Direction): Unit[] {
  // The span of the element being read; every paragraph it makes points at it.
  let source: TextRange | null = null;
  const paraOf: typeof makePara = (kind, text, blankBefore, extra = {}) => makePara(kind, text, blankBefore, { ...extra, neutral, source });
  const units: Unit[] = [];
  let open: OpenCue | null = null;
  // The first speaker of a dual pair, held while the second block (the cue marked `^`) is read.
  let dualLeft: OpenCue | null = null;
  let lead: Para[] = [];
  let sceneCount = 0;
  const close = (block: OpenCue): void => {
    if (dualLeft !== null) units.push(closeDual(dualLeft, block));
    else units.push(closeCue(block));
    dualLeft = null;
  };

  for (const el of elements) {
    source = (el as Partial<LocatedElement>).range ?? null;
    if (SILENT_TYPES.has(el.type)) continue;

    // A dual pair (`NAME ^`) is the block before the marked cue and the marked block, side by side. A marked cue with
    // no block straight before it has no partner, so it is an ordinary cue.
    if (el.type === 'character') {
      if (open !== null && el.dual === true && dualLeft === null) dualLeft = open;
      else if (open !== null) close(open);
      const name = printedText(el.text);
      open = { lead, cue: paraOf('character', name, true, { cueName: name }), parens: [], items: [] };
      lead = [];
      continue;
    }

    if (el.type === 'parenthetical' || el.type === 'dialogue') {
      const printed = printedText(el.text);
      if (printed === '') continue;
      const para = paraOf(el.type, printed, false);
      if (open === null) {
        // Dialogue with no cue above it lays out as action, which splits at any line (screenplay.md §5.3).
        units.push({ kind: 'action', lead, para, trailer: [] });
        lead = [];
      } else if (el.type === 'parenthetical' && open.items.length === 0) {
        open.parens.push(para);
      } else {
        open.items.push(para);
      }
      continue;
    }

    if (open !== null) {
      close(open);
      open = null;
    }

    switch (el.type) {
      case 'scene_heading': {
        sceneCount += 1;
        const printed = printedText(el.text);
        const heading = stripSceneNumber(printed);
        if (heading !== '') {
          lead = [
            ...lead,
            paraOf('scene', heading, true, {
              sceneIndex: sceneCount - 1,
              sceneNumber: sceneNumberOf(printed) ?? String(sceneCount),
            }),
          ];
        }
        break;
      }
      case 'action': {
        const printed = printedText(el.text);
        if (printed !== '') {
          units.push({ kind: 'action', lead, para: paraOf('action', printed, true), trailer: [] });
          lead = [];
        }
        break;
      }
      case 'centered': {
        const printed = printedText(el.text);
        if (printed !== '') {
          units.push({ kind: 'paras', paras: [...lead, paraOf('centered', printed, true)] });
          lead = [];
        }
        break;
      }
      case 'page_break':
        // A scene heading above the break stays with the element after it, so it does not end the page.
        units.push({ kind: 'break' });
        break;
      case 'transition': {
        const printed = printedText(el.text);
        if (printed === '') break;
        const para = paraOf('transition', printed, true);
        if (lead.length > 0) {
          units.push({ kind: 'paras', paras: [...lead, para] });
          lead = [];
        } else {
          glueToPrevious(units, para);
        }
        break;
      }
    }
  }
  if (open !== null) close(open);
  if (lead.length > 0) units.push({ kind: 'paras', paras: lead });
  return units;
}
