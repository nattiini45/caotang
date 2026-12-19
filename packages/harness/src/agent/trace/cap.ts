/**
 * The trace store's bounds and byte arithmetic — agent-harness §5.2: the caps that prune it (the newest turns, the JSON
 * bytes held, the 64 KB cap on one record) and the helpers that measure and cut a record to its byte budget.
 *
 * `trace/store.ts` applies `fit` to every record it keeps and drops whole turns under `TRACE_LIMITS`; `trace/gateway.ts`
 * records a reasoning payload as `rawBytes`. Everything here is pure UTF-8 JSON byte counting; `trace.ts` re-exports
 * the cap constants.
 */

import { isRecord } from '../../util.js';

export const TRACE_MAX_TURNS = 25;
export const TRACE_MAX_BYTES = 16 * 1024 * 1024;
export const TRACE_RECORD_CAP = 64 * 1024;
/** A stand-in for the largest `truncated.chars`, so the room the fields added after the cut take is counted in the cap. */
export const ENVELOPE_CHARS = 999_999_999;

/** The store's bounds: the newest turns kept, the bytes its JSON may hold, and the cap on one record. */
export interface TraceLimits {
  readonly maxTurns: number;
  readonly maxBytes: number;
  readonly recordCap: number;
}

/** The documented caps, used when a store overrides none of them. */
export const TRACE_LIMITS: TraceLimits = { maxTurns: TRACE_MAX_TURNS, maxBytes: TRACE_MAX_BYTES, recordCap: TRACE_RECORD_CAP };

const encoder = new TextEncoder();
const bytesOf = (text: string): number => encoder.encode(text).length;

interface Leaf {
  readonly parent: Record<string, unknown> | unknown[];
  readonly key: string | number;
  readonly length: number;
}

function leavesOf(value: unknown, out: Leaf[]): void {
  if (Array.isArray(value)) {
    value.forEach((item, key) => {
      if (typeof item === 'string') out.push({ parent: value, key, length: item.length });
      else leavesOf(item, out);
    });
  } else if (isRecord(value)) {
    for (const [key, item] of Object.entries(value)) {
      if (typeof item === 'string') out.push({ parent: value, key, length: item.length });
      else leavesOf(item, out);
    }
  }
}

/** The bytes a string takes in JSON, quotes left out. */
const leafBytes = (text: string): number => bytesOf(JSON.stringify(text)) - 2;

/** The longest start of `text` that takes at most `budget` bytes in JSON, never ending in half a surrogate pair. */
function cutToBytes(text: string, budget: number): string {
  if (budget <= 0) return '';
  let low = 0;
  let high = Math.min(text.length, budget);
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (leafBytes(text.slice(0, mid)) <= budget) low = mid;
    else high = mid - 1;
  }
  const last = text.charCodeAt(low - 1);
  if (last >= 0xd800 && last <= 0xdbff) low -= 1;
  return text.slice(0, low);
}

/**
 * Cuts the longest texts of a record until it serialises within `cap` bytes, and returns how many characters it cut. The record must
 * be one this module owns (a copy), since it is edited in place.
 */
export function fit(record: Record<string, unknown>, cap: number): number {
  let size = bytesOf(JSON.stringify(record));
  if (size <= cap) return 0;
  const leaves: Leaf[] = [];
  leavesOf(record, leaves);
  leaves.sort((a, b) => b.length - a.length);
  let cut = 0;
  for (const leaf of leaves) {
    if (size <= cap) break;
    const parent = leaf.parent as Record<string | number, unknown>;
    const text = parent[leaf.key] as string;
    const before = leafBytes(text);
    const next = cutToBytes(text, before - (size - cap));
    cut += text.length - next.length;
    size -= before - leafBytes(next);
    parent[leaf.key] = next;
  }
  return cut;
}

export const utf8 = (value: unknown): number => bytesOf(JSON.stringify(value) ?? '');

/** A provider's opaque reasoning payload measured in JSON bytes, or 0 when it cannot be serialised. */
export function rawBytes(raw: unknown): number {
  try {
    return utf8(raw);
  } catch {
    return 0;
  }
}
