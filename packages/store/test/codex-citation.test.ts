/**
 * A codex `source` entry's bibliography line (halls.md §4.3, csl.md §14): the `citation` block that `[@key]` resolves against. The field
 * is additive, so an entry without it reads as none and is written exactly as before, and a field of the wrong type is dropped with a
 * note rather than failing the load.
 */

import { describe, expect, it } from 'vitest';

import {
  createEmptyManifest,
  formatCodexFrontMatter,
  parseCodexFile,
  serializeManifest,
  validateManifest,
  type CodexEntry,
  type CodexFrontMatter,
  type Manifest,
} from '../src/index.js';
import { codexEntry, storeHarness } from '../src/testing.js';

const PAPER = 'c_7K2QX9M4A1';

const CITATION = {
  bibliographyKey: 'example2021',
  type: 'book',
  authors: ['Ada Example'],
  year: 2021,
  title: 'The Harbour and Its Keepers',
  publisher: 'Molehill Press',
};

function frontMatter(overrides: Partial<CodexFrontMatter> = {}): CodexFrontMatter {
  return {
    id: PAPER,
    name: 'The Harbour and Its Keepers',
    type: 'source',
    includePolicy: 'detected',
    caseSensitive: false,
    aliases: [],
    exclude: [],
    attachments: [],
    keywords: [],
    origin: 'manual',
    sources: [],
    ...overrides,
  };
}

function entry(overrides: Partial<CodexEntry> = {}): CodexEntry {
  return codexEntry({ id: PAPER, name: 'The Harbour and Its Keepers', type: 'source', description: 'A history of the harbour.', ...overrides });
}

function manifestWith(codex: CodexEntry): Manifest {
  const manifest = createEmptyManifest('The Lighthouse Keeper', new Date('2026-10-01T09:00:00.000Z'));
  manifest.codex = [codex];
  return manifest;
}

/** A written manifest whose entry's citation a hand edit replaced, through the load. The writer never holds such a value. */
function loadHandEdited(citation: unknown) {
  const raw = JSON.parse(serializeManifest(manifestWith(entry({ citation: CITATION })))) as { codex: Record<string, unknown>[] };
  raw.codex[0]!['citation'] = citation;
  return validateManifest(raw);
}

describe('the citation line in the redundancy file', () => {
  it('keeps every field through a format and parse round trip', () => {
    const text = formatCodexFrontMatter(frontMatter({ citation: CITATION }));
    const parsed = parseCodexFile(`${text}A history of the harbour.\n`);
    expect(parsed.frontMatter.citation).toEqual(CITATION);
    expect(parsed.coercions).toEqual([]);
  });

  it('writes no key for an entry with no line, so an older file is unchanged', () => {
    const text = formatCodexFrontMatter(frontMatter());
    expect(text).not.toContain('citation');
    expect(parseCodexFile(`${text}A history.\n`).frontMatter.citation).toBeUndefined();
  });

  it('places the key after visualRefs and before origin, in the fixed key order', () => {
    const text = formatCodexFrontMatter(frontMatter({ citation: CITATION }));
    expect(text.indexOf('keywords:')).toBeLessThan(text.indexOf('citation:'));
    expect(text.indexOf('citation:')).toBeLessThan(text.indexOf('origin:'));
  });

  it('notes a citation that is not a JSON object rather than failing the file', () => {
    const parsed = parseCodexFile(`---\nid: ${PAPER}\nname: X\ntype: source\ncitation: "not an object"\n---\nBody.\n`);
    expect(parsed.frontMatter.citation).toBeUndefined();
    expect(parsed.coercions.some((note) => note.includes('citation'))).toBe(true);
  });
});

describe('the citation line in the manifest', () => {
  it('round-trips the block through the serializer and the load', () => {
    const text = serializeManifest(manifestWith(entry({ citation: CITATION })));
    // Compact JSON, the shape the entry's `details` block is written in (one object per key, not a second pretty form).
    expect(text).toContain('"citation": {"bibliographyKey":"example2021"');
    const back = JSON.parse(text) as Manifest;
    const validated = validateManifest(back);
    expect(validated.errors).toEqual([]);
  });

  it('writes the key after visualRefs and before origin, and not at all when there is no line', () => {
    const withLine = serializeManifest(manifestWith(entry({ citation: CITATION })));
    expect(withLine.indexOf('"keywords"')).toBeLessThan(withLine.indexOf('"citation"'));
    expect(withLine.indexOf('"citation"')).toBeLessThan(withLine.indexOf('"origin"'));
    expect(serializeManifest(manifestWith(entry()))).not.toContain('"citation"');
  });

  it('drops a field of the wrong type with a warning rather than refusing the project', () => {
    const validated = loadHandEdited({ ...CITATION, author: 'typo', year: 'soon', authors: 'Ada Example' });
    const warnings = validated.warnings.map((warning) => warning.path);
    expect(warnings).toContain('codex[0].citation.year');
    expect(warnings).toContain('codex[0].citation.authors');
    const kept: Record<string, unknown> = { ...(validated.manifest?.codex?.[0]?.citation ?? {}) };
    expect(kept.year).toBeUndefined();
    expect(kept.authors).toBeUndefined();
    // The keys the build does not know are kept as written, so an unread field is never silently deleted.
    expect(kept['author']).toBe('typo');
    expect(kept.bibliographyKey).toBe('example2021');
  });

  it('drops a hand-edited `citation: null`, so the next save reads the entry rather than failing on it', () => {
    const validated = loadHandEdited(null);
    const loaded = validated.manifest?.codex?.[0];
    expect(loaded?.citation).toBeUndefined();
    // The project it read writes back: a null left in place was a value the serializer could not read.
    expect(() => serializeManifest(validated.manifest as Manifest)).not.toThrow();
  });

  it('drops a citation that is not an object, and says so', () => {
    const validated = loadHandEdited('example2021');
    expect(validated.warnings.map((warning) => warning.path)).toContain('codex[0].citation');
    expect(validated.manifest?.codex?.[0]?.citation).toBeUndefined();
  });
});

describe('codex.upsert apply of the citation line', () => {
  it('a create carries the line the op holds, so a source made in one command already resolves', () => {
    const now = Date.parse('2026-10-08T10:00:00.000Z');
    const h = storeHarness({ clock: { now: () => now }, createdAt: now });
    const result = h.send('codex.upsert', { entries: [{ action: 'create', name: 'A source', type: 'source', citation: CITATION }] });
    if (!result.ok) throw new Error(result.error.message);
    expect((h.state.manifest.codex ?? [])[0]?.citation).toEqual(CITATION);
  });
});
