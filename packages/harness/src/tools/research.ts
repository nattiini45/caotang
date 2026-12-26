/**
 * The research record's params and result specs, and the native `research.read` — sources-and-evidence.md §6.
 * The two writes (`research.save`, `research.gap`) are write-confirm async ports (`research-write-port.ts`) over the
 * bus's commands, so every record change is gated, logged and undoable; their specs live here, in the worker registry.
 */

import { ok, type CommandError, type Result } from '@caotang/bus';
import { gapStatusOf, recordsSupersededBy, type ResearchRecord } from '@caotang/sources';

import { failure, invalidParams, limitExceeded, notFound } from '../errors.js';
import { capOf } from '../metadata.js';
import { param, type ObjectSpec } from '../schema.js';
import { fitsCap } from '../tokens.js';
import type { CallParams, PreparedCall, PrepareContext } from '../types.js';
import { readAnswer, readOnly } from './result.js';

const citationAddress = param.freeObject('The passage address: {page} is 0-based, or {block} is the block id.');

export const researchCitationParams: ObjectSpec = param.object(
  'One citation of a stored passage.',
  {
    id: param.string('The citation id, c_1, c_2, …: c_ followed by digits, unique within the record.', { nonBlank: true, maxLength: 40 }),
    sourceId: param.string('The shelf id of the source cited.', { nonBlank: true, maxLength: 64 }),
    annotationId: param.string('The shelf annotation that settles this passage, when there is one.', { nonBlank: true, maxLength: 40 }),
    address: citationAddress,
    start: param.integer('The first character of the quote in the address’s projection text.', { minimum: 0 }),
    end: param.integer('One past the last character.', { minimum: 1 }),
    quote: param.string('The stored text, at most 4,000 characters.', { nonBlank: true, maxLength: 4_000 }),
    status: param.choice('The verification state.', ['verified', 'moved', 'ambiguous', 'drifted', 'missing']),
    candidates: param.list('The other occurrences when ambiguous.', param.freeObject('One occurrence: address, start and end.')),
    stance: param.choice('What the citation does for this record.', ['support', 'counter']),
    verifiedAt: param.string('When the citation was last checked.'),
  },
  ['id', 'sourceId', 'address', 'start', 'end', 'quote'],
);

export const researchReadParams: ObjectSpec = param.object(
  'The research record to read, or nothing to list it.',
  {
    id: param.string('The id of one record (r_…) to read. Leave it out to list records.', { nonBlank: true }),
    offset: param.integer('The character offset into a record body to start reading from, for a continuation. Omit to start at the beginning.', { minimum: 0 }),
    cursor: param.string('The id of the last record on the previous page; the list continues with older records. Omit to start at the newest.', { nonBlank: true }),
    kind: param.choice('List only records of this kind.', ['answer', 'finding', 'gap']),
    status: param.choice('List only gaps with this status.', ['open', 'resolved', 'dropped']),
  },
  [],
);

export const researchSaveParams: ObjectSpec = param.object(
  'An answer or finding to save to the research record.',
  {
    id: param.string('The id of the record to update; leave it out to create one.', { nonBlank: true }),
    kind: param.choice('The kind of record.', ['answer', 'finding']),
    title: param.string('The record title, at most 200 characters.', { nonBlank: true, maxLength: 200 }),
    body: param.string('The Markdown body, at most 20,000 characters.', { nonBlank: true, maxLength: 20_000 }),
    citations: param.list('The citations that support the record. On an update, leave it out to keep the record’s citations.', researchCitationParams),
    sessionId: param.string('The conversation the answer came from.', { nonBlank: true, maxLength: 200 }),
    turnId: param.string('The turn the answer came from.', { nonBlank: true, maxLength: 200 }),
  },
  ['kind', 'title', 'body'],
);

export const researchGapParams: ObjectSpec = param.object(
  'A gap to open or change in the research record.',
  {
    id: param.string('The gap to change; leave it out to open a new gap.', { nonBlank: true }),
    title: param.string('The open question, at most 200 characters.', { nonBlank: true, maxLength: 200 }),
    body: param.string('The Markdown body, at most 20,000 characters.', { maxLength: 20_000 }),
    citations: param.list('The citations of evidence so far, often with stance counter.', researchCitationParams),
    status: param.choice('The gap’s status.', ['open', 'resolved', 'dropped']),
    supersededBy: param.nullable(param.string('The id of the answer or finding that answered this gap, or null to clear the link.', { nonBlank: true })),
    sessionId: param.string('The conversation the gap came from.', { nonBlank: true, maxLength: 200 }),
    turnId: param.string('The turn the gap came from.', { nonBlank: true, maxLength: 200 }),
  },
  [],
);

export const researchSaveResult = param.object('The record that was saved.', {
  recordId: param.string('The record id, r_….'),
  kind: param.choice('answer or finding.', ['answer', 'finding']),
  title: param.string('Its title.'),
  citations: param.integer('How many citations it holds.'),
  created: param.boolean('True when a new record was created.'),
}, ['recordId', 'kind', 'title', 'citations', 'created']);

export const researchGapResult = param.object('The gap after the change.', {
  recordId: param.string('The gap record id, r_….'),
  status: param.choice('Its status.', ['open', 'resolved', 'dropped']),
  created: param.boolean('True when a new gap was opened.'),
}, ['recordId', 'status', 'created']);

export const researchReadResult = param.object('The records read.', {
  records: param.list('The matching records, newest first.', param.object('One record.', {
    id: param.string('The record id.'),
    kind: param.choice('Its kind.', ['answer', 'finding', 'gap']),
    title: param.string('Its title.'),
    origin: param.choice('Who wrote it.', ['writer', 'agent']),
    status: param.choice('A gap’s status.', ['open', 'resolved', 'dropped']),
    supersededBy: param.string('The record that answered this gap.'),
    supersedes: param.list('The gaps this record supersedes.', param.string('A gap id.')),
    citations: param.integer('How many citations it holds.'),
    excerpt: param.string('The first characters of the body.'),
    body: param.string('The body from offset, when one record was asked for by id.'),
    sessionId: param.string('The conversation an answer came from.'),
    turnId: param.string('The turn an answer came from.'),
  }, ['id', 'kind', 'title', 'origin', 'citations', 'excerpt'])),
  total: param.integer('How many records matched before the response cap.'),
  note: param.string('A note when the list was cut to fit the response cap.'),
  nextCursor: param.string('The id of the last record listed when more records match; pass it back as cursor to read older ones. Absent when the list is complete.'),
  nextOffset: param.integer('Where a continuation starts when the response cap cut the record body short; pass it back as offset. Absent when the body is fully read.'),
}, ['records', 'total']);

function excerptOf(body: string): string {
  const flat = body.replace(/\s+/gu, ' ').trim();
  return flat.length > 160 ? `${flat.slice(0, 159)}…` : flat;
}

function recordRow(record: ResearchRecord, all: readonly ResearchRecord[], whole: boolean): Record<string, unknown> {
  const supersedes = recordsSupersededBy(all, record.id).map((gap) => gap.id);
  return {
    id: record.id,
    kind: record.kind,
    title: record.title,
    origin: record.origin,
    ...(record.kind === 'gap' ? { status: gapStatusOf(record) } : {}),
    ...(record.supersededBy === undefined ? {} : { supersededBy: record.supersededBy }),
    ...(supersedes.length === 0 ? {} : { supersedes }),
    citations: record.citations.length,
    excerpt: excerptOf(record.body),
    ...(whole ? { body: record.body } : {}),
    ...(record.sessionId === undefined ? {} : { sessionId: record.sessionId }),
    ...(record.turnId === undefined ? {} : { turnId: record.turnId }),
  };
}

export function prepareResearchRead(params: CallParams, context: PrepareContext): Result<PreparedCall, CommandError> {
  const all = [...(context.state.research?.records ?? [])].reverse();
  const id = typeof params['id'] === 'string' ? params['id'] : undefined;
  const cap = capOf('research.read');
  if (id !== undefined) {
    const record = all.find((candidate) => candidate.id === id);
    if (record === undefined) {
      return failure(notFound(`there is no research record "${id}"`, 'call research.read with no id to list the records', 'id')) as Result<PreparedCall, CommandError>;
    }
    const offset = typeof params['offset'] === 'number' ? params['offset'] : 0;
    const chars = [...record.body];
    if (offset > chars.length) {
      return failure(invalidParams(`params.offset (${offset}) is past the end of the record body (${chars.length} characters).`, 'continue from the nextOffset the previous read returned', 'offset')) as Result<PreparedCall, CommandError>;
    }
    const rest = chars.slice(offset);
    const base = recordRow(record, all, true);
    // The record's derived supersedes list and its session ids are left out when the full row would fill the cap, so a large
    // record body still comes back; every read returns the full row whenever it fits.
    const rowOf = (trimmed: boolean, body: string): Record<string, unknown> => {
      const row: Record<string, unknown> = { ...base, body };
      if (trimmed) {
        delete row['supersedes'];
        delete row['sessionId'];
        delete row['turnId'];
      }
      return row;
    };
    const bodyRead = (trimmed: boolean, count: number, nextOffset: number | undefined): Record<string, unknown> => ({
      records: [rowOf(trimmed, rest.slice(0, count).join(''))],
      total: 1,
      ...(nextOffset === undefined ? {} : { nextOffset }),
    });
    const summary = `read the research ${record.kind} “${record.title}”`;
    for (const trimmed of [false, true]) {
      if (fitsCap(bodyRead(trimmed, rest.length, undefined), cap)) return ok(readOnly(readAnswer(bodyRead(trimmed, rest.length, undefined), summary)));
      // The whole body is over the cap: return the longest leading range that fits beside the offset that continues it.
      let low = 0;
      let high = rest.length - 1;
      while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (fitsCap(bodyRead(trimmed, middle, offset + middle), cap)) low = middle;
        else high = middle - 1;
      }
      // A range has to make progress: a full row that leaves no room for a single character falls back to the trimmed row.
      if (rest.length > 0 && low === 0) continue;
      const nextOffset = low < rest.length ? offset + low : undefined;
      if (!fitsCap(bodyRead(trimmed, low, nextOffset), cap)) continue;
      return ok(readOnly(readAnswer(bodyRead(trimmed, low, nextOffset), summary)));
    }
    return failure(limitExceeded(`the research record "${id}" cannot be returned within the ${cap}-token cap`, 'read the record from the research pane, or shorten the records that supersede it', 'id')) as Result<PreparedCall, CommandError>;
  }
  const kind = typeof params['kind'] === 'string' ? params['kind'] : undefined;
  const status = typeof params['status'] === 'string' ? params['status'] : undefined;
  const cursor = typeof params['cursor'] === 'string' ? params['cursor'] : undefined;
  let matched = all;
  if (cursor !== undefined) {
    const at = all.findIndex((record) => record.id === cursor);
    if (at < 0) {
      return failure(invalidParams(`params.cursor "${cursor}" is not a record in the research record`, 'pass the nextCursor the previous list returned', 'cursor')) as Result<PreparedCall, CommandError>;
    }
    matched = all.slice(at + 1);
  }
  if (kind !== undefined) matched = matched.filter((record) => record.kind === kind);
  if (status !== undefined) matched = matched.filter((record) => record.kind === 'gap' && gapStatusOf(record) === status);
  const rows = matched.map((record) => recordRow(record, all, false));
  const data: Record<string, unknown> = { records: rows, total: matched.length };
  const notes: string[] = [];
  if (!fitsCap(data, cap)) {
    // The note and the continuation cursor are part of the response, so both are measured too and restated as rows are dropped.
    const page = (shown: readonly Record<string, unknown>[], trimmed: boolean): { readonly note: string; readonly nextCursor?: string } => {
      const last = shown.length === matched.length ? undefined : shown[shown.length - 1]?.['id'];
      const lastId = typeof last === 'string' ? last : undefined;
      if (lastId === undefined) {
        return {
          note: trimmed
            ? `The list is longer than the ${cap}-token cap, so each record’s supersedes list was left out.`
            : `The list is longer than the ${cap}-token cap.`,
        };
      }
      return {
        note: `The list is longer than the ${cap}-token cap, so it stops at ${shown.length} records. Continue with cursor “${lastId}”.`,
        nextCursor: lastId,
      };
    };
    let shown = rows;
    let fitted = page(shown, false);
    while (shown.length > 0 && !fitsCap({ records: shown, total: matched.length, ...fitted }, cap)) {
      shown.pop();
      fitted = page(shown, false);
    }
    if (shown.length === 0 && matched.length > 0) {
      // A record whose derived supersedes list fills the cap by itself is still listed without its optional fields, so its
      // id stays discoverable and paging keeps making progress.
      shown = matched.map((record) => {
        const row = recordRow(record, all, false);
        delete row['supersedes'];
        delete row['sessionId'];
        delete row['turnId'];
        return row;
      });
      fitted = page(shown, true);
      while (shown.length > 0 && !fitsCap({ records: shown, total: matched.length, ...fitted }, cap)) {
        shown.pop();
        fitted = page(shown, true);
      }
    }
    data['records'] = shown;
    data['note'] = fitted.note;
    if (fitted.nextCursor !== undefined) data['nextCursor'] = fitted.nextCursor;
    notes.push(fitted.note);
  }
  const summary = matched.length === 0 ? 'the research record has no matching records' : `listed ${matched.length} research ${matched.length === 1 ? 'record' : 'records'}`;
  return ok(readOnly(readAnswer(data, summary, notes)));
}
