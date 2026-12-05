/**
 * `hall.describe` — what the project's hall asks of an agent, in plain words ([halls.md §7.4](../../../../docs/architecture/halls.md)).
 *
 * A read, so no command and no approval: it names no document and changes nothing. The text is rendered by `@caotang/halls`' `describeHall` from
 * the project's **live** state, which is why a hook the writer deleted or a recipe they renamed shows up correctly and the description can never
 * claim a hook that is not there. A hall-less project has nothing to describe, and the tool says so rather than inventing a room.
 */

import { describeHall } from '@caotang/halls/describe';
import type { CommandError, Result } from '@caotang/bus';

import { notFound } from '../errors.js';
import { capOf } from '../metadata.js';
import { param, type ObjectSpec } from '../schema.js';
import { fitsCap } from '../tokens.js';
import type { CallParams, PreparedCall, PrepareContext } from '../types.js';

export const hallDescribeParams: ObjectSpec = param.object('No parameters: the description of the project’s hall.', {}, []);

export function prepareHallDescribe(_params: CallParams, context: PrepareContext): Result<PreparedCall, CommandError> {
  const hall = context.state.manifest.hall;
  if (hall === undefined) {
    return {
      ok: false,
      error: notFound('this project has no hall', 'call project.overview to see the project, which is a Blank one', 'hall'),
    } as Result<PreparedCall, CommandError>;
  }
  const known = context.hallName?.(hall.id);
  const named = known ?? { id: hall.id, name: hall.id, ...(hall.starter === undefined ? {} : { starter: hall.starter }) };
  const brief = describeHall(context.state, named);
  if (brief === undefined) {
    return { ok: false, error: notFound('this project has no hall', 'call project.overview to see the project', 'hall') } as Result<PreparedCall, CommandError>;
  }
  const cap = capOf('hall.describe');
  // The briefing carries its own character cap, which is well under the token cap; the token check is the harness's own contract and stays.
  const text = fitsCap({ text: brief.text, listed: brief.listed }, cap) ? brief.text : brief.text.slice(0, Math.floor(brief.text.length / 2));
  return {
    ok: true,
    value: {
      commands: [],
      finish: () => ({
        ok: true,
        value: {
          data: { hall: { ...named }, text, ...(brief.listed.length === 0 ? {} : { omitted: brief.listed }) },
          summary: `described the ${named.name} hall`,
          affected: [],
        },
      }),
    },
  };
}
