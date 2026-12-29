/** The research record's shapes and unknown-tolerant reading — sources-and-evidence.md §6.1. */

import { isRecord, isString, listOf, matching, oneOf, optional, shape, wholeFrom } from './checks.js';
import { SOURCE_LIMITS, type SourceAddress } from './model.js';

export type CitationStatus = 'verified' | 'moved' | 'ambiguous' | 'drifted' | 'missing';
export type CitationStance = 'support' | 'counter';
export type ResearchRecordKind = 'answer' | 'finding' | 'gap';
export type ResearchGapStatus = 'open' | 'resolved' | 'dropped';
export type ResearchOrigin = 'writer' | 'agent';

export interface CitationCandidate {
  readonly address: SourceAddress;
  readonly start: number;
  readonly end: number;
  readonly [key: string]: unknown;
}

export interface Citation {
  readonly id: string;
  readonly sourceId: string;
  readonly annotationId?: string;
  readonly address: SourceAddress;
  readonly start: number;
  readonly end: number;
  readonly quote: string;
  readonly status: CitationStatus;
  readonly candidates?: readonly CitationCandidate[];
  readonly stance?: CitationStance;
  readonly verifiedAt: string;
  readonly [key: string]: unknown;
}

export interface ResearchRecord {
  readonly id: string;
  readonly kind: ResearchRecordKind;
  title: string;
  body: string;
  citations: Citation[];
  origin: ResearchOrigin;
  sessionId?: string;
  turnId?: string;
  status?: ResearchGapStatus;
  supersededBy?: string;
  createdAt: string;
  updatedAt: string;
  readonly [key: string]: unknown;
}

export const RESEARCH_ID_PATTERN = /^r_[0-9A-HJKMNP-TV-Z]{10}$/;
export const CITATION_ID_PATTERN = /^c_[0-9]+$/;

export const RESEARCH_LIMITS = {
  titleChars: 200,
  bodyChars: 20_000,
  recordsPerProject: SOURCE_LIMITS.recordsPerProject,
  quoteChars: SOURCE_LIMITS.quoteChars,
  /** The excerpt *Continue from here* attaches to the next turn (§6.2). */
  excerptChars: 2_000,
} as const;

export const RECORD_KINDS = new Set<string>(['answer', 'finding', 'gap']);
export const RECORD_ORIGINS = new Set<string>(['writer', 'agent']);
export const GAP_STATUSES = new Set<string>(['open', 'resolved', 'dropped']);
export const CITATION_STATUSES = new Set<string>(['verified', 'moved', 'ambiguous', 'drifted', 'missing']);
export const CITATION_STANCES = new Set<string>(['support', 'counter']);

export interface UnreadableRecord {
  readonly index: number;
  readonly value: unknown;
  readonly reason: string;
}

export type ParseResearchResult =
  | {
      readonly ok: true;
      readonly declined: false;
      readonly root: Record<string, unknown>;
      readonly records: readonly ResearchRecord[];
      readonly unreadableRecords: readonly UnreadableRecord[];
      readonly serialize: () => string;
    }
  | { readonly ok: false; readonly declined: true; readonly reason: string; readonly code: 'not-json' | 'foreign' | 'newer-format'; readonly formatVersion?: unknown };

const optionalString = optional(isString);
const optionalCount = optional(wholeFrom(0));
void optionalCount;

function validAddress(value: unknown): value is SourceAddress {
  if (!isRecord(value)) return false;
  if ('page' in value) return wholeFrom(0)(value['page']);
  return typeof value['block'] === 'string' && value['block'] !== '';
}

const candidateFields = shape<CitationCandidate>({
  address: validAddress,
  start: wholeFrom(0),
  end: wholeFrom(0),
});

function validCandidate(value: unknown): value is CitationCandidate {
  return candidateFields(value) && value.end > value.start;
}

const citationFields = shape<Citation>({
  id: matching(CITATION_ID_PATTERN),
  sourceId: (value) => isString(value) && value !== '',
  address: validAddress,
  start: wholeFrom(0),
  end: wholeFrom(0),
  quote: isString,
  status: oneOf(CITATION_STATUSES),
  verifiedAt: isString,
  annotationId: optionalString,
  stance: optional(oneOf(CITATION_STANCES)),
  candidates: optional(listOf(validCandidate)),
});

function validCitation(value: unknown): value is Citation {
  return citationFields(value) && value.end > value.start && [...value.quote].length > 0 && [...value.quote].length <= RESEARCH_LIMITS.quoteChars;
}

const recordFields = shape<ResearchRecord>({
  id: matching(RESEARCH_ID_PATTERN),
  kind: oneOf(RECORD_KINDS),
  title: isString,
  body: isString,
  citations: listOf(validCitation),
  origin: oneOf(RECORD_ORIGINS),
  createdAt: isString,
  updatedAt: isString,
  sessionId: optionalString,
  turnId: optionalString,
  status: optional(oneOf(GAP_STATUSES)),
  supersededBy: optionalString,
});

function validRecord(value: unknown): value is ResearchRecord {
  return recordFields(value)
    && [...value.title].length <= RESEARCH_LIMITS.titleChars
    && [...value.body].length <= RESEARCH_LIMITS.bodyChars
    && (value.status === undefined || value.kind === 'gap')
    // §6.1: one citation per id within a record, so a marker resolves to one passage; ids stay reusable across records.
    && new Set(value.citations.map((citation) => citation.id)).size === value.citations.length;
}

/** The record id an entry carries, readable or not: an entry this build cannot read still claims its id (§6.1). */
function entryId(value: unknown): string | undefined {
  return isRecord(value) && typeof value['id'] === 'string' ? value['id'] : undefined;
}

function duplicateCitationId(value: unknown): string | undefined {
  if (!isRecord(value) || !Array.isArray(value['citations'])) return undefined;
  const seen = new Set<string>();
  for (const citation of value['citations']) {
    if (!isRecord(citation) || typeof citation['id'] !== 'string') continue;
    if (seen.has(citation['id'])) return citation['id'];
    seen.add(citation['id']);
  }
  return undefined;
}

/**
 * The readable records and the entries kept unchanged. A record that breaks a write rule is not shown: duplicate citation ids,
 * duplicate record ids and a supersede link that does not name another readable answer or finding stay in the file as
 * unreadable entries, so an older build's file still opens and no read and update can address different records, no
 * contradictory link or ambiguous marker is ever shown.
 */
function readRecords(value: unknown): { entries: ResearchRecord[]; unreadable: UnreadableRecord[] } {
  const unreadable: UnreadableRecord[] = [];
  if (value !== undefined && !Array.isArray(value)) unreadable.push({ index: -1, value, reason: 'the entries are not a list' });
  const raw: readonly unknown[] = Array.isArray(value) ? value : [];
  // §6.1: a record id addresses exactly one record; every entry sharing an id is kept unchanged rather than letting a read
  // and an update land on different records. Every entry that carries an id counts, readable or not, so an entry this build
  // cannot read cannot sit beside a readable record under the same id.
  const idCounts = new Map<string, number>();
  for (const entry of raw) {
    const id = entryId(entry);
    if (id !== undefined) idCounts.set(id, (idCounts.get(id) ?? 0) + 1);
  }
  const sharedId = (id: string): string | undefined => ((idCounts.get(id) ?? 0) > 1
    ? `shares its record id "${id}" with another entry, so a read and an update could target different records`
    : undefined);
  const candidates: { readonly index: number; readonly record: ResearchRecord }[] = [];
  raw.forEach((entry, index) => {
    if (validRecord(entry)) {
      candidates.push({ index, record: entry });
      return;
    }
    const duplicate = duplicateCitationId(entry);
    const id = entryId(entry);
    unreadable.push({
      index,
      value: entry,
      reason: (id === undefined ? undefined : sharedId(id))
        ?? (duplicate === undefined
          ? 'is not one this build can read'
          : `has two citations with the id "${duplicate}", so one marker could point at two passages`),
    });
  });
  const unique: { readonly index: number; readonly record: ResearchRecord }[] = [];
  for (const item of candidates) {
    const shared = sharedId(item.record.id);
    if (shared !== undefined) {
      unreadable.push({ index: item.index, value: raw[item.index], reason: shared });
      continue;
    }
    unique.push(item);
  }
  // A gap's link resolves only against a readable answer or finding that carries no link of its own, whatever the file order.
  const targets = new Map(unique
    .filter((item) => item.record.kind !== 'gap' && item.record.supersededBy === undefined)
    .map((item) => [item.record.id, item.record]));
  const entries: ResearchRecord[] = [];
  for (const item of unique) {
    const { record } = item;
    if (record.supersededBy !== undefined) {
      if (record.kind !== 'gap') {
        unreadable.push({
          index: item.index,
          value: raw[item.index],
          reason: 'has a supersede link, which only a gap may carry',
        });
        continue;
      }
      if (record.supersededBy === record.id || !targets.has(record.supersededBy)) {
        unreadable.push({
          index: item.index,
          value: raw[item.index],
          reason: `has a supersede link to "${record.supersededBy}", which is not another readable answer or finding`,
        });
        continue;
      }
    }
    entries.push(record);
  }
  unreadable.sort((a, b) => a.index - b.index);
  return { entries, unreadable };
}

/** Parse the research record without dropping anything: unknown fields and unreadable entries stay in the root object. */
export function parseResearchFile(text: string): ParseResearchResult {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, declined: true, reason: 'the file is not JSON', code: 'not-json' };
  }
  if (!isRecord(value)) return { ok: false, declined: true, reason: 'the file is not a Caotang research file', code: 'foreign' };
  if (value['version'] === 1 && !('records' in value)) {
    return { ok: false, declined: true, reason: 'the file is not a Caotang research file', code: 'foreign', formatVersion: value['version'] };
  }
  if (value['version'] !== 1) {
    const newer = typeof value['version'] === 'number' && value['version'] > 1;
    return {
      ok: false,
      declined: true,
      reason: 'the file is not a Caotang version-1 research file',
      code: newer ? 'newer-format' : 'foreign',
      formatVersion: value['version'],
    };
  }
  const records = readRecords(value['records']);
  return {
    ok: true,
    declined: false,
    root: value,
    records: records.entries,
    unreadableRecords: records.unreadable,
    serialize: () => `${JSON.stringify(value, null, 2)}\n`,
  };
}

export function emptyResearchFile(): { version: 1; records: ResearchRecord[] } {
  return { version: 1, records: [] };
}

/** A gap's status; open when unset. Non-gaps have none. */
export function gapStatusOf(record: ResearchRecord): ResearchGapStatus | undefined {
  return record.kind === 'gap' ? (record.status ?? 'open') : undefined;
}

/** Whether a record is an open gap. */
export function isOpenGap(record: ResearchRecord): boolean {
  return gapStatusOf(record) === 'open';
}

/** Every record that cites the named source, in record order (§5.4: a cited source is not deleted by accident). */
export function recordsCitingSource(records: readonly ResearchRecord[], sourceId: string): ResearchRecord[] {
  return records.filter((record) => record.citations.some((citation) => citation.sourceId === sourceId));
}

/** The gaps a record supersedes: the reverse of the gap's one stored `supersededBy` link (§6.1, §6.3). */
export function recordsSupersededBy(records: readonly ResearchRecord[], recordId: string): ResearchRecord[] {
  return records.filter((record) => record.kind === 'gap' && record.supersededBy === recordId);
}

/** The records with every citation of the named source removed, for a delete the writer confirmed with its citations. */
export function withoutSourceCitations(records: readonly ResearchRecord[], sourceId: string): ResearchRecord[] {
  return records.map((record) => record.citations.some((citation) => citation.sourceId === sourceId)
    ? { ...record, citations: record.citations.filter((citation) => citation.sourceId !== sourceId) }
    : record);
}
