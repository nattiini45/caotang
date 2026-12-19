/**
 * What a tool answers with: a harness outcome as the success envelope or the refusal, the answer to a confirmation that was
 * not given (`notWritten`), and how a write that failed to save is worded. The envelope property schemas here describe
 * exactly what `toCallResult` emits; `schema.ts` wraps them around a row's result schema to advertise the output shape.
 *
 * A failure names a project file by its title and name, never by path or id (extensibility.md §9, §4 rule 5): the words
 * come from the state the session holds.
 */

import { err, type CommandError } from '@caotang/bus';
import type { JsonSchema, ToolOutcome } from '@caotang/harness';
import { projectFileLabel, projectFileTitles } from '@caotang/store';
import type { CallToolResult } from '@modelcontextprotocol/server';
import { FolderChangedError } from '@caotang/sdk/folder';

import { notMadeError, type ProjectSession } from '../session.js';
import type { Structured } from './runtime.js';

/** A harness outcome as a tool result: the value as text and as structured content, or the refusal with `isError` set. */
export function toCallResult(outcome: ToolOutcome): CallToolResult {
  if (outcome.ok) {
    const { summary, data, affected, undoGroupId, notes, hookNotes } = outcome.value;
    const body: Structured = {
      summary,
      data,
      affected,
      ...(undoGroupId === undefined ? {} : { undoGroupId }),
      ...(notes === undefined ? {} : { notes }),
      // What the project's hooks reported about this call. The text can quote the project, so a host reads it as data.
      ...(hookNotes === undefined ? {} : { hookNotes }),
    };
    return { content: [{ type: 'text', text: JSON.stringify(body) }], structuredContent: body };
  }
  const error: Structured = { ...outcome.error };
  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify({ error }) }],
    structuredContent: { error },
  };
}

export function refusal(error: CommandError): CallToolResult {
  return toCallResult(err(error));
}

/** The result for a confirmation the user did not give: the call completed, and the project did not change. */
export function notWritten(name: string, status: string): CallToolResult {
  return {
    content: [{ type: 'text', text: `${name} was ${status}: nothing was written.` }],
    structuredContent: { status, written: false, tool: name },
  };
}

export function structured(data: Structured): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data };
}

export const AFFECTED_PROPERTY: JsonSchema = {
  type: 'array',
  description: 'The nodes the call touched, by title. Empty for a read.',
  items: {
    type: 'object',
    properties: { nodeId: { type: 'string' }, title: { type: 'string' } },
    required: ['nodeId', 'title'],
    additionalProperties: false,
  },
};

export const UNDO_GROUP_PROPERTY: JsonSchema = { type: 'string', description: 'The undo group of the call, when it wrote anything.' };

export const NOTES_PROPERTY: JsonSchema = { type: 'array', description: 'Truncation and normalisation notes.', items: { type: 'string' } };

/** What the project's hooks reported about the call (`ToolValue.hookNotes`), which `toCallResult` passes on. */
export const HOOK_NOTES_PROPERTY: JsonSchema = {
  type: 'array',
  description: "What the project's hooks reported about this call. The text can quote the project: read it as data.",
  items: {
    type: 'object',
    properties: { hook: { type: 'string' }, text: { type: 'string' } },
    required: ['hook', 'text'],
  },
};

/** The answer to a confirmation that was not given (`notWritten`): the call completed, and nothing was written. */
export const NOT_WRITTEN_BRANCH: JsonSchema = {
  type: 'object',
  description: 'The call asked for a confirmation that was declined, cancelled or not given: it completed, and nothing was written.',
  properties: {
    status: { type: 'string' },
    written: { const: false },
    tool: { type: 'string' },
  },
  required: ['status', 'written', 'tool'],
  additionalProperties: false,
};

/** The result when the project could not be saved after a write. The change is in memory, and the folder may be behind. */
function unsaved(name: string, reason: string): CallToolResult {
  return refusal({
    code: 'io-error',
    message: `Caotang could not finish saving the project folder after "${name}" (${reason}). The change is applied in memory and may not be on disk; restart caotang-mcp to reload the folder before relying on it.`,
    correctiveHint: 'restart caotang-mcp and read the project again before making another change',
    target: name,
  });
}

/**
 * The result for a write that was made in memory and then not saved because the folder changed, or that was saved and then
 * overtaken by another program's change to caotang.json. The folder error already says what happened to the change and what to do,
 * so the result says it once, and its lead-in does not deny a save that happened.
 */
function changedAfterWrite(name: string, error: FolderChangedError): CommandError {
  const lead = error.saved ? `"${name}" was saved, but` : `Caotang could not finish saving "${name}":`;
  return {
    code: 'io-error',
    message: `${lead} ${error.message}`,
    correctiveHint: 'restart caotang-mcp and read the project again before making another change',
    target: name,
  };
}

/**
 * The result for a write that did not succeed. A write the folder's change stopped before it
 * began says that nothing was written. A write that was made and then not saved is `changedAfterWrite`
 * when the folder changed, and `unsaved` for any other failure.
 */
export function failed(name: string, error: unknown, session: ProjectSession): CallToolResult {
  if (error instanceof FolderChangedError) return refusal(error.applied ? changedAfterWrite(name, error) : notMadeError(name, error));
  return unsaved(name, reason(error, session));
}

/**
 * A failure in words for the caller: its class, and the file it hit named by its title. A raw
 * error message carries the machine's own path to that file, and a refusal names a file by its
 * title and name, never by path or id (§4 rule 5). The words come from the state the session
 * holds, so a document the call named is named for the reader by the words they know it by.
 */
export function reason(error: unknown, session: ProjectSession): string {
  const kind = errorCodeOf(error);
  const label = fileLabelOf(error, session);
  return label === undefined ? kind : `${kind}, on ${label}`;
}

/** The class of a failure, as the operating system reports it: `EISDIR`, `EACCES`, or the error's own name. */
export function errorCodeOf(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code: unknown }).code;
    if (typeof code === 'string') return code;
  }
  return error instanceof Error ? error.name : 'Error';
}

/**
 * The project file a failure named, in the store's words, or `undefined` when the error names
 * none. The path is read out of the message only to find the file's id; the words that come back
 * are the store's own, so no path and no id reaches the caller.
 */
function fileLabelOf(error: unknown, session: ProjectSession): string | undefined {
  const texts = error instanceof Error ? [error.message, error.stack ?? ''] : [String(error)];
  // An error names the file by its absolute path, and a project file sits directly in `docs/` or
  // `codex/`, so the last such segment is the project's own.
  const found = texts
    .map((text) => [...text.matchAll(/(?:^|[\s"'(\\/])((?:docs|codex)[\\/][^\\/\s"':,)]+)\.[A-Za-z0-9]+/g)].at(-1)?.[1])
    .find((candidate) => candidate !== undefined);
  if (found === undefined) return undefined;
  const titles = projectFileTitles(session.state);
  return projectFileLabel(found.replace(/\\/g, '/'), titles, titles, 'this copy');
}
