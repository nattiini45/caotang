/** The research record's app-side helpers — sources-and-evidence.md §6. */

import { RESEARCH_LIMITS, gapStatusOf, recordsSupersededBy, type Citation, type CitationStatus, type ResearchRecord } from '@caotang/sources';
import type { ResearchCitationParams } from '@caotang/bus';

/** A citation as the cited-answer component renders it: the stored Citation with its page as the reader counts it (1-based), or its block id. */
export type RecordCitationView = {
  readonly id: string;
  readonly sourceId: string;
  readonly start: number;
  readonly end: number;
  readonly quote: string;
  readonly status: CitationStatus;
} & ({ readonly page: number } | { readonly block: string });

/** A turn report's citation as the `research.save` command takes it: a 1-based page back to its 0-based projection address, or its block id. */
export function recordCitationInputOf(citation: { readonly id: string; readonly sourceId: string; readonly start: number; readonly end: number; readonly quote: string; readonly status: CitationStatus } & ({ readonly page: number } | { readonly block: string })): ResearchCitationParams {
  return {
    id: citation.id,
    sourceId: citation.sourceId,
    address: 'page' in citation ? { page: Math.max(0, citation.page - 1) } : { block: citation.block },
    start: citation.start,
    end: citation.end,
    quote: citation.quote,
    status: citation.status,
  };
}

/** A stored citation as the cited-answer component shows it. */
export function citationViewOf(citation: Citation): RecordCitationView {
  const address = citation.address;
  return {
    id: citation.id,
    sourceId: citation.sourceId,
    ...('page' in address ? { page: address.page + 1 } : { block: address.block }),
    start: citation.start,
    end: citation.end,
    quote: citation.quote,
    status: citation.status,
  };
}

/**
 * The first `max` UTF-16 units of `text`, counting each code point by its own `.length` so a surrogate pair is never cut
 * in half. The bounds this clips to are counted in UTF-16 units by the layers that enforce them, so a text full of
 * supplementary characters must not be measured in code points: an excerpt clipped by code points alone can measure
 * twice its bound and be dropped whole (sources-and-evidence.md §4.1).
 */
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  let out = '';
  let used = 0;
  for (const point of text) {
    const width = point.length;
    if (used + width > max) break;
    out += point;
    used += width;
  }
  return out;
}

/**
 * A stored citation as a gap's own citation (§6.3): a gap opened on a selected record cites that record's citations as they stand.
 * A stance the record never stated stays unstated, so the copy never turns a citation nobody judged into counterevidence.
 */
export function gapCitationInputOf(citation: Citation): ResearchCitationParams {
  return {
    id: citation.id,
    sourceId: citation.sourceId,
    ...(citation.annotationId === undefined ? {} : { annotationId: citation.annotationId }),
    address: citation.address,
    start: citation.start,
    end: citation.end,
    quote: citation.quote,
    status: citation.status,
    ...(citation.stance === undefined ? {} : { stance: citation.stance }),
    verifiedAt: citation.verifiedAt,
  };
}

/** The title the save form proposes: the answer's first line, clipped to a record title's length. */
export function defaultRecordTitle(intent: string, summary: string): string {
  const line = summary.split('\n').find((candidate) => candidate.trim() !== '') ?? intent;
  const flat = line.replace(/\s+/gu, ' ').trim();
  return clip(flat, 120);
}

/**
 * The record's excerpt for *Continue from here* (sources-and-evidence.md §6.2): its title, its body and its citations' quotes, at most
 * 2,000 characters — the bound the context layer enforces on a record-excerpt attachment.
 */
export function recordExcerpt(record: Pick<ResearchRecord, 'title' | 'body' | 'citations'>): string {
  const max = RESEARCH_LIMITS.excerptChars;
  let out = `${clip(record.title, 120)}\n\n`;
  const room = Math.max(0, max - out.length - 1);
  const body = record.body.trim();
  out += body.length <= room ? body : `${clip(body, Math.max(0, room - 1))}…`;
  for (const citation of record.citations) {
    const quote = citation.quote.replace(/\s+/gu, ' ').trim();
    if (quote === '') continue;
    const line = `\n- “${clip(quote, 400)}”`;
    if (out.length + line.length > max) break;
    out += line;
  }
  return clip(out, max);
}

/** The record's cited sources, once each in citation order: the pins *Continue from here* attaches. */
export function recordSourceIds(record: Pick<ResearchRecord, 'citations'>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const citation of record.citations) {
    if (seen.has(citation.sourceId)) continue;
    seen.add(citation.sourceId);
    out.push(citation.sourceId);
  }
  return out;
}

export type RecordKindFilter = 'all' | 'gap' | 'finding' | 'answer';

/** The three lists the record pane shows: gaps (open first), findings and answers, never sharing a list. */
export interface RecordGroups {
  readonly gaps: readonly ResearchRecord[];
  readonly findings: readonly ResearchRecord[];
  readonly answers: readonly ResearchRecord[];
}

const GAP_ORDER: Readonly<Record<string, number>> = { open: 0, resolved: 1, dropped: 2 };

export function groupRecords(records: readonly ResearchRecord[], filter: RecordKindFilter = 'all'): RecordGroups {
  const byUpdated = (left: ResearchRecord, right: ResearchRecord): number => right.updatedAt.localeCompare(left.updatedAt);
  const gaps = records
    .filter((record) => record.kind === 'gap')
    .sort((left, right) => (GAP_ORDER[gapStatusOf(left) ?? 'open'] ?? 0) - (GAP_ORDER[gapStatusOf(right) ?? 'open'] ?? 0) || byUpdated(left, right));
  const findings = records.filter((record) => record.kind === 'finding').sort(byUpdated);
  const answers = records.filter((record) => record.kind === 'answer').sort(byUpdated);
  return {
    gaps: filter === 'all' || filter === 'gap' ? gaps : [],
    findings: filter === 'all' || filter === 'finding' ? findings : [],
    answers: filter === 'all' || filter === 'answer' ? answers : [],
  };
}

/** The gaps a record supersedes: the reverse side of the gap's one stored `supersededBy` link (§6.1, §6.3). */
export function supersedesOf(records: readonly ResearchRecord[], recordId: string): readonly ResearchRecord[] {
  return recordsSupersededBy(records, recordId);
}
