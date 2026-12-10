/**
 * codex.md §2's closed enums and their load-time coercions: one implementation of each rule, called by the manifest path
 * (validate-codex.ts) and the redundancy-file path (codex-file.ts) alike, so a rebuilt entry obeys the rules the manifest does.
 *
 * The bus's descriptors refuse an unknown enum at the command boundary; these coerce on load (§2: "coerce … + warning").
 * The limits have their one home in `@caotang/bus`.
 */

import type { CodexIncludePolicy } from './manifest.js';

/** codex.md §2's closed `includePolicy` enum, in §2's order. */
export const CODEX_INCLUDE_POLICIES = ['always', 'detected', 'manual', 'never'] as const;

/** codex.md §2's closed `type` enum for v0.1 ("custom types = v0.2"). */
export const CODEX_TYPES = ['character', 'location', 'object', 'lore', 'subplot', 'other', 'source', 'term', 'authority'] as const;

/** codex.md §2's closed `origin` enum. */
export const CODEX_ORIGINS = ['manual', 'agent', 'import'] as const;

/** CodexEntry.origin, kept as a named type so a caller cannot widen it by accident. */
export type CodexOrigin = (typeof CODEX_ORIGINS)[number];

/** A coercion and whether it happened: the manifest path warns on it, the file path only notes it. */
export interface CodexCoercion<T> {
  readonly value: T;
  readonly coerced: boolean;
}

/** codex.md §2: an unknown `includePolicy` becomes `'detected'`, never `'manual'`, which only a human attaching it by hand earns. */
export function coerceIncludePolicy(raw: unknown): CodexCoercion<CodexIncludePolicy> {
  if (typeof raw === 'string' && (CODEX_INCLUDE_POLICIES as readonly string[]).includes(raw)) {
    return { value: raw as CodexIncludePolicy, coerced: false };
  }
  return { value: 'detected', coerced: true };
}

/**
 * codex.md §2: an unknown `origin` becomes `'agent'`: an unrecognised provenance is not evidence a human wrote it. An absent
 * origin is `'manual'` (project-format §2), a stated default that is not this function's business.
 */
export function coerceOrigin(raw: unknown): CodexCoercion<CodexOrigin> {
  if (typeof raw === 'string' && (CODEX_ORIGINS as readonly string[]).includes(raw)) {
    return { value: raw as CodexOrigin, coerced: false };
  }
  return { value: 'agent', coerced: true };
}

/**
 * codex.md §2's `type`: an unknown type is a future type and is kept. Only a missing or empty value becomes `'other'`, which
 * is also what `codex.upsert` writes for an unspecified type.
 */
export function coerceType(raw: unknown): CodexCoercion<string> {
  if (typeof raw === 'string' && raw !== '') return { value: raw, coerced: false };
  return { value: 'other', coerced: true };
}

/**
 * The first way a citation's offsets or timestamp break codex.md §2's `EntrySource`, or `undefined`. Only a present field is
 * judged (an older manifest has none): a whole offset ≥ 0, `to ≥ from`, an ISO-8601 time. Both codex readers call it.
 */
export function citationOffsetProblem(citation: {
  readonly from?: unknown;
  readonly to?: unknown;
  readonly extractedAt?: unknown;
}): string | undefined {
  const { from, to, extractedAt } = citation;
  if (from !== undefined && (typeof from !== 'number' || !Number.isInteger(from) || from < 0)) {
    return `from must be a whole offset ≥ 0, got ${JSON.stringify(from) ?? String(from)}`;
  }
  if (to !== undefined) {
    const floor = typeof from === 'number' ? from : 0;
    if (typeof to !== 'number' || !Number.isInteger(to) || to < floor) {
      return `to must be a whole offset ≥ ${floor}, got ${JSON.stringify(to) ?? String(to)}`;
    }
  }
  if (extractedAt !== undefined && (typeof extractedAt !== 'string' || Number.isNaN(Date.parse(extractedAt)))) {
    return `extractedAt must be an ISO-8601 time, got ${JSON.stringify(extractedAt) ?? String(extractedAt)}`;
  }
  return undefined;
}