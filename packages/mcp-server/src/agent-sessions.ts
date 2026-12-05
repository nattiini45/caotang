/**
 * External agent sessions (extensibility.md §9): a staged copy of the open project, in memory only.
 *
 * A write made with a session runs on the copy and is remembered as the call that made it. Nothing reaches the folder. `session.commit`
 * confirms once, replays the same calls on the live harness in order under one turn — so every gate and validator runs again on the real
 * state, and whatever they write is one undo group — and saves once. `session.discard` drops the copy and writes nothing.
 */

import { randomUUID } from 'node:crypto';

import { err, ok, type CommandError, type Result } from '@caotang/bus';
import type { Harness, ToolOutcome } from '@caotang/harness';
import { wordDiff, type NotesDiffSegment } from '@caotang/harness';
import { cloneProjectState, countBody, nodeById, type ProjectState, type TreeNode } from '@caotang/store';

import type { SourceWindow } from './attribution.js';
import { externalTurn } from './session.js';

const OPEN_SESSIONS_MAX = 4;
const IDLE_MS = 30 * 60 * 1000;
const STAGED_MAX = 200;

/** One write as the overlay accepted it. */
export interface StagedCall {
  readonly name: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly callId: string;
  readonly affected: readonly string[];
  /** Binder node ids this call itself minted in the overlay, in affected order. */
  readonly createdNodes: readonly string[];
  /** Entry ids the call's own result said it created (codex.write's `created`), in their result order. */
  readonly created: readonly string[];
}

interface AgentSession {
  readonly id: string;
  readonly purpose: string;
  readonly openedAt: number;
  lastUsedAt: number;
  readonly base: ProjectState;
  readonly overlay: ProjectState;
  readonly harness: Harness;
  readonly staged: StagedCall[];
}

export interface SessionStatus {
  readonly session: string;
  readonly purpose: string;
  readonly ageSeconds: number;
  readonly idleExpiresInSeconds: number;
  readonly staged: number;
  readonly limit: number;
  readonly conflicts: readonly string[];
}

export interface DocumentChange {
  readonly id: string;
  readonly title: string;
  readonly change: 'created' | 'changed' | 'deleted';
  readonly wordsBefore: number;
  readonly wordsAfter: number;
  readonly segments: readonly NotesDiffSegment[];
}

export interface BinderChange {
  readonly op: 'create' | 'move' | 'rename' | 'remove';
  readonly id: string;
  readonly title: string;
}

export interface CodexChange {
  readonly op: 'upsert' | 'attach' | 'remove';
  readonly id: string;
  readonly name: string;
}

export interface MetaChange {
  readonly id: string;
  readonly title: string;
  readonly fields: readonly string[];
}

export interface SessionChangeset {
  readonly documents: readonly DocumentChange[];
  readonly binder: readonly BinderChange[];
  readonly codex: readonly CodexChange[];
  readonly meta: readonly MetaChange[];
  readonly other: readonly { readonly tool: string; readonly summary: string }[];
}

export interface SessionCommit {
  readonly session: string;
  readonly staged: number;
  readonly undoGroupId?: string;
  readonly changeset: SessionChangeset;
}

/** The live project pieces a table needs. All folder drift, locking and saving stay in `session.ts`. */
export interface AgentSessionHost {
  readonly state: ProjectState;
  readonly harness: Harness;
  readonly window: SourceWindow;
  /** Throws the folder's own stopped error when drift has closed writes. */
  assertWritable(): void;
  /** Persists the live project once, then coherence.json, and announces the rows since `before`. */
  save(before: number): Promise<void>;
  readonly now: () => number;
}

export interface AgentSessionTable {
  open(purpose: string): Result<{ readonly session: string; readonly purpose: string; readonly expiresAt: string }, CommandError>;
  status(id: string): Result<SessionStatus, CommandError>;
  diff(id: string, doc?: string): Result<SessionChangeset, CommandError>;
  /** The overlay and its harness, for server-owned reads that are not registry tools. */
  view(id: string): Result<{ readonly state: ProjectState; readonly harness: Harness }, CommandError>;
  /** Runs one listed tool on the overlay. A write is remembered when it succeeds; a read is not. */
  call(id: string, name: string, params: Readonly<Record<string, unknown>>, callId: string): ToolOutcome;
  /** The refusal a commit would get now, or undefined. Synchronous because the folder check is the confirmation round's own prepare. */
  check(id: string): CommandError | undefined;
  commit(id: string, turnId: string, progress?: (done: number, total: number) => void): Promise<Result<SessionCommit, CommandError>>;
  discard(id: string): Result<{ readonly session: string; readonly discarded: true }, CommandError>;
  readonly size: number;
}

function refusal(code: CommandError['code'], message: string, target: string, correctiveHint: string, details?: CommandError['details']): CommandError {
  return { code, message, target, correctiveHint, ...(details === undefined ? {} : { details }) };
}

function unknownSession(id: string): CommandError {
  return refusal('not-found', `there is no open agent session ${JSON.stringify(id)}: it was discarded, committed, idle for more than 30 minutes, or this server restarted. Nothing was written.`, id, 'open a new session.open and make the changes again');
}

function cloneForOverlay(state: ProjectState): ProjectState {
  const copy = cloneProjectState(state);
  if (state.coherence !== undefined) copy.coherence = structuredClone(state.coherence);
  return copy;
}

function nodesById(state: ProjectState): Map<string, TreeNode> {
  return new Map(state.manifest.tree.map((node) => [node.id, node]));
}

function titleOf(state: ProjectState, id: string): string {
  return nodeById(state, id)?.title ?? id;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    return `{${Object.keys(value as Record<string, unknown>).sort().map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'undefined';
}

function stringsOf(value: unknown): readonly string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
}

/** Ids minted in the overlay, replaced by the ids the replay minted live. Keys as well as values are remapped. */
function remapIds(value: unknown, ids: ReadonlyMap<string, string>): unknown {
  if (typeof value === 'string') return ids.get(value) ?? value;
  if (Array.isArray(value)) return value.map((entry) => remapIds(entry, ids));
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [ids.get(key) ?? key, remapIds(entry, ids)]));
  }
  return value;
}

function unique(values: readonly string[]): readonly string[] {
  return [...new Set(values)];
}

function changedDocuments(base: ProjectState, overlay: ProjectState): readonly string[] {
  const ids = new Set([...base.documents.keys(), ...overlay.documents.keys()]);
  return [...ids].filter((id) => {
    const before = base.documents.get(id);
    const after = overlay.documents.get(id);
    return before?.body !== after?.body || (before === undefined) !== (after === undefined);
  }).sort();
}

function documentChanges(base: ProjectState, overlay: ProjectState, doc?: string): readonly DocumentChange[] {
  return changedDocuments(base, overlay).flatMap((id) => {
    const node = nodeById(overlay, id) ?? nodeById(base, id);
    const title = node?.title ?? id;
    if (doc !== undefined && id !== doc && title !== doc) return [];
    const before = base.documents.get(id)?.body ?? '';
    const after = overlay.documents.get(id)?.body ?? '';
    const change = !base.documents.has(id) ? 'created' : !overlay.documents.has(id) ? 'deleted' : 'changed';
    return [{
      id,
      title,
      change,
      wordsBefore: countBody(before).words,
      wordsAfter: countBody(after).words,
      segments: wordDiff(before, after),
    }];
  });
}

function binderChanges(base: ProjectState, overlay: ProjectState): readonly BinderChange[] {
  const before = nodesById(base);
  const after = nodesById(overlay);
  const out: BinderChange[] = [];
  for (const [id, node] of after) {
    const old = before.get(id);
    if (old === undefined) out.push({ op: 'create', id, title: node.title });
    else {
      if (old.title !== node.title) out.push({ op: 'rename', id, title: node.title });
      if (old.parentId !== node.parentId || old.order !== node.order) out.push({ op: 'move', id, title: node.title });
    }
  }
  for (const [id, node] of before) if (!after.has(id)) out.push({ op: 'remove', id, title: node.title });
  return out.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

function codexChanges(base: ProjectState, overlay: ProjectState): readonly CodexChange[] {
  const before = new Map((base.manifest.codex ?? []).map((entry) => [entry.id, entry]));
  const after = new Map((overlay.manifest.codex ?? []).map((entry) => [entry.id, entry]));
  const out: CodexChange[] = [];
  for (const [id, entry] of after) {
    const old = before.get(id);
    if (old === undefined || canonical(old) !== canonical(entry)) {
      const attachments = canonical(old?.attachments ?? []) !== canonical(entry.attachments);
      out.push({ op: attachments && old !== undefined ? 'attach' : 'upsert', id, name: entry.name });
    }
  }
  for (const [id, entry] of before) if (!after.has(id)) out.push({ op: 'remove', id, name: entry.name });
  return out.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

function metaChanges(base: ProjectState, overlay: ProjectState): readonly MetaChange[] {
  const before = nodesById(base);
  const out: MetaChange[] = [];
  for (const node of overlay.manifest.tree) {
    const old = before.get(node.id);
    if (old === undefined) continue;
    const fields = (['synopsis', 'notes', 'status', 'label', 'keywords', 'kind', 'style', 'shot', 'dialogue', 'excludeFromCompile', 'comic', 'comicPage', 'showMeta', 'episodeMeta', 'publish'] as const).filter((field) => canonical(old[field]) !== canonical(node[field]));
    if (fields.length > 0) out.push({ id: node.id, title: node.title, fields });
  }
  return out;
}

function changesetOf(base: ProjectState, overlay: ProjectState, staged: readonly StagedCall[], doc?: string): SessionChangeset {
  return {
    documents: documentChanges(base, overlay, doc),
    binder: doc === undefined ? binderChanges(base, overlay) : [],
    codex: doc === undefined ? codexChanges(base, overlay) : [],
    meta: doc === undefined ? metaChanges(base, overlay) : [],
    other: doc === undefined ? staged.map((call) => ({ tool: call.name, summary: `${call.name} (${call.affected.length} affected)` })) : [],
  };
}

function conflictTitles(live: ProjectState, session: AgentSession): readonly string[] {
  const titles: string[] = [];
  const touched = new Set(changedDocuments(session.base, session.overlay));
  for (const change of metaChanges(session.base, session.overlay)) touched.add(change.id);
  for (const change of binderChanges(session.base, session.overlay)) touched.add(change.id);
  const liveNodes = nodesById(live);
  const baseNodes = nodesById(session.base);
  for (const id of touched) {
    const base = session.base.documents.get(id);
    const current = live.documents.get(id);
    const title = titleOf(session.base, id);
    if (base === undefined) {
      if (current !== undefined) titles.push(title);
    } else if (current === undefined || current.revision !== base.revision) {
      titles.push(title);
      continue;
    }
    const beforeNode = baseNodes.get(id);
    const liveNode = liveNodes.get(id);
    if (beforeNode !== undefined && (liveNode === undefined || canonical(beforeNode) !== canonical(liveNode))) titles.push(title);
  }
  return [...new Set(titles)].sort();
}

function conflictError(id: string, titles: readonly string[]): CommandError {
  const list = titles.map((title) => `"${title}"`).join(', ');
  return refusal(
    'revision-conflict',
    `session ${id} cannot commit because ${titles.length === 1 ? 'this document changed' : 'these documents changed'} outside the session: ${list}. Nothing was written.`,
    id,
    'read the document again, open a new session for the change, or discard this one',
    { conflicts: [...titles] } as CommandError['details'],
  );
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

export function sessionSummary(changes: SessionChangeset): string {
  const parts: string[] = [];
  const rewritten = changes.documents.filter((doc) => doc.change === 'changed').length;
  const created = changes.documents.filter((doc) => doc.change === 'created').length;
  const deleted = changes.documents.filter((doc) => doc.change === 'deleted').length;
  if (rewritten > 0) parts.push(plural(rewritten, 'scene rewritten', 'scenes rewritten'));
  if (created > 0) parts.push(plural(created, 'document created'));
  if (deleted > 0) parts.push(plural(deleted, 'document deleted'));
  const moved = changes.binder.filter((entry) => entry.op === 'move').length;
  const renamed = changes.binder.filter((entry) => entry.op === 'rename').length;
  const nodesCreated = changes.binder.filter((entry) => entry.op === 'create').length;
  const nodesRemoved = changes.binder.filter((entry) => entry.op === 'remove').length;
  if (moved > 0) parts.push(plural(moved, 'moved', 'moved'));
  if (renamed > 0) parts.push(plural(renamed, 'renamed', 'renamed'));
  if (nodesCreated > 0) parts.push(plural(nodesCreated, 'binder item created'));
  if (nodesRemoved > 0) parts.push(plural(nodesRemoved, 'binder item removed'));
  const codex = changes.codex.length;
  if (codex > 0) parts.push(plural(codex, 'codex entry updated', 'codex entries updated'));
  const meta = changes.meta.length;
  if (meta > 0) parts.push(plural(meta, 'note or synopsis changed', 'notes or synopses changed'));
  const titles = changes.documents.slice(0, 4).map((doc) => `"${doc.title}"`).join(', ');
  const suffix = titles === '' ? '' : `: ${titles}${changes.documents.length > 4 ? ', …' : ''}`;
  return `${parts.length === 0 ? 'no visible project changes' : parts.join(', ')}${suffix}`;
}

/** A table of the open overlays. It owns no folder state: the host writes, checks drift and saves. */
export function createAgentSessionTable(
  host: AgentSessionHost,
  makeHarness: (state: ProjectState) => Harness,
): AgentSessionTable {
  const sessions = new Map<string, AgentSession>();
  const sweep = (): void => {
    const at = host.now();
    for (const [id, session] of sessions) if (at - session.lastUsedAt > IDLE_MS) sessions.delete(id);
  };
  const get = (id: string): Result<AgentSession, CommandError> => {
    sweep();
    const session = sessions.get(id);
    if (session === undefined) return err(unknownSession(id));
    session.lastUsedAt = host.now();
    return ok(session);
  };

  return {
    open(purpose) {
      sweep();
      const text = purpose.trim();
      if (text === '') return err(refusal('invalid-params', 'session.open needs a purpose in plain words.', 'purpose', 'say what this unit of work is for'));
      if (text.length > 200) return err(refusal('invalid-params', 'session.open purpose is over 200 characters.', 'purpose', 'shorten the purpose'));
      if (sessions.size >= OPEN_SESSIONS_MAX) {
        return err(refusal('limit-exceeded', `at most ${OPEN_SESSIONS_MAX} agent sessions can be open at once, and ${OPEN_SESSIONS_MAX} are open now. Nothing was opened.`, 'session.open', 'commit or discard one of the open sessions, then open this one again'));
      }
      const overlay = cloneForOverlay(host.state);
      const id = `s_${randomUUID().replaceAll('-', '').slice(0, 10)}`;
      const at = host.now();
      sessions.set(id, { id, purpose: text, openedAt: at, lastUsedAt: at, base: cloneForOverlay(host.state), overlay, harness: makeHarness(overlay), staged: [] });
      return ok({ session: id, purpose: text, expiresAt: new Date(at + IDLE_MS).toISOString() });
    },

    status(id) {
      const found = get(id);
      if (!found.ok) return err(found.error);
      const session = found.value;
      const at = host.now();
      return ok({
        session: id,
        purpose: session.purpose,
        ageSeconds: Math.max(0, Math.floor((at - session.openedAt) / 1000)),
        idleExpiresInSeconds: Math.max(0, Math.ceil((IDLE_MS - (at - session.lastUsedAt)) / 1000)),
        staged: session.staged.length,
        limit: STAGED_MAX,
        conflicts: conflictTitles(host.state, session),
      });
    },

    diff(id, doc) {
      const found = get(id);
      if (!found.ok) return err(found.error);
      return ok(changesetOf(found.value.base, found.value.overlay, found.value.staged, doc));
    },

    view(id) {
      const found = get(id);
      if (!found.ok) return err(found.error);
      return ok({ state: found.value.overlay, harness: found.value.harness });
    },

    call(id, name, params, callId) {
      const found = get(id);
      if (!found.ok) return err(found.error) as ToolOutcome;
      const session = found.value;
      const listing = session.harness.tools().find((tool) => tool.name === name);
      const write = listing?.risk === 'write-auto' || listing?.risk === 'write-confirm';
      if (write && name === 'export.compile') {
        return err(refusal('permission-denied', 'export.compile cannot run inside an agent session: compiling staged text would write exports/ before the commit. Nothing was written.', name, 'commit the session first, then compile the project')) as ToolOutcome;
      }
      if (write && session.staged.length >= STAGED_MAX) {
        return err(refusal('limit-exceeded', `an agent session can stage at most ${STAGED_MAX} write calls, and this one already holds ${STAGED_MAX}. Nothing was written.`, name, 'commit or discard the session before making more changes')) as ToolOutcome;
      }
      const turn = `session:${id}`;
      const beforeNodeIds = new Set(session.overlay.manifest.tree.map((node) => node.id));
      const outcome = session.harness.call({ name, callId, params }, { turnId: turn, permission: { confirmed: true } });
      session.harness.endTurn(turn);
      if (write && outcome.ok) {
        session.staged.push({
          name,
          params: structuredClone(params) as Readonly<Record<string, unknown>>,
          callId,
          affected: outcome.value.affected.map((entry) => entry.nodeId),
          createdNodes: outcome.value.affected.map((entry) => entry.nodeId).filter((affectedId) => !beforeNodeIds.has(affectedId)),
          created: stringsOf((outcome.value.data as Record<string, unknown> | undefined)?.['created']),
        });
      }
      return outcome;
    },

    check(id) {
      const found = get(id);
      if (!found.ok) return found.error;
      const conflicts = conflictTitles(host.state, found.value);
      return conflicts.length === 0 ? undefined : conflictError(id, conflicts);
    },

    async commit(id, turnId, progress) {
      const found = get(id);
      if (!found.ok) return err(found.error);
      const session = found.value;
      const conflicts = conflictTitles(host.state, session);
      if (conflicts.length > 0) return err(conflictError(id, conflicts));
      const changes = changesetOf(session.base, session.overlay, session.staged);
      if (session.staged.length === 0) {
        sessions.delete(id);
        return ok({ session: id, staged: 0, changeset: changes });
      }
      host.assertWritable();
      const turn = externalTurn(turnId);
      const before = host.harness.log.length;
      let failureError: CommandError | undefined;
      let undoGroupId: string | undefined;
      try {
        let done = 0;
        progress?.(0, session.staged.length);
        const ids = new Map<string, string>();
        for (const call of session.staged) {
          const beforeNodeIds = new Set(host.state.manifest.tree.map((node) => node.id));
          const outcome = host.window.within('mcp', () =>
            host.harness.call({ name: call.name, callId: call.callId, params: remapIds(structuredClone(call.params), ids) as Record<string, unknown> }, { turnId: turn, permission: { confirmed: true } }),
          );
          if (outcome.ok) {
            // Creation commands mint fresh ids again on replay. Map them by the nodes the two runs reported, so a later staged
            // call that targets the overlay's id targets the live node instead. Existing-node ids never enter the map.
            const oldNodes = unique(call.createdNodes);
            const newNodes = unique(outcome.value.affected.map((entry) => entry.nodeId).filter((affectedId) => !beforeNodeIds.has(affectedId)));
            // Pair only a complete, ordered creation list. A count mismatch means the live run created a different shape;
            // leaving the overlay id unmapped makes a later use fail loudly instead of redirecting it to a guessed node.
            if (oldNodes.length === newNodes.length) {
              for (let index = 0; index < oldNodes.length; index += 1) {
                const oldId = oldNodes[index];
                const newId = newNodes[index];
                if (oldId !== undefined && newId !== undefined) ids.set(oldId, newId);
              }
            }
            const created = stringsOf((outcome.value.data as Record<string, unknown> | undefined)?.['created']);
            for (let index = 0; index < Math.min(call.created.length, created.length); index += 1) {
              const oldId = call.created[index];
              const newId = created[index];
              if (oldId !== undefined && newId !== undefined) ids.set(oldId, newId);
            }
          }
          if (!outcome.ok) {
            failureError = outcome.error;
            undoGroupId ??= typeof outcome.error.details?.['undoGroupId'] === 'string' ? outcome.error.details['undoGroupId'] : undefined;
            break;
          }
          undoGroupId ??= outcome.value.undoGroupId;
          done += 1;
          progress?.(done, session.staged.length);
        }
      } finally {
        host.harness.endTurn(turn);
      }
      if (failureError !== undefined) {
        if (undoGroupId !== undefined) {
          const undone = host.harness.undo.undo(undoGroupId);
          if (!undone.ok || undone.value.failures.length > 0) {
            throw new Error(`the session commit failed after writes were applied, and restoring them failed: ${failureError.message}`);
          }
        }
        return err(refusal(failureError.code, `the session was not committed: ${failureError.message}`, id, failureError.correctiveHint ?? 'inspect the session diff, then commit it again or discard it', failureError.details));
      }
      await host.save(before);
      sessions.delete(id);
      return ok({ session: id, staged: session.staged.length, ...(undoGroupId === undefined ? {} : { undoGroupId }), changeset: changes });
    },

    discard(id) {
      const found = get(id);
      if (!found.ok) return err(found.error);
      sessions.delete(id);
      return ok({ session: id, discarded: true });
    },

    get size() {
      sweep();
      return sessions.size;
    },
  };
}
