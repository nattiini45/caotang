/**
 * The agent-session family: `session.open`, `session.status`, `session.diff`, `session.commit` and
 * `session.discard` are server-owned because the staged overlay is a property of this process, not a harness tool of the
 * project. This module owns their input and output schemas, their handlers, and the family's registration row;
 * `session.commit` alone is a write-confirm tool and asks through the round trip of `round.ts`, with progress notices
 * for its staged changes.
 */

import type { JsonSchema } from '@caotang/harness';
import type { CallToolResult, InputRequiredResult, McpServer, ServerContext } from '@modelcontextprotocol/server';

import { sessionSummary } from '../agent-sessions.js';
import { failed, refusal, structured } from './result.js';
import { confirmRound, prepareConfirmed, sendProgress } from './round.js';
import type { Structured, ToolFamily, ToolRuntime } from './runtime.js';
import { passThrough } from './schema.js';

const SESSION_ID: JsonSchema = { type: 'string', description: 'The agent session id session.open returned.' };
const SESSION_OPEN_SCHEMA: JsonSchema = {
  type: 'object',
  properties: { purpose: { type: 'string', description: 'What this unit of work is for, in plain words.' } },
  required: ['purpose'],
  additionalProperties: false,
};
const SESSION_HANDLE_SCHEMA: JsonSchema = { type: 'object', properties: { session: SESSION_ID }, required: ['session'], additionalProperties: false };
const SESSION_DIFF_SCHEMA: JsonSchema = {
  type: 'object',
  properties: { session: SESSION_ID, doc: { type: 'string', description: 'Limit the document diffs to one document id or exact title.' } },
  required: ['session'],
  additionalProperties: false,
};
const WORD_SEGMENT_SCHEMA: JsonSchema = {
  type: 'object',
  properties: { kind: { type: 'string', enum: ['same', 'added', 'removed'] }, text: { type: 'string' } },
  required: ['kind', 'text'],
  additionalProperties: false,
};
const CHANGESET_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    documents: { type: 'array', items: {
      type: 'object',
      properties: {
        id: { type: 'string' }, title: { type: 'string' }, change: { type: 'string', enum: ['created', 'changed', 'deleted'] },
        wordsBefore: { type: 'integer' }, wordsAfter: { type: 'integer' }, segments: { type: 'array', items: WORD_SEGMENT_SCHEMA },
      },
      required: ['id', 'title', 'change', 'wordsBefore', 'wordsAfter', 'segments'],
      additionalProperties: false,
    } },
    binder: { type: 'array', items: {
      type: 'object',
      properties: { op: { type: 'string', enum: ['create', 'move', 'rename', 'remove'] }, id: { type: 'string' }, title: { type: 'string' } },
      required: ['op', 'id', 'title'], additionalProperties: false,
    } },
    codex: { type: 'array', items: {
      type: 'object',
      properties: { op: { type: 'string', enum: ['upsert', 'attach', 'remove'] }, id: { type: 'string' }, name: { type: 'string' } },
      required: ['op', 'id', 'name'], additionalProperties: false,
    } },
    meta: { type: 'array', items: {
      type: 'object',
      properties: { id: { type: 'string' }, title: { type: 'string' }, fields: { type: 'array', items: { type: 'string' } } },
      required: ['id', 'title', 'fields'], additionalProperties: false,
    } },
    other: { type: 'array', items: {
      type: 'object', properties: { tool: { type: 'string' }, summary: { type: 'string' } }, required: ['tool', 'summary'], additionalProperties: false,
    } },
  },
  required: ['documents', 'binder', 'codex', 'meta', 'other'],
  additionalProperties: false,
};
const SESSION_OPEN_OUTPUT: JsonSchema = {
  type: 'object',
  properties: { session: { type: 'string' }, purpose: { type: 'string' }, expiresAt: { type: 'string' } },
  required: ['session', 'purpose', 'expiresAt'], additionalProperties: false,
};
const SESSION_STATUS_OUTPUT: JsonSchema = {
  type: 'object',
  properties: {
    session: { type: 'string' }, purpose: { type: 'string' }, ageSeconds: { type: 'integer' }, idleExpiresInSeconds: { type: 'integer' },
    staged: { type: 'integer' }, limit: { type: 'integer' }, conflicts: { type: 'array', items: { type: 'string' } },
  },
  required: ['session', 'purpose', 'ageSeconds', 'idleExpiresInSeconds', 'staged', 'limit', 'conflicts'], additionalProperties: false,
};
const SESSION_COMMIT_OUTPUT: JsonSchema = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['committed'] }, written: { type: 'boolean' }, session: { type: 'string' }, staged: { type: 'integer' },
    undoGroupId: { type: 'string' }, changeset: CHANGESET_SCHEMA,
  },
  required: ['status', 'written', 'session', 'staged', 'changeset'], additionalProperties: false,
};
const SESSION_DISCARD_OUTPUT: JsonSchema = {
  type: 'object', properties: { session: { type: 'string' }, discarded: { type: 'boolean' } }, required: ['session', 'discarded'], additionalProperties: false,
};

function runSessionCommit(
  server: McpServer,
  params: Structured,
  ctx: ServerContext,
  runtime: ToolRuntime,
  waitSeconds: number | undefined,
): Promise<CallToolResult | InputRequiredResult> {
  const id = typeof params['session'] === 'string' ? params['session'] : '';
  const { session } = runtime;
  return confirmRound(
    server,
    ctx,
    runtime,
    {
      name: 'session.commit',
      params,
      prepare: () => prepareConfirmed(session, 'session.commit'),
      check: () => session.agentSessions.check(id),
      summary: () => {
        const diff = session.agentSessions.diff(id);
        return diff.ok ? sessionSummary(diff.value) : `commit agent session ${id}`;
      },
      apply: async (bound) => {
        try {
          const outcome = await session.agentSessions.commit(id, bound.turnId, (done, total) => {
            void sendProgress(server, ctx, done, total, `committing staged changes (${done}/${total})`);
          });
          if (!outcome.ok) return refusal(outcome.error);
          return structured({ status: 'committed', written: true, ...outcome.value });
        } catch (error) {
          return failed('session.commit', error, session);
        }
      },
    },
    waitSeconds,
  );
}

/** The five session tools. They are server-owned because the overlay is a property of this process, not a harness tool of the project. */
export function registerAgentSessionTools(server: McpServer, runtime: ToolRuntime, waitSeconds: number | undefined): readonly string[] {
  const writeNote = ' Sessions are held in memory only and end with this server.';
  if (runtime.session.allowWrites) server.registerTool(
    'session.open',
    {
      description: `Open a staged unit of work for an external agent. Writes made with the returned session id change only the overlay until session.commit.${writeNote}`,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: passThrough(SESSION_OPEN_SCHEMA),
      outputSchema: passThrough(SESSION_OPEN_OUTPUT),
    },
    async (args: Structured) => {
      const purpose = args?.['purpose'];
      const opened = runtime.session.agentSessions.open(typeof purpose === 'string' ? purpose : '');
      return opened.ok ? structured(opened.value) : refusal(opened.error);
    },
  );
  server.registerTool(
    'session.status',
    {
      description: 'Read an agent session: its purpose, age, staged write count, limits and current commit conflicts.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: passThrough(SESSION_HANDLE_SCHEMA),
      outputSchema: passThrough(SESSION_STATUS_OUTPUT),
    },
    async (args: Structured) => {
      const id = args?.['session'];
      const status = runtime.session.agentSessions.status(typeof id === 'string' ? id : '');
      return status.ok ? structured({ ...status.value }) : refusal(status.error);
    },
  );
  server.registerTool(
    'session.diff',
    {
      description: 'Read the staged changeset of an agent session: word-level document diffs, binder moves and renames, codex changes, notes and metadata.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: passThrough(SESSION_DIFF_SCHEMA),
      outputSchema: passThrough(CHANGESET_SCHEMA),
    },
    async (args: Structured) => {
      const id = args?.['session'];
      const diff = runtime.session.agentSessions.diff(typeof id === 'string' ? id : '', typeof args?.['doc'] === 'string' ? args['doc'] : undefined);
      return diff.ok ? structured({ ...diff.value }) : refusal(diff.error);
    },
  );
  if (runtime.session.allowWrites) server.registerTool(
    'session.commit',
    {
      description: 'Requires user confirmation. Commit every write staged in an agent session as one reviewed change: one confirmation, one save and one undo group.',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      inputSchema: passThrough(SESSION_HANDLE_SCHEMA),
      outputSchema: passThrough(SESSION_COMMIT_OUTPUT),
    },
    async (args: Structured, ctx: ServerContext) => runSessionCommit(server, args ?? {}, ctx, runtime, waitSeconds),
  );
  if (runtime.session.allowWrites) server.registerTool(
    'session.discard',
    {
      description: 'Discard an agent session and every write staged in it. Nothing was ever written to the project folder.',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      inputSchema: passThrough(SESSION_HANDLE_SCHEMA),
      outputSchema: passThrough(SESSION_DISCARD_OUTPUT),
    },
    async (args: Structured) => {
      const id = args?.['session'];
      const discarded = runtime.session.agentSessions.discard(typeof id === 'string' ? id : '');
      return discarded.ok ? structured(discarded.value) : refusal(discarded.error);
    },
  );
  return runtime.session.allowWrites ? ['session.open', 'session.status', 'session.diff', 'session.commit', 'session.discard'] : ['session.status', 'session.diff'];
}

/** The agent-session family's row in the server's tool table. */
export const AGENT_SESSION_FAMILY: ToolFamily = { register: registerAgentSessionTools };
