/**
 * The per-turn observation table — sources-and-evidence.md §5.1. A citation may only rest on a passage
 * the turn actually read, so `source.read` and `source.search` record what they returned here, keyed by
 * turn: `{sourceId, page, from, to}` — the span of the page's joined projection text the model was shown.
 * `source.cite` refuses a range no observation covers, naming the read that fixes it.
 *
 * The table is dropped when the turn ends and rebuilt when a run is resumed: the conversation a resume
 * rebuilds carries every read and search result verbatim, so `observationsFromMessages` derives the same
 * rows again and nothing is persisted beyond the log the turn already writes.
 *
 * Nothing here touches the artifact filesystem or the host: the module is pure harness, safe on either
 * side of the worker boundary. It is imported only by the lazy harness and its ports, never by the row
 * specs the worker registry carries (lazy-by-default).
 */

import type { ChatMessage } from '@caotang/gateway';

/** One observed passage: the span of one page's joined projection text the turn was shown, 1-based page as the reader counts it. */
export interface SourceObservation {
  readonly sourceId: string;
  readonly page: number;
  readonly from: number;
  readonly to: number;
}

export interface ObservationTable {
  /** Records observations of a turn. Duplicates collapse: a second read of the same span changes nothing. */
  readonly record: (turnId: string, observations: readonly SourceObservation[]) => void;
  readonly of: (turnId: string) => readonly SourceObservation[];
  readonly forget: (turnId: string) => void;
}

export function createObservationTable(): ObservationTable {
  const byTurn = new Map<string, SourceObservation[]>();
  return {
    record(turnId, observations) {
      if (observations.length === 0) return;
      const rows = byTurn.get(turnId) ?? [];
      for (const observation of observations) {
        if (!rows.some((row) => row.sourceId === observation.sourceId && row.page === observation.page && row.from === observation.from && row.to === observation.to)) {
          rows.push(observation);
        }
      }
      byTurn.set(turnId, rows);
    },
    of: (turnId) => byTurn.get(turnId) ?? [],
    forget(turnId) {
      byTurn.delete(turnId);
    },
  };
}

/** Whether an observation of the turn covers the whole of `[from, to)` on that page of that source. */
export function covers(observations: readonly SourceObservation[], sourceId: string, page: number, from: number, to: number): boolean {
  return observations.some((row) => row.sourceId === sourceId && row.page === page && row.from <= from && row.to >= to);
}

/* ------------------------------------------------------------------ *
 * Derivation from a rebuilt conversation
 * ------------------------------------------------------------------ */

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function spanOf(value: unknown): SourceObservation | undefined {
  if (!isRecord(value)) return undefined;
  const { sourceId, page, from, to } = value;
  if (typeof sourceId !== 'string' || typeof page !== 'number' || typeof from !== 'number' || typeof to !== 'number') return undefined;
  return { sourceId, page, from, to };
}

/**
 * The observations a tool result carries, read structurally: a `source.read` result is `{sourceId, spans}`,
 * a `source.search` result is `{hits}`. The wrap the wire adds (`{ok, data}`) is peeled here, and a payload
 * that matches neither shape — or fails to parse — carries nothing, never an error.
 */
function observationsOfPayload(payload: unknown): SourceObservation[] {
  if (!isRecord(payload)) return [];
  const data = isRecord(payload['data']) ? payload['data'] : payload;
  const sourceId = typeof data['sourceId'] === 'string' ? data['sourceId'] : undefined;
  if (sourceId !== undefined && Array.isArray(data['spans'])) {
    return data['spans'].flatMap((span) => {
      if (!isRecord(span)) return [];
      const row = spanOf({ ...span, sourceId });
      return row === undefined ? [] : [row];
    });
  }
  if (Array.isArray(data['hits'])) {
    return data['hits'].flatMap((hit) => {
      const row = spanOf(hit);
      return row === undefined ? [] : [row];
    });
  }
  return [];
}

function textOf(content: ChatMessage['content']): string {
  return typeof content === 'string' ? content : '';
}

/**
 * The observations a conversation carries: every successful `source.read` and `source.search` tool result,
 * as the model was shown it. Used to rebuild the table when a run is resumed — the log needs no rows of its
 * own for them because the conversation already is the record.
 */
export function observationsFromMessages(messages: readonly ChatMessage[]): SourceObservation[] {
  const out: SourceObservation[] = [];
  for (const message of messages) {
    if (message.role !== 'tool' || message.isError === true) continue;
    const text = textOf(message.content);
    if (text === '') continue;
    // A native result is one JSON document on one line; hook notes follow it under a line of their own,
    // so the first line is the result either way. A parse failure only means "not a source read".
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      try {
        parsed = JSON.parse(text.slice(0, text.indexOf('\n')));
      } catch {
        continue;
      }
    }
    out.push(...observationsOfPayload(parsed));
  }
  return out;
}
