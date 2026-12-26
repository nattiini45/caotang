/** The source shelf's metadata commands — sources-and-evidence.md §2.4. Bytes and projections never travel in params. */

import { CITATION_YEAR_MAX, CITATION_YEAR_MIN } from './codex-citation.js';
import type { ValidationSnapshot } from './command.js';
import { defineCommand, invalid, isRecord, limitExceeded, notFound, requireNonBlankString } from './params.js';
import { ok, type CommandError, type Result } from './result.js';
import { SOURCE_ADDRESS_MAX, validSourceAddress } from './source-url.js';
import type { ResearchCitationParams, ResearchGapParams, ResearchSaveParams, SourceAnchorParams, SourceAnnotationCreateOp, SourceAnnotationDeleteOp, SourceAnnotationOp, SourceAnnotationUpdateOp, SourceAnnotateParams, SourceDeleteParams, SourceMetaPatch, SourceReanchorParams, SourceRenameParams, SourceRetextParams, SourceSetMetaParams } from './descriptors-sources.js';

const SOURCE_HINT = 'choose a source from the shelf';
const ANNOTATION_HINT = 'choose an annotation from the inspector';
const ANCHOR_HINT = 'capture the passage again in the reader';
const SOURCE_ID_PATTERN = /^s_[0-9A-HJKMNP-TV-Z]{10}$/;
export const ANNOTATION_ID_PATTERN = /^h_[0-9A-HJKMNP-TV-Z]{10}$/;
export const SOURCE_ANNOTATION_BATCH_MAX = 50;
export const SOURCE_ANNOTATIONS_MAX = 8_000;
export const SOURCE_ANNOTATION_NOTE_MAX = 4_000;
export const SOURCE_ANNOTATION_TAGS_MAX = 20;
export const SOURCE_ANNOTATION_TAG_MAX = 80;
export const SOURCE_TITLE_MAX = 300;
export const SOURCE_AUTHORS_MAX = 20;
export const SOURCE_AUTHOR_MAX = 200;
export const SOURCE_TAGS_MAX = 20;
export const SOURCE_TAG_MAX = 80;
const SOURCE_KEY_PATTERN = /^[A-Za-z0-9_:.#$%&+?<>~/-]+$/;

const NOTE_LIMIT = `a source annotation note is limited to ${SOURCE_ANNOTATION_NOTE_MAX} characters`;
const TAG_LIMIT = `source annotation tags are limited to ${SOURCE_ANNOTATION_TAGS_MAX} non-empty tags of ${SOURCE_ANNOTATION_TAG_MAX} characters`;
const noSource = (id: string) => notFound(`there is no source "${id}" on the shelf`, SOURCE_HINT, 'sourceId');
const badAnnotationId = (id: string) => invalid(`params.ops[].annotationId "${id}" is not an annotation id`, ANNOTATION_HINT, 'annotationId');
const noAnnotation = (id: string) => notFound(`there is no source annotation "${id}"`, ANNOTATION_HINT, 'annotationId');
const idParam = (op: Record<string, unknown>, key: 'sourceId' | 'annotationId') => requireNonBlankString(op, key, { maxChars: 13 });
const extraKeys = (op: Record<string, unknown>, keys: readonly string[]) => Object.keys(op).filter((key) => !keys.includes(key));

function sourcesOf(snapshot: ValidationSnapshot) {
  return snapshot.sources ?? { sources: [], annotations: [] };
}

function validAnchor(value: unknown): value is SourceAnchorParams {
  if (!isRecord(value) || !isRecord(value['address'])) return false;
  if (!Object.keys(value).every((key) => ['address', 'from', 'to', 'exact', 'prefix', 'suffix', 'rects', 'sourceSha', 'textSha'].includes(key))) return false;
  const address = value['address'];
  const keys = Object.keys(address);
  const addressValid = 'page' in address
    ? typeof address['page'] === 'number' && Number.isInteger(address['page']) && address['page'] >= 0 && keys.length === 1
    : typeof address['block'] === 'string' && address['block'] !== '' && keys.length === 1;
  const exact = value['exact'];
  const prefix = value['prefix'];
  const suffix = value['suffix'];
  const rects = value['rects'];
  const fraction = (coordinate: unknown) => typeof coordinate === 'number' && coordinate >= 0 && coordinate <= 1;
  return addressValid
    && typeof value['from'] === 'number' && Number.isInteger(value['from']) && value['from'] >= 0
    && typeof value['to'] === 'number' && Number.isInteger(value['to']) && value['to'] > value['from']
    && typeof exact === 'string' && exact.length > 0 && [...exact].length <= 4_000 && value['to'] - value['from'] === exact.length
    && typeof prefix === 'string' && [...prefix].length <= 32
    && typeof suffix === 'string' && [...suffix].length <= 32
    && typeof value['sourceSha'] === 'string' && typeof value['textSha'] === 'string'
    && (rects === undefined || (Array.isArray(rects) && rects.every((rect) => isRecord(rect)
      && fraction(rect['x']) && fraction(rect['y']) && fraction(rect['w']) && fraction(rect['h'])
      && Object.keys(rect).every((key) => ['x', 'y', 'w', 'h'].includes(key)))));
}

function validTags(value: unknown): value is readonly string[] {
  return Array.isArray(value)
    && value.length <= SOURCE_ANNOTATION_TAGS_MAX
    && value.every((tag) => typeof tag === 'string' && tag.trim() !== '' && [...tag].length <= SOURCE_ANNOTATION_TAG_MAX);
}

function validOptionalNote(value: unknown): value is string | undefined {
  return value === undefined || (typeof value === 'string' && [...value].length <= SOURCE_ANNOTATION_NOTE_MAX);
}

function validateCreate(op: Record<string, unknown>, snapshot: ValidationSnapshot): Result<SourceAnnotationCreateOp, CommandError> {
  const extra = extraKeys(op, ['action', 'sourceId', 'kind', 'anchor', 'note', 'tags']);
  if (extra.length > 0) return invalid(`a create op does not take ${extra.map((key) => `"${key}"`).join(', ')}`, 'pass only action, sourceId, kind, anchor, note and tags', 'ops');
  const sourceId = idParam(op, 'sourceId');
  if (!sourceId.ok) return sourceId;
  if (!SOURCE_ID_PATTERN.test(sourceId.value)) return invalid(`params.ops[].sourceId "${sourceId.value}" is not a source id`, SOURCE_HINT, 'sourceId');
  const source = sourcesOf(snapshot).sources.find((candidate) => candidate.id === sourceId.value);
  if (source === undefined) return noSource(sourceId.value);
  if (source.text === undefined) return invalid(`the source "${source.title}" has no selectable text, so it cannot take a highlight or citation`, 'choose a source with a reading projection', 'sourceId');
  if (op['kind'] !== 'highlight' && op['kind'] !== 'citation') return invalid('params.ops[].kind must be "highlight" or "citation"', 'pass kind as "highlight" or "citation"', 'kind');
  if (!validAnchor(op['anchor'])) return invalid('params.ops[].anchor is not a complete passage anchor', ANCHOR_HINT, 'anchor');
  const anchor = op['anchor'];
  if (source.sha256 !== undefined && anchor.sourceSha !== source.sha256) return invalid('params.ops[].anchor does not belong to the source’s saved bytes', ANCHOR_HINT, 'anchor');
  if (anchor.textSha !== source.text.sha256) return invalid('params.ops[].anchor does not belong to the source’s reading projection', ANCHOR_HINT, 'anchor');
  if (!validOptionalNote(op['note'])) return limitExceeded(NOTE_LIMIT, 'shorten the note', 'note');
  if (op['tags'] !== undefined && !validTags(op['tags'])) return invalid(TAG_LIMIT, 'shorten the tags', 'tags');
  return ok({
    action: 'create',
    sourceId: sourceId.value,
    kind: op['kind'],
    anchor: op['anchor'],
    ...(op['note'] === undefined ? {} : { note: op['note'] as string }),
    ...(op['tags'] === undefined ? {} : { tags: [...(op['tags'] as readonly string[])] }),
  });
}

function annotationParam(op: Record<string, unknown>, snapshot: ValidationSnapshot): Result<string, CommandError> {
  const annotationId = idParam(op, 'annotationId');
  if (!annotationId.ok) return annotationId;
  if (!ANNOTATION_ID_PATTERN.test(annotationId.value)) return badAnnotationId(annotationId.value);
  if (!sourcesOf(snapshot).annotations.some((annotation) => annotation.id === annotationId.value)) return noAnnotation(annotationId.value);
  return ok(annotationId.value);
}

function validateUpdate(op: Record<string, unknown>, snapshot: ValidationSnapshot): Result<SourceAnnotationUpdateOp, CommandError> {
  const extra = extraKeys(op, ['action', 'annotationId', 'note', 'tags']);
  if (extra.length > 0) return invalid(`an update op does not take ${extra.map((key) => `"${key}"`).join(', ')}`, 'pass only action, annotationId, note and tags', 'ops');
  const annotationId = annotationParam(op, snapshot);
  if (!annotationId.ok) return annotationId;
  const note = op['note'];
  const tags = op['tags'];
  if (note === undefined && tags === undefined) return invalid('an update op changes neither note nor tags', 'pass note or tags', 'ops');
  if (note !== undefined && note !== null && (typeof note !== 'string' || [...note].length > SOURCE_ANNOTATION_NOTE_MAX)) return limitExceeded(NOTE_LIMIT, 'shorten the note, or pass null to remove it', 'note');
  if (tags !== undefined && tags !== null && !validTags(tags)) return invalid(TAG_LIMIT, 'shorten the tags, or pass null to remove them', 'tags');
  return ok({
    action: 'update',
    annotationId: annotationId.value,
    ...(note === undefined ? {} : { note: note as string | null }),
    ...(tags === undefined ? {} : { tags: tags === null ? null : [...(tags as readonly string[])] }),
  });
}

function validateDelete(op: Record<string, unknown>, snapshot: ValidationSnapshot): Result<SourceAnnotationDeleteOp, CommandError> {
  const extra = extraKeys(op, ['action', 'annotationId']);
  if (extra.length > 0) return invalid(`a delete op does not take ${extra.map((key) => `"${key}"`).join(', ')}`, 'pass only action and annotationId', 'ops');
  const annotationId = annotationParam(op, snapshot);
  if (!annotationId.ok) return annotationId;
  return ok({ action: 'delete', annotationId: annotationId.value });
}

const sourceAnnotate = defineCommand<SourceAnnotateParams>('source.annotate', {
  mutates: 'project',
  // A highlight is the writer's ordinary annotation. For an agent it is a write that needs approval (§2.4).
  agentRisk: 'write-confirm',
  undo: 'compensable',
  params: ['ops'],
  validate: (p, snapshot) => {
    const rawOps = p['ops'];
    if (!Array.isArray(rawOps) || rawOps.length === 0) return invalid('params.ops must be a non-empty list of annotation operations', 'pass at least one annotation operation', 'ops');
    if (rawOps.length > SOURCE_ANNOTATION_BATCH_MAX) return limitExceeded(`params.ops has ${rawOps.length} operations; one batch is limited to ${SOURCE_ANNOTATION_BATCH_MAX}`, 'split the batch', 'ops');
    const ops: SourceAnnotationOp[] = [];
    const targeted = new Set<string>();
    let creates = 0;
    let deletes = 0;
    for (const [index, raw] of rawOps.entries()) {
      if (!isRecord(raw)) return invalid(`params.ops[${index}] must be an object`, 'pass annotation operations as objects', 'ops');
      let op: Result<SourceAnnotationOp, CommandError>;
      if (raw['action'] === 'create') {
        op = validateCreate(raw, snapshot);
        creates += 1;
      } else if (raw['action'] === 'update') op = validateUpdate(raw, snapshot);
      else if (raw['action'] === 'delete') op = validateDelete(raw, snapshot);
      else return invalid(`params.ops[${index}].action must be "create", "update" or "delete"`, 'pass a supported annotation action', 'ops');
      if (!op.ok) return op;
      if (op.value.action !== 'create') {
        if (targeted.has(op.value.annotationId)) return invalid(`the batch touches annotation "${op.value.annotationId}" twice`, 'split conflicting operations into separate commands', 'ops');
        targeted.add(op.value.annotationId);
        if (op.value.action === 'delete') deletes += 1;
      }
      ops.push(op.value);
    }
    const existing = sourcesOf(snapshot).annotations.length;
    if (existing + creates - deletes > SOURCE_ANNOTATIONS_MAX) return limitExceeded(`the shelf already holds ${existing} annotations; the cap is ${SOURCE_ANNOTATIONS_MAX}`, 'delete annotations you no longer need', 'ops');
    return ok({ ops });
  },
});

function sourceParam(value: Record<string, unknown>, snapshot: ValidationSnapshot) {
  const sourceId = idParam(value, 'sourceId');
  if (!sourceId.ok) return sourceId;
  if (!SOURCE_ID_PATTERN.test(sourceId.value)) return invalid(`params.sourceId "${sourceId.value}" is not a source id`, SOURCE_HINT, 'sourceId');
  const source = sourcesOf(snapshot).sources.find((candidate) => candidate.id === sourceId.value);
  if (source === undefined) return noSource(sourceId.value);
  return ok({ sourceId: sourceId.value, source });
}

function validSourceList(value: unknown, countMax: number, charsMax: number): value is readonly string[] {
  return Array.isArray(value)
    && value.length <= countMax
    && value.every((entry) => typeof entry === 'string' && entry.trim() !== '' && [...entry].length <= charsMax);
}

function sameList(left: readonly unknown[] | undefined, right: readonly unknown[] | undefined): boolean {
  return left?.length === right?.length && (left ?? []).every((entry, index) => entry === right?.[index]);
}

const sourceRename = defineCommand<SourceRenameParams>('source.rename', {
  mutates: 'project',
  agentRisk: 'write-auto',
  undo: 'compensable',
  params: ['sourceId', 'title'],
  validate: (p, snapshot) => {
    const found = sourceParam(p, snapshot);
    if (!found.ok) return found;
    if (typeof p['title'] !== 'string') return invalid('params.title must be a string', 'pass the source title', 'title');
    const title = p['title'].trim();
    if (title === '') return invalid('params.title must not be blank', 'pass the source title', 'title');
    if ([...title].length > SOURCE_TITLE_MAX) return limitExceeded(`a source title is limited to ${SOURCE_TITLE_MAX} characters`, 'shorten the title', 'title');
    if (title === found.value.source.title) return invalid('the source already has that title', 'change the title before saving', 'title');
    return ok({ sourceId: found.value.sourceId, title });
  },
});

const sourceSetMeta = defineCommand<SourceSetMetaParams>('source.setMeta', {
  mutates: 'project',
  agentRisk: 'write-auto',
  undo: 'compensable',
  params: ['sourceId', 'patch'],
  validate: (p, snapshot) => {
    const found = sourceParam(p, snapshot);
    if (!found.ok) return found;
    const raw = p['patch'];
    if (!isRecord(raw)) return invalid('params.patch must be an object', 'pass the metadata fields to change', 'patch');
    const extra = extraKeys(raw, ['authors', 'year', 'bibliographyKey', 'tags', 'url']);
    if (extra.length > 0) return invalid(`a source metadata patch does not take ${extra.map((key) => `"${key}"`).join(', ')}`, 'pass only authors, year, bibliographyKey, tags and url', 'patch');
    if (Object.keys(raw).length === 0) return invalid('a source metadata patch is empty', 'pass at least one metadata field', 'patch');
    const source = found.value.source;
    const patch: Record<string, unknown> = {};
    const changed: string[] = [];
    if (raw['authors'] !== undefined) {
      const value = raw['authors'];
      if (value !== null && !validSourceList(value, SOURCE_AUTHORS_MAX, SOURCE_AUTHOR_MAX)) return invalid(`source authors are limited to ${SOURCE_AUTHORS_MAX} non-empty names of ${SOURCE_AUTHOR_MAX} characters`, 'shorten the author list, or pass null to remove it', 'authors');
      patch['authors'] = value === null ? null : [...(value as readonly string[])];
      if (value === null ? source.authors !== undefined : !sameList(source.authors, value as readonly string[])) changed.push('authors');
    }
    if (raw['year'] !== undefined) {
      const value = raw['year'];
      if (value !== null && (typeof value !== 'number' || !Number.isSafeInteger(value) || value < CITATION_YEAR_MIN || value > CITATION_YEAR_MAX)) return invalid(`params.patch.year must be a whole year from ${CITATION_YEAR_MIN} to ${CITATION_YEAR_MAX} or null`, 'pass a printing year, or null to remove it', 'year');
      patch['year'] = value;
      if (value !== source.year) changed.push('year');
    }
    if (raw['bibliographyKey'] !== undefined) {
      const value = raw['bibliographyKey'];
      if (value !== null && (typeof value !== 'string' || value.trim() === '' || !SOURCE_KEY_PATTERN.test(value.trim()))) return invalid('params.patch.bibliographyKey must be a citation key or null', 'use letters, digits and _ : . # $ % & + ? < > ~ / - only, or pass null to remove it', 'bibliographyKey');
      patch['bibliographyKey'] = typeof value === 'string' ? value.trim() : null;
      if (patch['bibliographyKey'] !== source.bibliographyKey) changed.push('bibliographyKey');
    }
    if (raw['url'] !== undefined) {
      const value = raw['url'];
      if (value !== null && (typeof value !== 'string' || !validSourceAddress(value))) return invalid(`params.patch.url must be an http or https address of at most ${SOURCE_ADDRESS_MAX.toLocaleString('en-US')} characters, or null`, 'pass the page’s address as the writer knows it, or null to remove it', 'url');
      patch['url'] = typeof value === 'string' ? value.trim() : null;
      if ((patch['url'] ?? null) !== (source.origin?.url ?? null)) changed.push('url');
    }
    if (raw['tags'] !== undefined) {
      const value = raw['tags'];
      if (value !== null && !validSourceList(value, SOURCE_TAGS_MAX, SOURCE_TAG_MAX)) return invalid(`source tags are limited to ${SOURCE_TAGS_MAX} non-empty tags of ${SOURCE_TAG_MAX} characters`, 'shorten the tag list, or pass null to remove it', 'tags');
      patch['tags'] = value === null ? null : [...(value as readonly string[])];
      if (value === null ? source.tags !== undefined : !sameList(source.tags, value as readonly string[])) changed.push('tags');
    }
    if (changed.length === 0) return invalid('the source metadata patch changes nothing', 'change a field before saving', 'patch');
    for (const key of Object.keys(patch)) if (!changed.includes(key)) delete patch[key];
    return ok({ sourceId: found.value.sourceId, patch: patch as SourceMetaPatch });
  },
});

const sourceDelete = defineCommand<SourceDeleteParams>('source.delete', {
  mutates: 'project',
  // Deleting a source also removes its annotations, so an agent needs the writer's confirmation (§2.4).
  agentRisk: 'write-confirm',
  undo: 'compensable',
  params: ['sourceId', 'deleteCitations'],
  validate: (p, snapshot) => {
    const sourceId = idParam(p, 'sourceId');
    if (!sourceId.ok) return sourceId;
    if (!SOURCE_ID_PATTERN.test(sourceId.value)) return invalid(`params.sourceId "${sourceId.value}" is not a source id`, SOURCE_HINT, 'sourceId');
    if (!sourcesOf(snapshot).sources.some((source) => source.id === sourceId.value)) return noSource(sourceId.value);
    const deleteCitations = p['deleteCitations'];
    if (deleteCitations !== undefined && typeof deleteCitations !== 'boolean') return invalid('params.deleteCitations must be a boolean', 'pass deleteCitations as true only when the citations may be deleted with the source', 'deleteCitations');
    const citations = sourcesOf(snapshot).annotations.filter((annotation) => annotation.sourceId === sourceId.value && annotation.kind === 'citation').length;
    // §5.4: a record that cites the source keeps it alive too; the refusal names the records, and deleting with
    // deleteCitations removes those citations from the records as well.
    const citing = (snapshot.research?.records ?? []).filter((record) => record.citations.some((citation) => citation.sourceId === sourceId.value));
    if ((citations > 0 || citing.length > 0) && deleteCitations !== true) {
      const names = citing.slice(0, 3).map((record) => `"${record.title}"`).join(', ');
      const listed = citing.length > 3 ? `${names} and ${citing.length - 3} more` : names;
      return invalid(
        citing.length > 0
          ? `the source is cited in ${citing.length === 1 ? 'a research record' : `${citing.length} research records`} (${listed}), so it was not deleted`
          : `the source is cited ${citations === 1 ? 'once' : `${citations} times`}, so it was not deleted`,
        'pass deleteCitations as true only when those citations may be deleted with it',
        'sourceId',
      );
    }
    return ok({ sourceId: sourceId.value, ...(deleteCitations === undefined ? {} : { deleteCitations }) });
  },
});

const sourceRetext = defineCommand<SourceRetextParams>('source.retext', {
  mutates: 'project',
  // Re-extraction rewrites the reading projection and can rewrite anchors, so an agent needs the writer's confirmation (§5.4).
  agentRisk: 'write-confirm',
  undo: 'compensable',
  params: ['sourceId', 'stagingId'],
  validate: (p, snapshot) => {
    const sourceId = idParam(p, 'sourceId');
    if (!sourceId.ok) return sourceId;
    if (!SOURCE_ID_PATTERN.test(sourceId.value)) return invalid(`params.sourceId "${sourceId.value}" is not a source id`, SOURCE_HINT, 'sourceId');
    const source = sourcesOf(snapshot).sources.find((candidate) => candidate.id === sourceId.value);
    if (source === undefined) return noSource(sourceId.value);
    if (source.text === undefined) return invalid('this source has no reading projection to re-extract — a scan carries no text', 're-extract a source that has a projection', 'sourceId');
    const stagingId = requireNonBlankString(p, 'stagingId', { maxChars: 64 });
    if (!stagingId.ok) return stagingId;
    return ok({ sourceId: sourceId.value, stagingId: stagingId.value });
  },
});

const sourceReanchor = defineCommand<SourceReanchorParams>('source.reanchor', {
  mutates: 'project',
  // Re-pointing an anchor rewrites what a highlight or citation means, so an agent needs the writer's confirmation (§5.5).
  agentRisk: 'write-confirm',
  undo: 'compensable',
  params: ['annotationId', 'anchor'],
  validate: (p, snapshot) => {
    const annotationId = idParam(p, 'annotationId');
    if (!annotationId.ok) return annotationId;
    if (!ANNOTATION_ID_PATTERN.test(annotationId.value)) return invalid(`params.annotationId "${annotationId.value}" is not an annotation id`, ANNOTATION_HINT, 'annotationId');
    const annotation = sourcesOf(snapshot).annotations.find((candidate) => candidate.id === annotationId.value);
    if (annotation === undefined) return noAnnotation(annotationId.value);
    const source = sourcesOf(snapshot).sources.find((candidate) => candidate.id === annotation.sourceId);
    if (source === undefined) return invalid('the source the annotation belongs to is no longer on the shelf', ANCHOR_HINT, 'anchor');
    if (source.text === undefined) return invalid(`the source "${source.title}" has no selectable text, so the annotation cannot be re-anchored`, 'choose a source with a reading projection', 'anchor');
    if (!validAnchor(p['anchor'])) return invalid('params.anchor is not a complete passage anchor', ANCHOR_HINT, 'anchor');
    const anchor = p['anchor'];
    if (source.sha256 !== undefined && anchor.sourceSha !== source.sha256) return invalid('params.anchor does not belong to the source’s saved bytes', ANCHOR_HINT, 'anchor');
    if (anchor.textSha !== source.text.sha256) return invalid('params.anchor does not belong to the source’s reading projection', ANCHOR_HINT, 'anchor');
    return ok({ annotationId: annotationId.value, anchor });
  },
});

/* ------------------------------------------------------------------ *
 * The research record (sources-and-evidence.md §6.1)
 * ------------------------------------------------------------------ */

const RECORD_ID_PATTERN = /^r_[0-9A-HJKMNP-TV-Z]{10}$/;
const CITATION_ID_PATTERN = /^c_[0-9]+$/;
const RESEARCH_TITLE_MAX = 200;
const RESEARCH_BODY_MAX = 20_000;
const RESEARCH_RECORDS_MAX = 2_000;
const RESEARCH_HINT = 'open the research record in the Sources view';
const RECORD_HINT = 'pass a non-blank title and a Markdown body';
const CITATION_KEYS = ['id', 'sourceId', 'annotationId', 'address', 'start', 'end', 'quote', 'status', 'candidates', 'stance', 'verifiedAt'];
const RESEARCH_CITATION_STATUSES = new Set<string>(['verified', 'moved', 'ambiguous', 'drifted', 'missing']);
const RESEARCH_GAP_STATUSES = new Set<string>(['open', 'resolved', 'dropped']);

const researchRecordsOf = (snapshot: ValidationSnapshot) => snapshot.research?.records ?? [];

function validResearchAddress(value: unknown): value is { readonly page: number } | { readonly block: string } {
  if (!isRecord(value)) return false;
  const keys = Object.keys(value);
  if ('page' in value) return typeof value['page'] === 'number' && Number.isInteger(value['page']) && value['page'] >= 0 && keys.length === 1;
  return typeof value['block'] === 'string' && value['block'] !== '' && keys.length === 1;
}

function validCitationInput(value: unknown): value is ResearchCitationParams {
  if (!isRecord(value)) return false;
  if (!Object.keys(value).every((key) => CITATION_KEYS.includes(key))) return false;
  if (typeof value['id'] !== 'string' || !CITATION_ID_PATTERN.test(value['id'])) return false;
  if (typeof value['sourceId'] !== 'string' || value['sourceId'] === '') return false;
  if (value['annotationId'] !== undefined && typeof value['annotationId'] !== 'string') return false;
  if (!validResearchAddress(value['address'])) return false;
  const start = value['start'];
  const end = value['end'];
  if (typeof start !== 'number' || !Number.isInteger(start) || start < 0) return false;
  if (typeof end !== 'number' || !Number.isInteger(end) || end <= start) return false;
  if (typeof value['quote'] !== 'string' || value['quote'].length === 0 || [...value['quote']].length > 4_000) return false;
  if (value['status'] !== undefined && (typeof value['status'] !== 'string' || !RESEARCH_CITATION_STATUSES.has(value['status']))) return false;
  if (value['stance'] !== undefined && value['stance'] !== 'support' && value['stance'] !== 'counter') return false;
  if (value['verifiedAt'] !== undefined && typeof value['verifiedAt'] !== 'string') return false;
  const candidates = value['candidates'];
  if (candidates !== undefined) {
    if (!Array.isArray(candidates)) return false;
    for (const candidate of candidates) {
      if (!isRecord(candidate) || !Object.keys(candidate).every((key) => ['address', 'start', 'end'].includes(key))) return false;
      if (!validResearchAddress(candidate['address'])) return false;
      if (typeof candidate['start'] !== 'number' || !Number.isInteger(candidate['start']) || candidate['start'] < 0) return false;
      if (typeof candidate['end'] !== 'number' || !Number.isInteger(candidate['end']) || candidate['end'] <= candidate['start']) return false;
    }
  }
  return true;
}

function normalizeCitation(value: ResearchCitationParams): ResearchCitationParams {
  return {
    id: value.id,
    sourceId: value.sourceId,
    ...(value.annotationId === undefined ? {} : { annotationId: value.annotationId }),
    address: 'page' in value.address ? { page: value.address.page } : { block: value.address.block },
    start: value.start,
    end: value.end,
    quote: value.quote,
    ...(value.status === undefined ? {} : { status: value.status }),
    ...(value.candidates === undefined ? {} : { candidates: value.candidates.map((candidate) => ({ address: 'page' in candidate.address ? { page: candidate.address.page } : { block: candidate.address.block }, start: candidate.start, end: candidate.end })) }),
    ...(value.stance === undefined ? {} : { stance: value.stance }),
    ...(value.verifiedAt === undefined ? {} : { verifiedAt: value.verifiedAt }),
  };
}

function citationList(value: unknown, field: string): Result<ResearchCitationParams[], CommandError> {
  if (value === undefined) return ok([]);
  if (!Array.isArray(value)) return invalid(`params.${field} must be a list of citations`, 'pass citations as an array', field);
  const out: ResearchCitationParams[] = [];
  const seen = new Set<string>();
  for (const [index, item] of value.entries()) {
    if (!validCitationInput(item)) {
      return invalid(`params.${field}[${index}] is not a citation: id c_N (c_ followed by digits), sourceId, address, start, end and a quote of at most 4000 characters are required`, 'pass each citation with its source, address, span, quote and status', `${field}[${index}]`);
    }
    if (seen.has(item.id)) {
      return invalid(`params.${field}[${index}].id "${item.id}" is already used by another citation in this record`, 'give each citation its own id, so an answer’s markers resolve to one passage', `${field}[${index}]`);
    }
    seen.add(item.id);
    out.push(normalizeCitation(item));
  }
  return ok(out);
}

function recordTitle(value: unknown): Result<string, CommandError> {
  if (typeof value !== 'string') return invalid('params.title is required and must be text', RECORD_HINT, 'title');
  const title = value.trim();
  if (title === '') return invalid('params.title must not be blank', RECORD_HINT, 'title');
  if ([...title].length > RESEARCH_TITLE_MAX) return limitExceeded(`a record title is limited to ${RESEARCH_TITLE_MAX} characters`, 'shorten the title', 'title');
  return ok(title);
}

function recordBody(value: unknown): Result<string, CommandError> {
  if (typeof value !== 'string') return invalid('params.body is required and must be Markdown text', RECORD_HINT, 'body');
  if ([...value].length > RESEARCH_BODY_MAX) return limitExceeded(`a record body is limited to ${RESEARCH_BODY_MAX} characters`, 'shorten the body', 'body');
  return ok(value);
}

const optionalIdText = (p: Record<string, unknown>, key: 'sessionId' | 'turnId'): Result<string | undefined, CommandError> => {
  const value = p[key];
  if (value === undefined) return ok(undefined);
  if (typeof value !== 'string' || value.trim() === '' || [...value].length > 200) return invalid(`params.${key} must be a non-blank id of at most 200 characters`, `pass the turn or session the record came from`, key);
  return ok(value);
};

const researchSave = defineCommand<ResearchSaveParams>('research.save', {
  mutates: 'project',
  agentRisk: 'write-confirm',
  undo: 'compensable',
  params: ['id', 'kind', 'title', 'body', 'citations', 'origin', 'sessionId', 'turnId'],
  validate: (p, snapshot) => {
    const records = researchRecordsOf(snapshot);
    const id = p['id'];
    let existing: (typeof records)[number] | undefined;
    if (id !== undefined) {
      if (typeof id !== 'string' || !RECORD_ID_PATTERN.test(id)) return invalid(`params.id "${String(id)}" is not a record id`, RESEARCH_HINT, 'id');
      existing = records.find((record) => record.id === id);
      if (existing === undefined) return notFound(`there is no research record "${id}"`, RESEARCH_HINT, 'id');
      if (existing.kind === 'gap') return invalid('a gap is changed through research.gap, never research.save', 'close or change the gap with research.gap', 'id');
    } else if (records.length >= RESEARCH_RECORDS_MAX) {
      return limitExceeded(`the research record holds ${RESEARCH_RECORDS_MAX} records, the most a project may keep`, 'delete a record before adding another', 'id');
    }
    const kind = p['kind'];
    if (kind !== 'answer' && kind !== 'finding') return invalid('params.kind must be "answer" or "finding"', 'save a gap with research.gap', 'kind');
    if (existing !== undefined && existing.kind !== kind) return invalid(`the record "${existing.title}" is ${existing.kind === 'answer' ? 'an answer' : 'a finding'}; its kind cannot change`, 'open a new record for another kind', 'kind');
    const title = recordTitle(p['title']);
    if (!title.ok) return title;
    const body = recordBody(p['body']);
    if (!body.ok) return body;
    const suppliedCitations = p['citations'] !== undefined;
    const citations = citationList(p['citations'], 'citations');
    if (!citations.ok) return citations;
    const origin = p['origin'];
    if (origin !== undefined && origin !== 'writer' && origin !== 'agent') return invalid('params.origin must be "writer" or "agent"', 'leave origin out to stamp the issuer', 'origin');
    const sessionId = optionalIdText(p, 'sessionId');
    if (!sessionId.ok) return sessionId;
    const turnId = optionalIdText(p, 'turnId');
    if (!turnId.ok) return turnId;
    return ok({
      ...(id === undefined ? {} : { id: id as string }),
      kind: kind as 'answer' | 'finding',
      title: title.value,
      body: body.value,
      ...(existing !== undefined && !suppliedCitations ? {} : { citations: citations.value }),
      ...(origin === undefined ? {} : { origin: origin as 'writer' | 'agent' }),
      ...(sessionId.value === undefined ? {} : { sessionId: sessionId.value }),
      ...(turnId.value === undefined ? {} : { turnId: turnId.value }),
    } as ResearchSaveParams);
  },
});

const researchGap = defineCommand<ResearchGapParams>('research.gap', {
  mutates: 'project',
  agentRisk: 'write-confirm',
  undo: 'compensable',
  params: ['id', 'title', 'body', 'citations', 'origin', 'status', 'supersededBy', 'sessionId', 'turnId'],
  validate: (p, snapshot) => {
    const records = researchRecordsOf(snapshot);
    const id = p['id'];
    let existing: (typeof records)[number] | undefined;
    if (id !== undefined) {
      if (typeof id !== 'string' || !RECORD_ID_PATTERN.test(id)) return invalid(`params.id "${String(id)}" is not a record id`, RESEARCH_HINT, 'id');
      existing = records.find((record) => record.id === id);
      if (existing === undefined) return notFound(`there is no research record "${id}"`, RESEARCH_HINT, 'id');
      if (existing.kind !== 'gap') return invalid(`the record "${existing.title}" is not a gap, so research.gap does not change it`, 'edit an answer or finding with research.save', 'id');
      const changes = ['title', 'body', 'citations', 'status', 'supersededBy'].filter((key) => p[key] !== undefined);
      if (changes.length === 0) return invalid('a research.gap update changes nothing', 'pass status, title, body, citations or supersededBy', 'status');
    } else {
      if (records.length >= RESEARCH_RECORDS_MAX) return limitExceeded(`the research record holds ${RESEARCH_RECORDS_MAX} records, the most a project may keep`, 'delete a record before adding another', 'id');
      if (p['supersededBy'] !== undefined) return invalid('a gap that does not exist yet cannot be superseded', 'create the gap first, then name the record that answered it', 'supersededBy');
    }
    const out: { -readonly [K in keyof ResearchGapParams]: ResearchGapParams[K] } = {};
    if (id !== undefined) out.id = id as string;
    if (existing === undefined || p['title'] !== undefined) {
      const title = recordTitle(p['title']);
      if (!title.ok) return title;
      out.title = title.value;
    }
    if (existing === undefined || p['body'] !== undefined) {
      const body = recordBody(p['body']);
      if (!body.ok) return body;
      out.body = body.value;
    }
    if (p['citations'] !== undefined) {
      const citations = citationList(p['citations'], 'citations');
      if (!citations.ok) return citations;
      out.citations = citations.value;
    }
    if (p['status'] !== undefined) {
      if (typeof p['status'] !== 'string' || !RESEARCH_GAP_STATUSES.has(p['status'])) return invalid('params.status must be "open", "resolved" or "dropped"', 'close the gap as resolved or dropped, or reopen it', 'status');
      out.status = p['status'] as ResearchGapParams['status'];
    }
    if (p['supersededBy'] !== undefined) {
      const target = p['supersededBy'];
      if (target === null) out.supersededBy = null;
      else {
        const named = typeof target === 'string' && RECORD_ID_PATTERN.test(target) ? records.find((record) => record.id === target) : undefined;
        if (named === undefined || named.id === id) {
          return invalid(`params.supersededBy "${String(target)}" is not another record of this project`, 'name the record that answered this gap, or pass null to clear it', 'supersededBy');
        }
        // §6.1: a gap is superseded by the answer or finding that answered it, never by another gap.
        if (named.kind === 'gap') {
          return invalid(`params.supersededBy "${named.id}" is another gap; a gap is superseded by the answer or finding that answered it`, 'name the answer or finding that answered this gap, or pass null to clear it', 'supersededBy');
        }
        out.supersededBy = named.id;
      }
    }
    if (existing === undefined) {
      const origin = p['origin'];
      if (origin !== undefined && origin !== 'writer' && origin !== 'agent') return invalid('params.origin must be "writer" or "agent"', 'leave origin out to stamp the issuer', 'origin');
      const sessionId = optionalIdText(p, 'sessionId');
      if (!sessionId.ok) return sessionId;
      const turnId = optionalIdText(p, 'turnId');
      if (!turnId.ok) return turnId;
      if (origin !== undefined) out.origin = origin as 'writer' | 'agent';
      if (sessionId.value !== undefined) out.sessionId = sessionId.value;
      if (turnId.value !== undefined) out.turnId = turnId.value;
    }
    return ok(out as ResearchGapParams);
  },
});

export const sourceValidationCommands = { sourceAnnotate, sourceRename, sourceSetMeta, sourceDelete, sourceRetext, sourceReanchor } as const;
export const researchValidationCommands = { researchSave, researchGap } as const;
