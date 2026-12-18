/**
 * `packages/bus/test/outcome.ts` — the small readers over a `Result` and a refusal that
 * the descriptor suites share.
 *
 * `codeOf` turns a validate result into the refusal code a table asserts; `failuresOf`
 * unwraps a per-op refusal's `details.failures` (command-bus.md §2's list); `accepted`
 * reads the narrowed ops out of a `codex.upsert` acceptance; and `expectRefusalFields`
 * checks the fields a table row names (`code`, `message`, `hint`, `hintIs`, `target`).
 * Each keeps the strictness of the local copy it replaced: a missing acceptance or refusal
 * fails the test rather than returning something empty silently.
 */

import { expect } from 'vitest';
import type { CommandError, PerOpFailure, Result } from '../src/index.js';

/** The refusal code a validate result carries, or `undefined` when it accepted. */
export function codeOf(result: { ok: boolean; error?: { code: string } }): string | undefined {
  return result.ok ? undefined : result.error?.code;
}

/** The per-op failures a batch refusal lists; the test fails if the result was an acceptance. */
export function failuresOf(result: Result<unknown, CommandError>): PerOpFailure[] {
  expect(result.ok).toBe(false);
  if (result.ok) return [];
  return (result.error.details?.['failures'] as PerOpFailure[] | undefined) ?? [];
}

/** The narrowed ops of a `codex.upsert` acceptance; throws if the result was a refusal. */
export function accepted(result: Result<unknown, CommandError>): Record<string, unknown>[] {
  if (!result.ok) throw new Error(`expected an acceptance, got ${JSON.stringify(result.error)}`);
  return (result.value as { entries: Record<string, unknown>[] }).entries;
}

/** What a refusal must say: `message` and `hint` are substrings, `hintIs` the whole hint. */
export interface ExpectedRefusal {
  readonly code?: CommandError['code'];
  readonly message?: string | readonly string[];
  readonly hint?: string;
  readonly hintIs?: string;
  readonly target?: string;
}

/** Check every field a table row names; a field left out is not checked. */
export function expectRefusalFields(error: CommandError, expected: ExpectedRefusal): void {
  if (expected.code !== undefined) expect(error.code).toBe(expected.code);
  for (const part of [expected.message ?? []].flat()) expect(error.message).toContain(part);
  if (expected.hint !== undefined) expect(error.correctiveHint).toContain(expected.hint);
  if (expected.hintIs !== undefined) expect(error.correctiveHint).toBe(expected.hintIs);
  if (expected.target !== undefined) expect(error.target).toBe(expected.target);
}
