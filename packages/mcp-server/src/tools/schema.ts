/**
 * The schemas a tool advertises: the harness's own JSON Schema passed through unchanged (so the harness, not the SDK,
 * refuses a bad call with its model-facing message), the optional session handle added to a registry tool's input, and the
 * output envelope around a row's result schema. The envelope's property schemas and `toCallResult` live together in
 * `result.ts`; `timeline.edit` advertises its own typed outcome (`timeline.ts`), chosen by the name table below.
 */

import type { JsonSchema } from '@caotang/harness';
import type { StandardSchemaWithJSON } from '@modelcontextprotocol/server';

import {
  AFFECTED_PROPERTY,
  HOOK_NOTES_PROPERTY,
  NOTES_PROPERTY,
  NOT_WRITTEN_BRANCH,
  UNDO_GROUP_PROPERTY,
} from './result.js';
import type { Structured } from './runtime.js';
import { timelineEditEnvelope } from './timeline.js';

/** A Standard Schema that advertises `json` and passes every value through: the harness validates a call, and the tests validate a result. */
export function passThrough(json: Record<string, unknown>): StandardSchemaWithJSON<Structured, Structured> {
  return {
    '~standard': {
      version: 1,
      vendor: 'caotang',
      validate: (value: unknown) => ({ value: (value ?? {}) as Structured }),
      jsonSchema: {
        input: () => json,
        output: () => json,
      },
    },
  };
}

/** The advertised `inputSchema`: the harness's own JSON Schema for a row's params, and a pass-through validate. */
export function advertisedInput(schema: JsonSchema): StandardSchemaWithJSON<Structured, Structured> {
  return passThrough({ ...schema });
}

/**
 * The JSON Schema of what `toCallResult` puts in `structuredContent` for a call that was made or declined, around a row's result
 * schema: the envelope of a success, or the answer to a confirmation that was not given (`notWritten`). A refusal sets `isError`
 * and carries `{ error }`, which the SDK does not check against an output schema, so it is not a branch. The root is an object
 * under both protocol eras (2025-06-18 requires one).
 */
export function resultEnvelope(result: JsonSchema): JsonSchema {
  return {
    type: 'object',
    oneOf: [
      {
        type: 'object',
        description: 'The call ran: what it says, what it returned, and which nodes it touched.',
        properties: {
          summary: { type: 'string', description: 'One line: what changed, or what was read.' },
          data: result,
          affected: AFFECTED_PROPERTY,
          undoGroupId: UNDO_GROUP_PROPERTY,
          notes: NOTES_PROPERTY,
          hookNotes: HOOK_NOTES_PROPERTY,
        },
        required: ['summary', 'data', 'affected'],
        additionalProperties: false,
      },
      NOT_WRITTEN_BRANCH,
    ],
  };
}

/** The tools whose structured content is not the plain success envelope, by name: `timeline.edit` answers with its typed outcome. */
const TYPED_ENVELOPES: Readonly<Record<string, (result: JsonSchema) => JsonSchema>> = {
  'timeline.edit': timelineEditEnvelope,
};

/** The advertised `outputSchema` of a tool: `timeline.edit`'s typed outcome, or the envelope around the row's result schema. */
export function outputEnvelopeOf(name: string, result: JsonSchema): JsonSchema {
  return (TYPED_ENVELOPES[name] ?? resultEnvelope)(result);
}

/** The advertised `outputSchema`: the envelope around a row's result schema, and a pass-through validate. */
export function advertisedOutput(result: JsonSchema, name?: string): StandardSchemaWithJSON<Structured, Structured> {
  return passThrough({ ...(name === undefined ? resultEnvelope(result) : outputEnvelopeOf(name, result)) });
}

/** The optional overlay handle every registry tool takes. The server strips it before the harness validates the call. */
export function schemaWithSession(schema: JsonSchema, enabled: boolean): JsonSchema {
  if (!enabled || schema['type'] !== 'object' || typeof schema['properties'] !== 'object' || schema['properties'] === null) return schema;
  return {
    ...schema,
    properties: {
      ...(schema['properties'] as Record<string, unknown>),
      session: { type: 'string', description: 'An open agent session id from session.open. The call reads or stages into that session instead of the live project.' },
    },
  };
}
