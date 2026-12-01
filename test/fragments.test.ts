/**
 * The changelog and decision fragments (tools/fragments.mjs): every fragment in the repository folds, and folding puts each
 * bullet where a maintainer would have appended it by hand.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { foldChangelog, foldDecisions, fragmentProblems, parseFragment, readFolded } from '../tools/fragments.mjs';

describe('the repository fragments', () => {
  it('are all well-formed and name a section that exists', () => {
    expect(fragmentProblems()).toEqual([]);
  });
});

describe('a fragment', () => {
  it('reads its section and bullets', () => {
    expect(parseFragment('---\nsection: Fixed\n---\n\n- A thing works (#1).\n')).toEqual({ section: 'Fixed', body: '- A thing works (#1).', problems: [] });
  });

  it('is refused without front matter, with prose instead of bullets, or with an unknown field', () => {
    expect(parseFragment('- no front matter\n').problems).toHaveLength(1);
    expect(parseFragment('---\nsection: Added\n---\nProse.\n').problems[0]).toContain('bullets');
    expect(parseFragment('---\ntype: Added\n---\n- x\n').problems[0]).toContain('unknown line');
  });
});

describe('folding the changelog', () => {
  const log = ['# Changelog', '', '## Unreleased', '', '### Added', '', '- Old added.', '', '### Fixed', '', '- Old fixed.', '', '## 0.2.0', '', '- Released.', ''].join('\n');

  it('appends to the end of the named section under Unreleased', () => {
    const folded = foldChangelog(log, [{ section: 'Added', body: '- New added.' }, { section: 'Fixed', body: '- New fixed.' }]);
    expect(folded).toBe(['# Changelog', '', '## Unreleased', '', '### Added', '', '- Old added.', '', '- New added.', '', '### Fixed', '', '- Old fixed.', '', '- New fixed.', '', '## 0.2.0', '', '- Released.', ''].join('\n'));
  });

  it('makes a missing section in Keep a Changelog order', () => {
    const folded = foldChangelog(log, [{ section: 'Changed', body: '- New changed.' }]);
    expect(folded).toContain(['- Old added.', '', '### Changed', '', '- New changed.', '', '### Fixed'].join('\n'));
  });

  it('makes Unreleased when the log has none', () => {
    const folded = foldChangelog('# Changelog\n\n## 0.2.0\n\n- Released.\n', [{ section: 'Fixed', body: '- New.' }]);
    expect(folded).toBe('# Changelog\n\n## Unreleased\n\n### Fixed\n\n- New.\n\n## 0.2.0\n\n- Released.\n');
  });
});

describe('folding the decisions', () => {
  const log = '# Decisions\n\n## Editor\n\n- Old editor.\n\n## Export\n\n- Old export.\n';

  it('appends to the named section, or to the end of the file', () => {
    expect(foldDecisions(log, [{ section: 'Editor', body: '- New editor.' }, { body: '- New anywhere.' }])).toBe(
      '# Decisions\n\n## Editor\n\n- Old editor.\n\n- New editor.\n\n## Export\n\n- Old export.\n\n- New anywhere.\n',
    );
  });
});

describe('a checkout with fragments', () => {
  let root: string | undefined;
  afterEach(() => {
    if (root !== undefined) rmSync(root, { recursive: true, force: true });
  });

  it('names a misnamed fragment and a decision section that does not exist, and reads a log as folded', () => {
    root = mkdtempSync(join(tmpdir(), 'caotang-fragments-'));
    mkdirSync(join(root, 'changelog.d'));
    mkdirSync(join(root, 'docs', 'decisions.d'), { recursive: true });
    writeFileSync(join(root, 'CHANGELOG.md'), '# Changelog\n\n## Unreleased\n');
    writeFileSync(join(root, 'docs', 'decisions.md'), '# Decisions\n\n## Editor\n');
    writeFileSync(join(root, 'changelog.d', 'README.md'), 'Not a fragment.');
    writeFileSync(join(root, 'changelog.d', 'Bad Name.md'), '---\nsection: Added\n---\n- x\n');
    writeFileSync(join(root, 'changelog.d', '42-ok.md'), '---\nsection: Added\n---\n- Forty-two.\n');
    writeFileSync(join(root, 'docs', 'decisions.d', '2026-11-30-x.md'), '---\nsection: Nowhere\n---\n- x\n');
    expect(fragmentProblems(root)).toEqual([
      'changelog.d/Bad Name.md: its name must look like changelog.d/123-short-slug.md',
      'docs/decisions.d/2026-11-30-x.md: its section "Nowhere" is not a "## " heading of docs/decisions.md',
    ]);
    expect(readFolded('changelog', root)).toContain('### Added\n\n- Forty-two.');
  });
});
