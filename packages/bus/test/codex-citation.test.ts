/**
 * `codex.upsert`'s citation line (halls.md §4.3, csl.md §14): the bibliography fields a `source` entry is cited by, patched by key with
 * `null` clearing one. The field is in the op's closed key set, each key is the type the entry stores, and a key a `[@key]` cannot name
 * is refused with the character set it must use.
 */
import { describe, expect, it } from 'vitest';

import { COMMAND_REGISTRY, type CommandError, type Result } from '../src/index.js';
import { CODEX_ENTRY, makeSnapshot } from './fixtures.js';

function validate(params: unknown): Result<unknown, CommandError> {
  return COMMAND_REGISTRY['codex.upsert'].descriptor.validate(params, makeSnapshot());
}

function accepted(result: Result<unknown, CommandError>): Record<string, unknown>[] {
  if (!result.ok) throw new Error(`expected an acceptance, got ${JSON.stringify(result.error)}`);
  return (result.value as { entries: Record<string, unknown>[] }).entries;
}

function failuresOf(result: Result<unknown, CommandError>): { target: string; message: string; correctiveHint?: string }[] {
  if (result.ok) throw new Error('expected a refusal, got an acceptance');
  return (result.error.details?.['failures'] ?? []) as { target: string; message: string; correctiveHint?: string }[];
}

describe('codex.upsert citation', () => {
  it('accepts a full line and keeps it in the narrowed op', () => {
    const citation = { bibliographyKey: 'example2021', type: 'book', authors: ['Ada Example'], year: 2021, title: 'A Book', publisher: 'Molehill' };
    const [op] = accepted(validate({ entries: [{ action: 'update', id: CODEX_ENTRY, citation }] }));
    expect(op?.['citation']).toEqual(citation);
  });

  it('accepts a patch of one key, and null to clear one', () => {
    const [op] = accepted(validate({ entries: [{ action: 'update', id: CODEX_ENTRY, citation: { year: null } }] }));
    expect(op?.['citation']).toEqual({ year: null });
  });

  it('refuses a field the line does not carry, naming it', () => {
    const failures = failuresOf(validate({ entries: [{ action: 'update', id: CODEX_ENTRY, citation: { bibkey: 'x' } }] }));
    expect(failures.map((failure) => failure.target)).toEqual(['entries[0]']);
    expect(failures[0]?.message).toContain('"bibkey"');
    // The list of fields it may carry is the correction, so a writer is told what to type instead.
    expect(failures[0]?.correctiveHint).toContain('bibliographyKey');
  });

  it('refuses a key a [@key] cannot name, with the character set it may use', () => {
    const failures = failuresOf(validate({ entries: [{ action: 'update', id: CODEX_ENTRY, citation: { bibliographyKey: 'a key with spaces' } }] }));
    expect(failures.map((failure) => failure.target)).toEqual(['entries[0]']);
    expect(failures[0]?.message).toContain('holds a character a citation cannot name');
    expect(failures[0]?.correctiveHint).toContain('letters, digits');
  });

  it('refuses a blank key, an unknown item type, an impossible year, a blank author and an over-long title', () => {
    const messages = (citation: Record<string, unknown>): string[] =>
      failuresOf(validate({ entries: [{ action: 'update', id: CODEX_ENTRY, citation }] })).map((failure) => failure.message);
    expect(messages({ bibliographyKey: '   ' })[0]).toContain('bibliographyKey');
    expect(messages({ type: 'podcast' })[0]).toContain('type must be one of');
    expect(messages({ year: 0 })[0]).toContain('year');
    expect(messages({ year: 2.5 })[0]).toContain('year');
    expect(messages({ authors: ['  '] })[0]).toContain('authors[0]');
    expect(messages({ title: 'x'.repeat(2001) })[0]).toContain('title');
  });

  it('accepts each item type the halls’ styles render', () => {
    for (const type of ['book', 'article-journal', 'chapter', 'report', 'thesis', 'webpage', 'legal_case', 'legislation']) {
      expect(accepted(validate({ entries: [{ action: 'update', id: CODEX_ENTRY, citation: { type } }] }))[0]?.['citation']).toEqual({ type });
    }
  });
});
