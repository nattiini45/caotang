import { type RunRow } from './run-log-store.js';
import { runStatusTable } from './run-status.js';
import { isRecord } from '@caotang/ids';
import {
  AGENT_SESSION_PROJECT_INDEX, AGENT_SESSION_STORE, PROJECT_STORE, ProjectNotFoundError,
  RUN_EVENT_RUN_INDEX, RUN_EVENT_STORE, RUN_STORE, pastRetention, type LogRetention, type RuntimeStore,
} from './schema.js';
import { deleteByIndex, getAllByIndex, guarded, readByIndex, transact } from './transact.js';

/** The reserved key of the no-project home conversation. It has no project row; its rows are history only. */
export const HOME_AGENT_SESSION_PROJECT_ID = 'p_home';

export interface AgentSessionTurnRef {
  readonly runId: string;
  readonly role: 'chat' | 'drafting' | 'background';
  readonly rewound?: boolean;
  readonly restoredAt?: number;
  readonly restoredFromStep?: number;
}

export interface SessionSummary {
  readonly version: 1;
  readonly covers: { readonly from: string; readonly to: string; readonly turns: number };
  readonly text: string;
  readonly origin: 'auto' | 'manual';
  readonly focus?: string;
  readonly external: boolean;
  readonly readPolicy?: string;
  readonly editedAt?: number;
}

export interface AgentSessionRow {
  readonly projectId: string;
  readonly sessionId: string;
  readonly formatVersion: 1;
  readonly title: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly active: boolean;
  readonly turns: readonly AgentSessionTurnRef[];
  readonly nextTurn?: Readonly<Partial<Record<AgentSessionTurnRef['role'], number>>>;
  readonly summaries?: Readonly<Partial<Record<AgentSessionTurnRef['role'], SessionSummary>>>;
  readonly forkedFrom?: { readonly sessionId: string; readonly turnSeq: number };
}

export type AgentSessionRetention = LogRetention;

export const DEFAULT_AGENT_SESSION_RETENTION: AgentSessionRetention = Object.freeze({ days: 30, count: 50 });

const SUMMARY_ROLES: readonly string[] = ['chat', 'drafting', 'background'];
const nonBlank = (value: unknown): boolean => typeof value === 'string' && value.trim() !== '';
const absentOr = (value: unknown, check: (present: unknown) => boolean): boolean => value === undefined || check(value);

function validSummary(summary: unknown): boolean {
  if (!isRecord(summary)) return false;
  const span = summary['covers'];
  if (!isRecord(span)) return false;
  return summary['version'] === 1 && nonBlank(summary['text']) &&
    (summary['origin'] === 'auto' || summary['origin'] === 'manual') && typeof summary['external'] === 'boolean' &&
    absentOr(summary['focus'], (focus) => typeof focus === 'string') &&
    absentOr(summary['editedAt'], (at) => typeof at === 'number' && Number.isFinite(at) && at >= 0) &&
    absentOr(summary['readPolicy'], (policy) => typeof policy === 'string' && /^[a-f0-9]{64}$/.test(policy)) &&
    nonBlank(span['from']) && nonBlank(span['to']) && Number.isSafeInteger(span['turns']) && (span['turns'] as number) > 0;
}

const settled = (run: RunRow): boolean => runStatusTable.final.includes(run.status);

function byUpdated(a: AgentSessionRow, b: AgentSessionRow): number {
  return b.updatedAt - a.updatedAt || (a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0);
}

export function readAgentSessions(store: RuntimeStore, projectId: string): Promise<AgentSessionRow[]> {
  return readByIndex<AgentSessionRow>(store, AGENT_SESSION_STORE, AGENT_SESSION_PROJECT_INDEX, projectId, byUpdated);
}

function persistSession(store: RuntimeStore, row: AgentSessionRow, turn?: { runId: string; presentation: unknown }): Promise<void> {
  return transact<void>(store.db, [PROJECT_STORE, RUN_STORE, AGENT_SESSION_STORE], 'readwrite', (tx, done, fail) => {
    const project = tx.objectStore(PROJECT_STORE).get(row.projectId);
    project.onsuccess = guarded(fail, () => {
      if (project.result === undefined && row.projectId !== HOME_AGENT_SESSION_PROJECT_ID) throw new ProjectNotFoundError(row.projectId);
      if (row.formatVersion !== 1) throw new Error('unsupported agent session version');
      if (row.nextTurn !== undefined && Object.values(row.nextTurn).some((value) => !Number.isSafeInteger(value) || value <= 0)) throw new Error('agent session counters need positive whole numbers');
      if (row.summaries !== undefined && (typeof row.summaries !== 'object' || row.summaries === null || Object.entries(row.summaries).some(([role, summary]) => !SUMMARY_ROLES.includes(role) || !validSummary(summary)))) throw new Error('invalid agent session summary');
      if (turn !== undefined && !row.turns.some((ref) => ref.runId === turn.runId)) throw new Error('the settled turn must be referenced by its session');
      const runs = tx.objectStore(RUN_STORE);
      const ids = [...new Set(row.turns.map((ref) => ref.runId))];
      let left = ids.length;
      const write = (): void => {
        getAllByIndex<AgentSessionRow>(tx, AGENT_SESSION_STORE, AGENT_SESSION_PROJECT_INDEX, row.projectId, fail, (rows, sessions) => {
          if (row.active) {
            for (const prior of rows) {
              if (prior.active && prior.sessionId !== row.sessionId) sessions.put({ ...prior, active: false } satisfies AgentSessionRow);
            }
          }
          sessions.put(row);
          done();
        });
      };
      if (left === 0) write();
      for (const id of ids) {
        const request = runs.get(id);
        request.onsuccess = guarded(fail, () => {
          const run = request.result as RunRow | undefined;
          if (run === undefined || run.projectId !== row.projectId) throw new Error(`run "${id}" does not belong to project "${row.projectId}"`);
          if (!settled(run)) throw new Error(`run "${id}" has not settled`);
          if (turn?.runId === id) runs.put({ ...run, presentation: turn.presentation } satisfies RunRow);
          left -= 1;
          if (left === 0) write();
        });
      }
    });
  });
}

export function saveAgentSession(store: RuntimeStore, row: AgentSessionRow): Promise<void> {
  return persistSession(store, row);
}

export function settleAgentSessionTurn(store: RuntimeStore, row: AgentSessionRow, runId: string, presentation: unknown): Promise<void> {
  return persistSession(store, row, { runId, presentation });
}

export async function agentSessionReferences(store: RuntimeStore, projectId: string, runId: string): Promise<number> {
  const rows = await readByIndex<AgentSessionRow>(store, AGENT_SESSION_STORE, AGENT_SESSION_PROJECT_INDEX, projectId);
  return rows.filter((row) => row.turns.some((ref) => ref.runId === runId)).length;
}

export function deleteRunRecords(tx: IDBTransaction, runId: string, fail: (error: unknown) => void): void {
  tx.objectStore(RUN_STORE).delete(runId);
  deleteByIndex(tx, RUN_EVENT_STORE, RUN_EVENT_RUN_INDEX, runId, fail);
}

function removeSessions(tx: IDBTransaction, projectId: string, rows: readonly AgentSessionRow[], removed: readonly AgentSessionRow[], fail: (error: unknown) => void): void {
  const sessions = tx.objectStore(AGENT_SESSION_STORE);
  const removedIds = new Set(removed.map((row) => row.sessionId));
  const retainedRuns = new Set(rows.filter((row) => !removedIds.has(row.sessionId)).flatMap((row) => row.turns.map((ref) => ref.runId)));
  const candidates = new Set(removed.flatMap((row) => row.turns.map((ref) => ref.runId)));
  for (const row of removed) sessions.delete([projectId, row.sessionId]);
  for (const runId of candidates) {
    if (retainedRuns.has(runId)) continue;
    const request = tx.objectStore(RUN_STORE).get(runId);
    request.onsuccess = guarded(fail, () => {
      const run = request.result as RunRow | undefined;
      if (run?.projectId === projectId && settled(run)) deleteRunRecords(tx, runId, fail);
    });
  }
}

export function removeAgentSession(store: RuntimeStore, projectId: string, sessionId: string): Promise<void> {
  return transact<void>(store.db, [AGENT_SESSION_STORE, RUN_STORE, RUN_EVENT_STORE], 'readwrite', (tx, done, fail) => {
    getAllByIndex<AgentSessionRow>(tx, AGENT_SESSION_STORE, AGENT_SESSION_PROJECT_INDEX, projectId, fail, (rows) => {
      removeSessions(tx, projectId, rows, rows.filter((row) => row.sessionId === sessionId), fail);
      done();
    });
  });
}

export function planAgentSessionEviction(rows: readonly AgentSessionRow[], now: number, keep: AgentSessionRetention = DEFAULT_AGENT_SESSION_RETENTION): AgentSessionRow[] {
  if (!Number.isFinite(now)) throw new Error('agent session retention needs a finite clock');
  if (!Number.isSafeInteger(keep.days) || keep.days <= 0 || !Number.isSafeInteger(keep.count) || keep.count <= 0) throw new Error('agent session retention needs positive whole-number days and count');
  const ordered = [...rows].sort((a, b) => Number(b.active) - Number(a.active) || byUpdated(a, b));
  return pastRetention(ordered, now, keep).filter((row) => !(row === ordered[0] && row.active));
}

export function pruneAgentSessions(store: RuntimeStore, projectId: string, now: number, keep: AgentSessionRetention = DEFAULT_AGENT_SESSION_RETENTION): Promise<number> {
  return transact<number>(store.db, [AGENT_SESSION_STORE, RUN_STORE, RUN_EVENT_STORE], 'readwrite', (tx, done, fail) => {
    getAllByIndex<AgentSessionRow>(tx, AGENT_SESSION_STORE, AGENT_SESSION_PROJECT_INDEX, projectId, fail, (rows) => {
      const removed = planAgentSessionEviction(rows, now, keep);
      removeSessions(tx, projectId, rows, removed, fail);
      done(removed.length);
    });
  });
}
