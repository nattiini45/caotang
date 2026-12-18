/**
 * The shelf lookup and the pin gate the three pinned-source ports share (sources-and-evidence.md
 * §4.2, §5.1): a source is read, searched or cited only when it is on the shelf and pinned in the
 * turn's one-request context choices. The refusals are worded once here; `then` names what the
 * caller set out to do ("read it", "search it", "cite it"), so each port keeps its own sentence.
 */

import type { CommandError, Result } from '@caotang/bus';
import type { ProjectState } from '@caotang/store';

import { failure, invalidParams, notFound } from '../errors.js';
import type { ToolValue } from '../types.js';

/** The source record on the shelf, by its id. */
export function sourceOf(state: ProjectState, sourceId: string) {
  return state.sources?.sources.find((source) => source.id === sourceId);
}

/** The refusal for a source that is not pinned to this turn. */
export function pinRefusal(sourceId: string, title: string | undefined, then: string): Result<ToolValue, CommandError> {
  return failure(invalidParams(
    `The source ${title ?? sourceId} is not pinned to this turn.`,
    `pin the source in the context choices for this request, then ${then}`,
    'sourceId',
  ));
}

/** The refusal for a source that is not on the shelf. */
export function missingRefusal(sourceId: string): Result<ToolValue, CommandError> {
  return failure(notFound(
    `The source ${sourceId} is not on the shelf.`,
    'source.list on a pinned source, or the shelf, names the sources this project holds',
  ));
}
