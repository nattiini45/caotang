/**
 * The host-side ports of the pinned-source read rows (sources-and-evidence.md §4.2): the pin gate, the refusal
 * strings and the page-range shaping live here, on the host's side of the worker boundary, so none of it is in the
 * startup path — the worker registry carries only the param and result specs (lazy-by-default).
 */

import { ok, type CommandError, type Result } from '@caotang/bus';
import { joined, type ReadingProjection } from '@caotang/sources';
import type { ProjectState } from '@caotang/store';

import { failure, invalidParams, notFound, refusal } from '../errors.js';
import type { ContextOverrides } from '@caotang/context';
import type { AsyncToolPort, CallParams, ToolValue } from '../types.js';
import { pinnedSourceIds, SOURCE_READ_CHARS } from './source-reads.js';
import type { ObservationTable, SourceObservation } from './source-observations.js';

function pinRefusal(sourceId: string, title: string | undefined): Result<ToolValue, CommandError> {
  return failure(invalidParams(
    `The source ${title ?? sourceId} is not pinned to this turn.`,
    'pin the source in the context choices for this request, then read it',
    'sourceId',
  ));
}

function missingRefusal(sourceId: string): Result<ToolValue, CommandError> {
  return failure(notFound(
    `The source ${sourceId} is not on the shelf.`,
    'source.list on a pinned source, or the shelf, names the sources this project holds',
  ));
}

function projectionFailure(sourceId: string): Result<ToolValue, CommandError> {
  return failure(refusal(
    'internal',
    `The reading projection of ${sourceId} could not be read.`,
    { correctiveHint: 'a scan carries no projection, and a missing or damaged projection is re-extracted from the inspector — re-extract it, or pin a source that has one' },
  ));
}

/** What the host owes: the parsed reading projection of `sources/<id>.text.json`, or `undefined` when the source has none. */
export interface SourceProjectionHost {
  readonly readProjection: (sourceId: string) => Promise<ReadingProjection | undefined>;
}

const pageLeadChars = 80;

function pageLead(lines: readonly string[]): string {
  const text = joined(lines).trim();
  return text.length <= pageLeadChars ? text : `${[...text].slice(0, pageLeadChars).join('')}…`;
}

function sourceOf(state: ProjectState, sourceId: string) {
  return state.sources?.sources.find((source) => source.id === sourceId);
}

/** The units of a projection in reading order — a PDF's pages, a block kind's blocks — each with the address the anchor uses
 * and its joined text. Positions are the index in this list, 1-based as the tools count them (sources-and-evidence.md §4.2). */
function unitsOf(projection: ReadingProjection): readonly { readonly address: { readonly page: number } | { readonly block: string }; readonly lines: readonly string[] }[] {
  const pages = (projection.pages ?? []).map((page, index) => ({ address: { page: index + 1 } as const, lines: page.lines }));
  if (pages.length > 0) return pages;
  return (projection.blocks ?? []).map((block) => ({ address: { block: block.id } as const, lines: block.lines }));
}

export function createSourceReadPorts(host: SourceProjectionHost, observations?: ObservationTable): { readonly 'source.list': AsyncToolPort; readonly 'source.read': AsyncToolPort } {
  const pinCheck = (params: CallParams, context: { readonly state: ProjectState; readonly contextOverrides?: ContextOverrides }): { readonly error?: Result<ToolValue, CommandError>; readonly sourceId: string } => {
    const sourceId = typeof params['sourceId'] === 'string' ? params['sourceId'] : '';
    const record = sourceOf(context.state, sourceId);
    if (record === undefined) return { error: missingRefusal(sourceId), sourceId };
    if (!pinnedSourceIds(context.contextOverrides).has(sourceId)) return { error: pinRefusal(sourceId, record.title), sourceId };
    return { sourceId };
  };

  const list: AsyncToolPort = async (params, context) => {
    const check = pinCheck(params, context);
    if (check.error !== undefined) return check.error;
    const { sourceId } = check;
    const record = sourceOf(context.state, sourceId);
    const projection = await host.readProjection(sourceId);
    if (projection === undefined) return projectionFailure(sourceId);
    const units = unitsOf(projection);
    if (units.length === 0) {
      return failure(refusal(
        'internal',
        `The projection of ${sourceId} carries no text.`,
        { correctiveHint: 'a scan carries no projection until source.retext writes one; re-extract it, or pin a source that has one' },
      ));
    }
    const value: ToolValue = {
      data: {
        source: { id: sourceId, title: record?.title ?? sourceId, kind: record?.kind ?? 'pdf' },
        positions: units.map((unit, index) => ({ position: index + 1, ...unit.address, lead: pageLead(unit.lines) })),
        positionCount: units.length,
        annotations: (context.state.sources?.annotations ?? []).filter((annotation) => annotation.sourceId === sourceId).length,
      },
      summary: `mapped ${units.length} positions of ${record?.title ?? sourceId}`,
      affected: [],
    };
    return ok(value);
  };

  const read: AsyncToolPort = async (params, context) => {
    const check = pinCheck(params, context);
    if (check.error !== undefined) return check.error;
    const { sourceId } = check;
    const projection = await host.readProjection(sourceId);
    if (projection === undefined) return projectionFailure(sourceId);
    const units = unitsOf(projection);
    const from = typeof params['from'] === 'number' ? params['from'] : 1;
    const askedTo = typeof params['to'] === 'number' ? params['to'] : from;
    const startOffset = typeof params['offset'] === 'number' ? params['offset'] : 0;
    if (from > askedTo) {
      return failure(invalidParams(
        `params.from (${from}) is past params.to (${askedTo})`,
        'ranges run forward: from must be at most to',
        'from',
      ));
    }
    if (units.length === 0) {
      return failure(refusal(
        'internal',
        `The projection of ${sourceId} carries no text.`,
        { correctiveHint: 'a scan carries no projection until source.retext writes one; re-extract it, or pin a source that has one' },
      ));
    }
    if (from > units.length) {
      return failure(invalidParams(
        `The source has ${units.length} positions; position ${from} is past its end.`,
        'source.list maps the positions the projection carries',
        'from',
      ));
    }
    const to = Math.min(askedTo, units.length);
    const parts: string[] = [];
    const spans: (({ readonly page: number } | { readonly block: string }) & { readonly from: number; readonly to: number })[] = [];
    // The cap counts what the response carries, blank-line separators between positions included.
    let chars = 0;
    let nextOffset: { position: number; offset: number } | undefined;
    let lastPosition = from;
    for (let position = from; position <= to; position += 1) {
      const unit = units[position - 1];
      const text = joined(unit?.lines ?? []);
      const start = position === from ? startOffset : 0;
      if (start > text.length) {
        if (position === from) {
          return failure(invalidParams(
            `params.offset (${start}) is past the end of position ${position} (${text.length} characters).`,
            'continue from the nextOffset the previous read returned',
            'offset',
          ));
        }
        continue;
      }
      const separator = parts.length === 0 ? 0 : 2;
      const remaining = SOURCE_READ_CHARS - chars - separator;
      if (remaining <= 0) {
        nextOffset = { position, offset: 0 };
        break;
      }
      const slice = text.slice(start, start + remaining);
      if (slice.length > 0 && unit !== undefined) spans.push({ ...unit.address, from: start, to: start + slice.length } as ({ readonly page: number } | { readonly block: string }) & { readonly from: number; readonly to: number });
      parts.push(slice);
      chars += separator + slice.length;
      lastPosition = position;
      if (start + slice.length < text.length) {
        nextOffset = { position, offset: start + slice.length };
        break;
      }
      if (chars >= SOURCE_READ_CHARS && position < to) {
        nextOffset = { position: position + 1, offset: 0 };
        break;
      }
    }
    const value: ToolValue = {
      data: {
        sourceId,
        text: parts.join('\n\n'),
        from,
        to: lastPosition,
        spans,
        ...(nextOffset === undefined ? {} : { nextOffset }),
      },
      summary: `read ${lastPosition - from + 1} ${lastPosition === from ? 'position' : 'positions'} of ${sourceId}`,
      affected: [],
    };
    // sources-and-evidence.md §5.1: what the turn was shown is what a citation may rest on.
    observations?.record(context.turnId, spans.map((span): SourceObservation => ({ sourceId, ...span })));
    return ok(value);
  };

  return { 'source.list': list, 'source.read': read };
}
