/**
 * The citation register and quote checks over a project folder (`caotang scan`, coherence.md §5.4, sources-and-evidence.md §5.6, #437).
 * The scan reads `sources.json` through the store's loader and the cited sources' reading projections from `sources/`, with no model
 * and no network.
 */

import { SOURCE_LIMITS, writeProject, type ReadingProjection, type Source, type SourceAnchor, type SourceAnnotation } from '@caotang/store';
import { codexEntry } from '@caotang/store/testing';
import { describe, expect, it } from 'vitest';

import { runScan } from '../src/index.js';

import { HARBOUR, NOW, SHORE, seedProject } from './fixture.js';

const SMITH = 'c_7K2QX9M4A1';
const UNUSED = 'c_8M3RY1N5B2';
const ACT = 's_7K2QX9M4A1';
const REFERENCE = 's_8M3RY1N5B2';
const GONE = 's_9P4SZ2Q6C3';

const PROJECTION: ReadingProjection = {
  version: 1,
  extractor: 'test',
  pages: [{ width: 612, height: 792, lines: ['A plain sentence.', 'Another line.'] }],
};

function anchor(exact: string, from = 0): SourceAnchor {
  return { address: { page: 0 }, from, to: from + exact.length, exact, prefix: '', suffix: '', sourceSha: 'ABC', textSha: 'DEF' };
}

function annotation(id: string, sourceId: string, anchorValue: SourceAnchor): SourceAnnotation {
  return { id, sourceId, kind: 'citation', anchor: anchorValue, origin: 'writer', createdAt: NOW.toISOString(), updatedAt: NOW.toISOString() };
}

function source(id: string, overrides: Partial<Source> = {}): Source {
  return {
    id,
    kind: 'pdf',
    title: 'The Harbour Act',
    origin: { importedAt: NOW.toISOString(), via: 'file' },
    file: `sources/${id}.pdf`,
    sha256: 'ABC',
    text: { extractor: 'test', sha256: 'DEF', pages: 1, extractedAt: NOW.toISOString() },
    addedAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
    ...overrides,
  };
}

const CHECKS = ['citation.unregistered', 'citation.uncited', 'citation.quote-mismatch', 'citation.pinpoint-missing'] as const;

async function seeded() {
  const { fs, state } = await seedProject({
    expecting: [],
    bodies: {
      [HARBOUR]: 'The keeper cites [@smith2020] and also [@ghost].',
      [SHORE]: 'A quiet shore.',
    },
  });
  state.manifest.codex = [
    ...(state.manifest.codex ?? []),
    codexEntry({ id: SMITH, name: 'Smith', type: 'source', citation: { bibliographyKey: 'smith2020' }, createdAt: NOW.toISOString(), updatedAt: NOW.toISOString() }),
    codexEntry({ id: UNUSED, name: 'Unused Work', type: 'authority', citation: { bibliographyKey: 'unused2020' }, createdAt: NOW.toISOString(), updatedAt: NOW.toISOString() }),
  ];
  await writeProject(fs, state, { now: NOW });
  fs.putFile(
    'sources.json',
    JSON.stringify({
      version: 1,
      sources: [
        source(ACT, { bibliographyKey: 'act1997' }),
        source(REFERENCE, { kind: 'reference', title: 'Unfiled authority', bibliographyKey: 'ref2020', file: undefined, sha256: undefined, text: undefined }),
      ],
      annotations: [
        annotation('h_7K2QX9M4A1', ACT, anchor('A plain sentence.')),
        annotation('h_8M3RY1N5B2', ACT, anchor('Gone words.')),
        annotation('h_9P4SZ2Q6C3', REFERENCE, anchor('Some passage.')),
        annotation('h_AQ5T03R7D4', GONE, anchor('A vanished source.')),
      ],
    }),
  );
  fs.putFile(`sources/${ACT}.text.json`, JSON.stringify(PROJECTION));
  return { fs, state };
}

describe('runScan citation register and quote checks', () => {
  it('reads the register and the stored projections, and reports each finding', async () => {
    const { fs } = await seeded();
    const result = await runScan(fs, { now: NOW, checks: CHECKS, failOn: 'warning' });
    expect(result.checks).toEqual([...CHECKS]);
    expect(result.status).toBe('complete');
    expect(result.counts).toEqual({ error: 0, warning: 4, info: 3 });
    expect(result.exitCode).toBe(7);

    const unregistered = result.findings.find((finding) => finding.checkId === 'citation.unregistered');
    expect(unregistered).toMatchObject({ severity: 'warning', file: `docs/${HARBOUR}.md`, line: 10 });
    expect(unregistered?.message).toContain('[@ghost]');

    const uncited = result.findings.filter((finding) => finding.checkId === 'citation.uncited').map((finding) => finding.message).sort();
    expect(uncited).toEqual([
      '"The Harbour Act" is in the register under the key "act1997", but no scanned document cites it',
      '"Unfiled authority" is in the register under the key "ref2020", but no scanned document cites it',
      '"Unused Work" is in the register under the key "unused2020", but no scanned document cites it',
    ]);

    const mismatch = result.findings.filter((finding) => finding.checkId === 'citation.quote-mismatch');
    expect(mismatch).toHaveLength(1);
    expect(mismatch[0]?.severity).toBe('warning');
    expect(mismatch[0]?.file).toBeUndefined();
    expect(mismatch[0]?.line).toBeUndefined();
    expect(mismatch[0]?.message).toContain('Gone words.');

    const missing = result.findings.filter((finding) => finding.checkId === 'citation.pinpoint-missing');
    expect(missing).toHaveLength(2);
    expect(missing.some((finding) => finding.message.includes(REFERENCE) || finding.message.includes('Unfiled authority'))).toBe(true);
    expect(missing.some((finding) => finding.message.includes(GONE))).toBe(true);
  });

  it('turns a verified quote into a missing one once its projection file is not in the folder', async () => {
    const { fs } = await seeded();
    await fs.remove(`sources/${ACT}.text.json`);
    const result = await runScan(fs, { now: NOW, checks: ['citation.quote-mismatch', 'citation.pinpoint-missing'] });
    // Every annotation is missing now: the Act's two (the verified one and the drifted one) and the other two already were.
    expect(result.findings.filter((finding) => finding.checkId === 'citation.pinpoint-missing')).toHaveLength(4);
    expect(result.findings.filter((finding) => finding.checkId === 'citation.quote-mismatch')).toHaveLength(0);
  });

  it('treats a projection larger than the shelf cap as unreadable instead of decoding it', async () => {
    const { fs } = await seeded();
    const pad = 'x'.repeat(SOURCE_LIMITS.projectionBytes);
    const oversized = JSON.stringify({ version: 1, extractor: 'test', pages: [{ width: 612, height: 792, lines: ['A plain sentence.', pad] }] });
    expect(new TextEncoder().encode(oversized).byteLength).toBeGreaterThan(SOURCE_LIMITS.projectionBytes);
    fs.putFile(`sources/${ACT}.text.json`, oversized);
    const result = await runScan(fs, { now: NOW, checks: ['citation.quote-mismatch', 'citation.pinpoint-missing'] });
    // The Act's verified annotation counts as missing too now, so all four annotations are missing and none is a mismatch.
    expect(result.findings.filter((finding) => finding.checkId === 'citation.quote-mismatch')).toHaveLength(0);
    expect(result.findings.filter((finding) => finding.checkId === 'citation.pinpoint-missing')).toHaveLength(4);
  });
});
