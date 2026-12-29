/**
 * The prose a call would write, as a hook reads it (hooks.md §3): the prose fields of a native write tool (`WRITTEN_TEXT`), every
 * string of an external tool's arguments, and the draft the loop staged (`STAGED_PROSE`). The reader throws when it cannot read all
 * of it, so the runner reports "the hook could not run" rather than passing text it never saw.
 */

import { metadataFor } from '../metadata.js';
import type { CallParams } from '../types.js';
import { isRecord } from '../util.js';

/** The top-level params whose value is prose, for a tool `WRITTEN_TEXT` has no row for (a read, which writes nothing). */
const PROSE_PARAMS: readonly string[] = ['text', 'body', 'notes', 'synopsis', 'ink'];
const LEAVES_MAX = 500;
const DEPTH_MAX = 6;

/**
 * Where the text a native write tool puts in the project sits in its params, and which of its other strings a hook does not read. A
 * path is a param name, `.` into an object and `[]` through a list (`entries[].aliases[]`). `read` is prose the call writes: a canon
 * entry's name, aliases and description are canon text, and a document's title is the writer's. `skip` is every other free string: a
 * reference to a node, a title used to find one, the brief a model drafts from (the draft itself is read from the staged proposal), a
 * short label or a search term. A string in neither list is text the hook cannot read (`unreadText`), and `test/hooks.test.ts` holds
 * that every free string of every write tool is in one of the two.
 */
interface WrittenText {
  readonly read: readonly string[];
  readonly skip: readonly string[];
}

export const WRITTEN_TEXT: Readonly<Record<string, WrittenText>> = {
  'meta.set': { read: [], skip: ['targets[]', 'status', 'label', 'keywords_add[]', 'keywords_remove[]'] },
  'notes.append': { read: ['text'], skip: ['doc'] },
  'synopsis.fill': { read: [], skip: ['docs[]'] },
  'scene.draft': { read: [], skip: ['doc', 'instruction', 'selection.exact', 'selection.prefix', 'selection.suffix'] },
  'binder.restructure': { read: ['ops[].title'], skip: ['ops[].parent', 'ops[].node', 'ops[].newParent'] },
  'export.compile': { read: [], skip: ['selection.root', 'template', 'recipeName'] },
  'codex.write': {
    read: ['entries[].name', 'entries[].aliases[]', 'entries[].description'],
    skip: ['entries[].id', 'entries[].type', 'entries[].exclude[]', 'entries[].attachTo[]', 'entries[].detachFrom[]', 'entries[].visualRefs[]'], // The bus only accepts a built-in or already-declared type, so this selects vocabulary rather than writing prose.
  },
  'doc.import': { read: ['title', 'body', 'synopsis'], skip: ['parent', 'keywords[]', 'status', 'label'] },
  'codex.import': { read: ['entries[].name', 'entries[].aliases[]', 'entries[].description'], skip: ['entries[].exclude[]', 'entries[].attachTo[]'] },
  'coherence.review': { read: [], skip: ['scope.docIds[]'] },
  'coherence.setFindingStatus': { read: ['note'], skip: ['findingId'] },
  'shots.derive': { read: [], skip: ['doc', 'styleNote'] },
  'shots.apply': { read: ['reply'], skip: ['doc', 'styleNote', 'briefId'] },
  'shots.annotate': { read: ['action'], skip: ['shots[]', 'image.assetId', 'spec.lens'] },
  'prompt.draft': { read: [], skip: ['shots[]', 'vendor', 'instruction'] },
  'dialogue.draft': { read: [], skip: ['doc', 'instruction', 'fromBeats[]'] },
  'scene.apply': { read: ['text'], skip: ['doc', 'selection.exact', 'selection.prefix', 'selection.suffix', 'briefId'] },
  'dialogue.apply': { read: ['ink'], skip: ['doc', 'fromBeats[]', 'briefId'] },
  'notes.replace': { read: ['notes'], skip: ['doc'] },
  'synopsis.set': { read: ['synopsis'], skip: ['doc'] },
  'vocabulary.upsert': { read: [], skip: ['id', 'name', 'color'] },
  'filter.save': { read: [], skip: ['id', 'name', 'criteria.text', 'criteria.statusId', 'criteria.labelId', 'criteria.keywordsAll[]', 'criteria.keywordsAny[]'] },
  'goal.save': { read: [], skip: ['id', 'node', 'deadline'] },
  'memory.write': { read: ['title', 'body'], skip: ['slug', 'expectedDigest'] },
  'instructions.propose': { read: ['text'], skip: ['expectedDigest'] },
  // The research record writes a record's title, body and the quotes of its citations as project prose; ids, addresses,
  // spans, statuses, stances and timestamps select or describe evidence rather than write prose.
  'research.save': {
    read: ['title', 'body', 'citations[].quote'],
    skip: ['id', 'citations[].id', 'citations[].sourceId', 'citations[].annotationId', 'citations[].verifiedAt', 'sessionId', 'turnId'],
  },
  'research.gap': {
    read: ['title', 'body', 'citations[].quote'],
    skip: ['id', 'citations[].id', 'citations[].sourceId', 'citations[].annotationId', 'citations[].verifiedAt', 'supersededBy', 'sessionId', 'turnId'],
  },
  // The PR's picture, comic and timeline writes. A caption, alt text or placement note is the writer's text in the project; ids,
  // anchors (a quote used to find a paragraph), tags, references and labels are set aside.
  'pictures.annotate': { read: ['items[].caption', 'items[].alt', 'items[].note'], skip: ['items[].id', 'items[].tags[]'] },
  'pictures.attach': { read: ['attach[].note'], skip: ['attach[].assetId', 'attach[].to.doc', 'attach[].to.anchor', 'detach[]'] },
  'pictures.import': { read: ['caption', 'alt'], skip: ['stagingId', 'links[].doc', 'links[].anchor', 'source.label', 'source.server', 'source.tool'] },
  'pictures.place': { read: [], skip: ['assetId', 'doc', 'anchor'] },
  // The pages it writes are generated after approval and read from the staged draft (`proseOf`), not from its params.
  'pictures.transcribe': { read: [], skip: ['assetIds[]', 'language', 'secondRead.profileId', 'secondRead.model'] },
  'comic.derive': { read: [], skip: ['book', 'script'] },
  'comic.letter': { read: [], skip: ['book', 'page'] },
  'comic.scriptFromPages': { read: [], skip: ['book'] },
  'timeline.edit': { read: [], skip: ['ops[].nodeId', 'ops[].patch.pov', 'ops[].patch.after_add[]', 'ops[].patch.after_remove[]', 'ops[].newParentId', 'ops[].nodeIds[]', 'label'] },
};

/**
 * Every string of an external tool's arguments. A walk that stops short would let a hook pass text it never read, so a limit throws
 * (the runner turns that into "the hook could not run"). A number, a flag, and an empty list or object carry no prose and are not counted.
 */
function leavesOf(value: unknown, out: string[], depth = 0): void {
  const items: readonly unknown[] | undefined = Array.isArray(value) ? value : isRecord(value) ? Object.values(value) : undefined;
  const carries = typeof value === 'string' || (items !== undefined && items.length > 0);
  if (depth > DEPTH_MAX) {
    if (carries) throw new Error(`the arguments are nested over ${DEPTH_MAX} levels deep`);
    return;
  }
  if (typeof value === 'string') {
    if (out.length >= LEAVES_MAX) throw new Error(`the arguments hold over ${LEAVES_MAX} strings`);
    out.push(value);
  } else if (items !== undefined) {
    for (const item of items) leavesOf(item, out, depth + 1);
  }
}

/** The strings at `path` (see `WrittenText`), whatever lists lie on the way. */
function valuesAt(value: unknown, path: readonly string[], out: string[]): void {
  const [head, ...rest] = path;
  if (head === undefined) {
    if (typeof value === 'string') out.push(value);
    return;
  }
  const many = head.endsWith('[]');
  const child = isRecord(value) ? value[many ? head.slice(0, -2) : head] : undefined;
  if (!many) valuesAt(child, rest, out);
  else if (Array.isArray(child)) for (const item of child) valuesAt(item, rest, out);
}

/** A write tool the hooks have no account of, called with text: nothing says which of its strings are prose, so the hook cannot say it read them. */
function unreadText(tool: string, params: CallParams): void {
  if (!(metadataFor(tool)?.risk ?? '').startsWith('write')) return;
  const strings: string[] = [];
  leavesOf(params, strings);
  if (strings.some((text) => text.trim() !== '')) throw new Error(`the hook cannot read the text ${tool} writes`);
}

/**
 * The tools a model drafts the text of, and the part of the staged proposal that holds it: a string (`text`, `ink`) or a list (`items`,
 * `shots`). A proposal of one of these tools without that part is a shape the hook has no reader for (`proseOf`).
 */
export const STAGED_PROSE: Readonly<Record<string, { readonly key: string; readonly list: boolean }>> = {
  'scene.draft': { key: 'text', list: false },
  'dialogue.draft': { key: 'ink', list: false },
  'synopsis.fill': { key: 'items', list: true },
  'shots.derive': { key: 'shots', list: true },
  'prompt.draft': { key: 'items', list: true },
};

/** The prose of a drafted video prompt (`ref`): the words of its prompt and its audio cues, its negative prompt and its notes. Never the vendor or the mode. */
function promptProseOf(ref: unknown, out: string[]): void {
  if (!isRecord(ref)) return;
  leavesOf(ref['prompt'], out);
  leavesOf(ref['audio'], out);
  for (const key of ['negativePrompt', 'notes']) if (typeof ref[key] === 'string') out.push(ref[key]);
}

/**
 * The prose a call would write: the prose a native tool writes (`WRITTEN_TEXT`), every string of an external tool's arguments, and the
 * draft the loop staged (a scene's text, a dialogue's Ink, each synopsis, a derived shot's action and quotes, a drafted video prompt).
 * The brief behind a draft is not prose the call writes, so it is not read. It throws when it cannot read all of it: an external
 * tool's arguments past the walk's limits, a write tool it has no account of, or a staged draft of a shape it has no reader for.
 */
export function proseOf(tool: string, params: CallParams, proposal?: unknown): string {
  const parts: string[] = [];
  if (tool.startsWith('mcp__')) leavesOf(params, parts);
  else if (tool === 'synopsis.apply' || tool === 'prompt.apply' || tool === 'continuity.apply' || tool === 'coherence.apply') throw new Error(`the hook cannot read the text ${tool} writes`);
  else if (Object.hasOwn(WRITTEN_TEXT, tool)) for (const path of (WRITTEN_TEXT[tool] as WrittenText).read) valuesAt(params, path.split('.'), parts);
  else {
    unreadText(tool, params);
    for (const key of PROSE_PARAMS) if (typeof params[key] === 'string') parts.push(params[key]);
  }
  const staged = Object.hasOwn(STAGED_PROSE, tool) ? (STAGED_PROSE[tool] as { readonly key: string; readonly list: boolean }) : undefined;
  if (staged !== undefined && proposal !== undefined && typeof proposal !== 'string') {
    const held = isRecord(proposal) ? proposal[staged.key] : undefined;
    if (staged.list ? !Array.isArray(held) : typeof held !== 'string') throw new Error(`the hook cannot read the text ${tool} writes`);
  }
  if (typeof proposal === 'string') parts.push(proposal);
  else if (isRecord(proposal)) {
    // A transcription's staged proposal is its plan, and after approval the plan with the generated pages (`draft.pages[]`): each
    // page's read, and its second read, is text the call writes. A plan alone holds none.
    if (tool === 'pictures.transcribe' && isRecord(proposal['draft']) && Array.isArray(proposal['draft']['pages'])) {
      for (const page of proposal['draft']['pages']) {
        if (!isRecord(page)) continue;
        if (typeof page['text'] === 'string') parts.push(page['text']);
        if (typeof page['secondText'] === 'string') parts.push(page['secondText']);
      }
    }
    if (typeof proposal['text'] === 'string') parts.push(proposal['text']);
    if (typeof proposal['ink'] === 'string') parts.push(proposal['ink']);
    if (Array.isArray(proposal['items'])) {
      for (const item of proposal['items']) {
        if (!isRecord(item)) continue;
        if (typeof item['synopsis'] === 'string') parts.push(item['synopsis']);
        if (tool === 'prompt.draft') promptProseOf(item['ref'], parts);
      }
    }
    if (tool === 'shots.derive' && Array.isArray(proposal['shots'])) {
      for (const shot of proposal['shots']) {
        if (!isRecord(shot)) continue;
        if (typeof shot['action'] === 'string') parts.push(shot['action']);
        if (Array.isArray(shot['dialogueQuotes'])) for (const quote of shot['dialogueQuotes']) if (typeof quote === 'string') parts.push(quote);
      }
    }
  }
  return parts.join('\n');
}
