import { describe, expect, it } from 'vitest';
import { planRetext, type ReadingProjection, type SourceAnchor, type SourceAnnotation } from '../src/index.js';

const OLD_PROJECTION: ReadingProjection = {
  version: 1,
  extractor: 'test-v1',
  pages: [{ width: 612, height: 792, lines: ['A plain sentence.', 'Another line.'] }],
};

// 'A plain sentence!' keeps 'Another line.' at the same joined offsets as the old projection.
const NEW_SAME: ReadingProjection = {
  version: 1,
  extractor: 'test-v2',
  pages: [{ width: 612, height: 792, lines: ['A plain sentence!', 'Another line.'] }],
};

// The longer first line shifts 'Another line.' ten characters later.
const NEW_MOVED: ReadingProjection = {
  version: 1,
  extractor: 'test-v2',
  pages: [{ width: 612, height: 792, lines: ['A plain sentence! And more.', 'Another line.'] }],
};

function anchor(exact: string, from = 0, page = 0): SourceAnchor {
  return {
    address: { page },
    from,
    to: from + exact.length,
    exact,
    prefix: '',
    suffix: '',
    sourceSha: 'SRC',
    textSha: 'OLD-SHA',
  };
}

function annotation(id: string, a: SourceAnchor, kind: 'highlight' | 'citation' = 'highlight'): SourceAnnotation {
  return {
    id,
    sourceId: 's_XXXXXXXXXX',
    kind,
    anchor: a,
    origin: 'writer',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

describe('the retext plan', () => {
  it('verifies an annotation whose quote is unchanged by re-extraction', () => {
    const plan = planRetext([annotation('h_AAAAAAAAAA', anchor('Another line.', 18))], OLD_PROJECTION, NEW_SAME, 'SRC', 'NEW-SHA');
    expect(plan.annotations[0]?.status).toBe('verified');
    expect(plan.changesStatus).toBe(0);
    expect(plan.counts.verified).toBe(1);
  });

  it('counts a quote the new extraction drops as drifted, keeping the old range', () => {
    const original = anchor('A plain sentence.');
    const plan = planRetext([annotation('h_AAAAAAAAAA', original)], OLD_PROJECTION, NEW_SAME, 'SRC', 'NEW-SHA');
    expect(plan.annotations[0]?.status).toBe('drifted');
    expect(plan.annotations[0]?.anchor).toBeUndefined();
    expect(plan.changesStatus).toBe(1);
    expect(plan.counts.drifted).toBe(1);
  });

  it('rewrites a moved quote into the new projection coordinates with the new hash', () => {
    const plan = planRetext([annotation('h_AAAAAAAAAA', anchor('Another line.', 18))], OLD_PROJECTION, NEW_MOVED, 'SRC', 'NEW-SHA');
    const entry = plan.annotations[0];
    expect(entry?.status).toBe('moved');
    expect(entry?.anchor?.textSha).toBe('NEW-SHA');
    expect(entry?.anchor?.exact).toBe('Another line.');
    expect(entry?.anchor?.from).toBe(28);
  });

  it('does not count a citation already drifted on the old projection as changing', () => {
    const gone = anchor('Nothing like this anywhere.');
    const plan = planRetext([annotation('h_AAAAAAAAAA', gone, 'citation')], OLD_PROJECTION, NEW_SAME, 'SRC', 'NEW-SHA');
    expect(plan.annotations[0]?.status).toBe('drifted');
    expect(plan.changesStatus).toBe(0);
  });

  it('counts every annotation in the closed status set', () => {
    const plan = planRetext(
      [annotation('h_AAAAAAAAAA', anchor('Another line.', 18)), annotation('h_BBBBBBBBBB', anchor('A plain sentence.'))],
      OLD_PROJECTION,
      NEW_SAME,
      'SRC',
      'NEW-SHA',
    );
    const total = plan.counts.verified + plan.counts.moved + plan.counts.ambiguous + plan.counts.drifted + plan.counts.missing;
    expect(total).toBe(2);
    expect(plan.changesStatus).toBe(1);
  });
});
