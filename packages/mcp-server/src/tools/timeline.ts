/**
 * The timeline family: `timeline.edit` is a write-confirm tool that writes two files (`caotang.json` and
 * `coherence.json`), so it answers with its own typed outcome instead of the plain success envelope — `persisted` with a
 * read-back, or an error result for `conflict` and `partial` (timeline.md §9.2, T12). This module owns the read-back
 * schema, the typed envelope and its result shaping (`timelineResult`), and the confirmed runner the registry family
 * routes the name to.
 */

import type { JsonSchema, ToolListing, ToolOutcome } from '@caotang/harness';
import type { CallToolResult, InputRequiredResult, McpServer, ServerContext } from '@modelcontextprotocol/server';
import type { TimelineWriteResult } from '@caotang/sdk/folder';

import { codexEntryNameOf, confirmationSummary, titleOfNode } from '../confirm.js';
import {
  AFFECTED_PROPERTY,
  failed,
  NOTES_PROPERTY,
  NOT_WRITTEN_BRANCH,
  toCallResult,
  UNDO_GROUP_PROPERTY,
} from './result.js';
import { confirmRound, prepareConfirmed } from './round.js';
import type { Structured, ToolRuntime } from './runtime.js';

/** The read-back of a timeline batch (`TimelineReadback`, @caotang/sdk timeline-persistence.ts): what the folder holds after the write. */
export const TIMELINE_READBACK: JsonSchema = {
  type: 'object',
  description: 'What the project folder holds after the write: each declared scene, and each moved node with its new place.',
  properties: {
    scenes: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          nodeId: { type: 'string' },
          title: { type: 'string' },
          dayOffset: { type: ['integer', 'null'] },
          durationDays: { type: ['integer', 'null'] },
          timelineMode: { type: 'string' },
          pov: { type: ['string', 'null'] },
          storyPart: { type: 'string', description: 'The effective part: the nearest declaration above the scene, then the main story.' },
        },
        required: ['nodeId', 'title', 'dayOffset', 'durationDays', 'timelineMode', 'pov', 'storyPart'],
        additionalProperties: false,
      },
    },
    moved: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          nodeId: { type: 'string' },
          title: { type: 'string' },
          parentId: { type: 'string' },
          parentTitle: { type: 'string' },
          index: { type: 'integer', minimum: 0 },
        },
        required: ['nodeId', 'title', 'parentId', 'parentTitle', 'index'],
        additionalProperties: false,
      },
    },
  },
  required: ['scenes', 'moved'],
  additionalProperties: false,
};

/**
 * The structured content of `timeline.edit`, which answers with its own typed outcome (`timelineResult`) instead of the plain
 * success envelope: a batch that reached the folder is `persisted`, with what the harness said and which files were written and
 * read back. Every other outcome (`conflict`, `partial`, the harness's refusal) sets `isError`, so it is not a branch; a declined
 * confirmation is the same answer as any other tool's.
 */
export function timelineEditEnvelope(result: JsonSchema): JsonSchema {
  return {
    type: 'object',
    oneOf: [
      {
        type: 'object',
        description: 'The batch ran and both of its files are on disk: what it changed, and what the folder holds now.',
        properties: {
          status: { const: 'persisted' },
          written: { const: true },
          tool: { type: 'string' },
          summary: { type: 'string', description: 'One line: what changed.' },
          data: result,
          affected: AFFECTED_PROPERTY,
          undoGroupId: UNDO_GROUP_PROPERTY,
          notes: NOTES_PROPERTY,
          files: {
            type: 'array',
            description: 'The files the batch changed: coherence.json for declarations, and caotang.json as well for a move.',
            items: { enum: ['caotang.json', 'coherence.json'] },
          },
          readback: TIMELINE_READBACK,
        },
        required: ['status', 'written', 'tool', 'summary', 'data', 'affected', 'files', 'readback'],
        additionalProperties: false,
      },
      NOT_WRITTEN_BRANCH,
    ],
  };
}

/**
 * The timeline's write-confirm round (timeline.md §9.2, T12). The round trip is every other confirmed call's — the same question, the
 * same bound state, the same ledger — and only the accepted write differs: it runs on the folder's two-file path
 * (`ProjectSession.callConfirmedTimeline`), so the answer is the typed outcome with its read-back rather than a bare success.
 */
export function runConfirmedTimeline(
  server: McpServer,
  listing: ToolListing,
  params: Structured,
  ctx: ServerContext,
  runtime: ToolRuntime,
  waitSeconds: number | undefined,
): Promise<CallToolResult | InputRequiredResult> {
  const name = listing.name;
  const { session } = runtime;
  return confirmRound(
    server,
    ctx,
    runtime,
    {
      name,
      params,
      prepare: () => prepareConfirmed(session, name),
      check: (round) => session.check(name, params, round),
      release: (callId) => session.releaseConfirmation(callId),
      summary: () =>
        confirmationSummary(
          name,
          params,
          (id) => titleOfNode(session.state, id),
          (id) => codexEntryNameOf(session.state, id),
        ),
      apply: async (bound) => {
        try {
          return timelineResult(name, await session.callConfirmedTimeline(name, bound.callId, params, bound.turnId));
        } catch (error) {
          return failed(name, error, session);
        }
      },
    },
    waitSeconds,
  );
}

/**
 * A timeline batch's answer as a tool result, typed by what the folder came to hold — the one place a caller is told whether a
 * two-file write is on disk. `persisted` alone is success. `partial` is **not** success: it carries the files the save reached, the
 * files it did not, and a read-back of what the folder holds now, so a host can re-read and propose only what is missing.
 */
function timelineResult(name: string, result: TimelineWriteResult<ToolOutcome>): CallToolResult {
  const text = (body: Structured): CallToolResult => ({ content: [{ type: 'text', text: JSON.stringify(body) }], structuredContent: body });
  const failedResult = (body: Structured): CallToolResult => ({ isError: true, ...text(body) });
  if (result.status === 'refused') return toCallResult(result.outcome);
  if (result.status === 'conflict') {
    return failedResult({
      status: 'conflict',
      written: false,
      tool: name,
      error: result.conflict.error,
      ...(result.conflict.scenes.length === 0 ? {} : { scenes: result.conflict.scenes }),
    });
  }
  const outcome = result.outcome;
  const body: Structured = {
    status: result.status,
    written: result.status === 'persisted',
    tool: name,
    ...(outcome.ok
      ? {
          summary: outcome.value.summary,
          data: outcome.value.data,
          affected: outcome.value.affected,
          ...(outcome.value.undoGroupId === undefined ? {} : { undoGroupId: outcome.value.undoGroupId }),
          ...(outcome.value.notes === undefined ? {} : { notes: outcome.value.notes }),
        }
      : { refusal: outcome.error }),
    files: result.status === 'persisted' ? result.files : result.written,
    ...(result.status === 'partial'
      ? {
          unwritten: result.unwritten,
          readback: result.readback,
          error: {
            code: 'io-error',
            message: result.recovery,
            correctiveHint: 'restart caotang-mcp, then read the timeline again and propose only what the folder does not hold',
            target: name,
          },
        }
      : { readback: result.readback }),
  };
  return result.status === 'persisted' && outcome.ok ? text(body) : failedResult(body);
}
