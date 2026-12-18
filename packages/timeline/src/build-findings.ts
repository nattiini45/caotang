/** Open findings indexed by the scenes they cite, with the pair, gap and overlap facts the timeline draws (timeline.md §3). */

import type { CoherenceFile } from '@caotang/coherence';

import type { FindingRef } from './model.js';
import { pushTo, uniq } from './util.js';

const PAIR_CHECKS: ReadonlySet<string> = new Set(['timeline.order-drift', 'timeline.overlap', 'timeline.gap', 'timeline.relation']);

export interface PairFinding {
  id: string;
  checkId: string;
  severity: FindingRef['severity'];
  a: string;
  b: string;
}

export interface FindingIndex {
  byDoc: Map<string, FindingRef[]>;
  /** The later scene of an open `timeline.gap` finding, to the finding, for the axis break before it. */
  gaps: Map<string, string>;
  pairs: PairFinding[];
  overlapPartners: Map<string, string[]>;
}

export function indexFindings(file: CoherenceFile, include: boolean): FindingIndex {
  const index: FindingIndex = { byDoc: new Map(), gaps: new Map(), pairs: [], overlapPartners: new Map() };
  if (!include) return index;
  for (const finding of file.findings) {
    if (finding.status !== 'open') continue;
    const docs = uniq(finding.evidence.map((passage) => passage.docId));
    const ref: FindingRef = { id: finding.id, checkId: finding.checkId, severity: finding.severity, type: finding.type, groupKey: finding.factGroup };
    for (const doc of docs) pushTo(index.byDoc, doc, ref);
    const [a, b] = docs;
    if (!PAIR_CHECKS.has(finding.checkId) || a === undefined || b === undefined) continue;
    index.pairs.push({ id: finding.id, checkId: finding.checkId, severity: finding.severity, a, b });
    if (finding.checkId === 'timeline.gap') {
      const later = finding.evidence[1]?.docId;
      if (later !== undefined && !index.gaps.has(later)) index.gaps.set(later, finding.id);
    }
    if (finding.checkId === 'timeline.overlap') {
      pushTo(index.overlapPartners, a, b);
      pushTo(index.overlapPartners, b, a);
    }
  }
  return index;
}
