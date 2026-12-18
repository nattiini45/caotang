/** The mapping of fields, vocabulary values and codex rows, and the one `binder.importTree` the preview commits (import-preview.md). Pure. */

/* lingui-set comment="The import preview's notices and sentences. Interpolated values: words, partCount, chapters, scenes, images, comments, footnotes and codexRows are counts; megabytes and kilobytes are sizes; label and host name a download option; title, rowName and name are node or row names; documents and folders are the import's own counts; fileName is the file's name." */

import { plural, t } from '@lingui/core/macro';

import { codexImportCommands, type ImportTreeCodexEntry, type ImportTreeNode, type ImportTreeParams } from '@caotang/bus';

import { formatCount } from '../i18n/locale.js';
import { applyEdits, type PreviewEdits } from './edits.js';
import type { FieldTarget, PreviewCodexRow, PreviewHelpers, PreviewLoss, PreviewNode, PreviewPicture, PreviewPlan, ScanExtra } from './model.js';

/**
 * The codex rows' own text as scan parts (#54): a description and a page body are imported text like a scene's, so a passage that reads
 * like instructions to an AI is listed against the entry it would land in. A row the writer skips is not scanned: it is not imported.
 */
export function codexScanExtra(rows: readonly PreviewCodexRow[], answers: Readonly<Record<string, CodexAnswer>>): readonly ScanExtra[] {
  const parts: ScanExtra[] = [];
  for (const row of rows) {
    const answer = codexAnswerOf(row, answers);
    if (answer.action === 'skip') continue;
    const name = renamedTo(answer) ?? row.name;
    if (answer.action !== 'page') {
      parts.push({ label: name, text: name });
      if (row.description !== undefined && row.description !== '') parts.push({ label: name, text: row.description });
      if (row.aliases !== undefined && row.aliases.length > 0) parts.push({ label: name, text: row.aliases.join('\n') });
    }
    if (row.page !== undefined && row.page.body !== '') parts.push({ label: row.page.title === name ? name : `${name} — ${row.page.title}`, text: row.page.body });
  }
  return parts;
}

// ---------------------------------------------------------------------------------------------------------------------------
// Mapping: fields, vocabulary values and codex rows
// ---------------------------------------------------------------------------------------------------------------------------

export type ValueAnswer = { readonly action: 'add' } | { readonly action: 'map'; readonly termId: string } | { readonly action: 'ignore' };

export interface VocabularyTermLike {
  readonly id: string;
  readonly name: string;
}

/** A status or label value the project does not hold, by id or name (case-insensitively). */
export function unknownValues(values: readonly string[], terms: readonly VocabularyTermLike[]): string[] {
  const held = new Set(terms.flatMap((term) => [term.id.toLowerCase(), term.name.trim().toLowerCase()]));
  return [...new Set(values.map((value) => value.trim()).filter((value) => value !== '' && !held.has(value.toLowerCase())))];
}

export type CodexAnswer =
  | { readonly action: 'import' }
  | { readonly action: 'skip' }
  | { readonly action: 'rename'; readonly name: string }
  | { readonly action: 'page' };

/** The writer's answer for a codex row, or the one the row starts with. */
function codexAnswerOf(row: PreviewCodexRow, answers: Readonly<Record<string, CodexAnswer>>): CodexAnswer {
  return answers[row.id] ?? (row.initialAction === 'skip' ? { action: 'skip' } : { action: 'import' });
}

/** The name a rename answer gives, trimmed; undefined for any other answer or a blank name. */
function renamedTo(answer: CodexAnswer | undefined): string | undefined {
  const name = answer?.action === 'rename' ? answer.name.trim() : '';
  return name === '' ? undefined : name;
}

/** Whether a node is a folder in the binder: it has children, or it is a part or a chapter. */
const isFolderNode = (node: PreviewNode): boolean => (node.children?.length ?? 0) > 0 || node.role === 'part' || node.role === 'chapter';

/** The name a row's codex entry is made under; undefined when its answer makes none (skipped, a page only, a blank rename). */
function entryNameOf(row: PreviewCodexRow, answers: Readonly<Record<string, CodexAnswer>>): string | undefined {
  const answer = codexAnswerOf(row, answers);
  if (answer.action === 'skip' || answer.action === 'page') return undefined;
  const name = answer.action === 'rename' ? answer.name.trim() : row.name;
  return name === '' ? undefined : name;
}

/** The first characters of a text, counted by code point. */
const clip = (text: string, max: number): string => [...text].slice(0, max).join('');

/** Keywords as one import keeps them: each cut to 64 characters, each once. */
const keptKeywords = (keywords: readonly string[]): string[] => [...new Set(keywords.map((keyword) => keyword.slice(0, 64)))];

/** The codex row's name collides with an entry or alias the codex holds, or with an earlier row (case-insensitively). */
export function collisions(rows: readonly PreviewCodexRow[], held: readonly string[]): Set<string> {
  const taken = new Set(held.map((name) => name.trim().toLowerCase()));
  const out = new Set<string>();
  for (const row of rows) {
    const key = row.name.trim().toLowerCase();
    if (taken.has(key)) out.add(row.id);
    taken.add(key);
  }
  return out;
}

/** The answer a row starts with: Skip when it collides, Import otherwise. Never a merge. */
export function defaultCodexAnswer(rowId: string, colliding: ReadonlySet<string>, initialAction?: 'import' | 'skip'): CodexAnswer {
  return colliding.has(rowId) || initialAction === 'skip' ? { action: 'skip' } : { action: 'import' };
}

/** The batch shape the chosen codex answers would send, counted before Import so the bus never has to refuse the write. */
export function codexBatchRefusal(rows: readonly PreviewCodexRow[], answers: Readonly<Record<string, CodexAnswer>>): string | undefined {
  let entries = 0;
  let pages = 0;
  let text = 0;
  for (const row of rows) {
    const answer = codexAnswerOf(row, answers);
    const entry = answer.action === 'import' || renamedTo(answer) !== undefined;
    if (entry) entries += 1;
    if (row.page !== undefined && (entry || answer.action === 'page')) {
      pages += 1;
      text += row.page.body.length;
    }
  }
  if (entries > codexImportCommands.CODEX_IMPORT_BATCH_MAX) return t`The chosen codex rows make ${{ count: formatCount(entries) }} codex entries, above one import's limit of ${{ limit: formatCount(codexImportCommands.CODEX_IMPORT_BATCH_MAX) }}. Skip rows or split the import.`;
  if (pages > codexImportCommands.CODEX_IMPORT_PAGES_MAX) return t`The chosen codex rows make ${{ count: formatCount(pages) }} Research pages, above one import's limit of ${{ limit: formatCount(codexImportCommands.CODEX_IMPORT_PAGES_MAX) }}. Skip rows or split the import.`;
  if (text > codexImportCommands.CODEX_IMPORT_PAGES_TEXT_MAX) return t`The chosen codex pages hold ${{ count: formatCount(text) }} characters, above one import's limit of ${{ limit: formatCount(codexImportCommands.CODEX_IMPORT_PAGES_TEXT_MAX) }}. Skip rows or split the import.`;
  return undefined;
}

// ---------------------------------------------------------------------------------------------------------------------------
// The commit: one binder.importTree
// ---------------------------------------------------------------------------------------------------------------------------

export interface CommitInput {
  readonly plan: PreviewPlan;
  readonly edits: PreviewEdits;
  /** `manuscript`, or the id of a folder of this project; folders are appended, never merged. */
  readonly destination: string;
  readonly mapping: Readonly<Record<string, FieldTarget>>;
  readonly statuses: readonly VocabularyTermLike[];
  readonly labels: readonly VocabularyTermLike[];
  readonly statusAnswers: Readonly<Record<string, ValueAnswer>>;
  readonly labelAnswers: Readonly<Record<string, ValueAnswer>>;
  /** Hex colours a source knows for vocabulary terms it adds, by kind and source value. */
  readonly termColors?: { readonly statuses?: Readonly<Record<string, string>>; readonly labels?: Readonly<Record<string, string>> };
  readonly codexRows: readonly PreviewCodexRow[];
  readonly codexAnswers: Readonly<Record<string, CodexAnswer>>;
  readonly codexHeld: readonly string[];
  readonly pictures: readonly PreviewPicture[];
}

export interface CommitPlan {
  readonly params: Omit<ImportTreeParams, 'pictures'>;
  readonly pictures: readonly { readonly ref: string; readonly bytes: Uint8Array; readonly alt?: string }[];
  /** What the import leaves out, in sentences, for the status line. */
  readonly notices: readonly string[];
  /** Documents whose body would not survive a save and reload: the commit is refused until they are excluded. */
  readonly unkept: readonly string[];
  readonly documents: number;
  readonly folders: number;
}

function asList(value: string | readonly string[] | undefined): string[] {
  if (value === undefined) return [];
  return (typeof value === 'string' ? value.split(/[,;]/) : [...value]).map((item) => item.trim()).filter((item) => item !== '');
}

function resolveTerm(value: string, terms: readonly VocabularyTermLike[], answers: Readonly<Record<string, ValueAnswer>>, added: Set<string>): string | undefined {
  const key = value.trim().toLowerCase();
  const held = terms.find((term) => term.id.toLowerCase() === key || term.name.trim().toLowerCase() === key);
  if (held !== undefined) return held.id;
  const answer = answers[value.trim()] ?? { action: 'ignore' };
  if (answer.action === 'map') return answer.termId;
  if (answer.action === 'add') {
    added.add(value.trim());
    return value.trim();
  }
  return undefined;
}

const DAY_OFFSET_MIN = -10_000_000;
const DAY_OFFSET_MAX = 10_000_000;

function dayOffsetOf(value: string): number | undefined {
  const day = Number(value.trim());
  return Number.isInteger(day) && day >= DAY_OFFSET_MIN && day <= DAY_OFFSET_MAX ? day : undefined;
}

/** The first value of the first field mapped to `target`; a scene keeps one point of view and one day. */
function firstMapped(node: PreviewNode, mapping: Readonly<Record<string, FieldTarget>>, target: 'pov' | 'day'): string | undefined {
  for (const [key, raw] of Object.entries(node.fields ?? {})) {
    const value = asList(raw)[0];
    if ((mapping[key] ?? 'ignore') === target && value !== undefined) return value;
  }
  return undefined;
}

export interface SceneMappingCodexEntry {
  readonly id: string;
  readonly name: string;
  readonly aliases?: readonly string[];
}

/**
 * The losses a field mapping to POV or day would cause, in the same report as the reader's own losses. POV is valid when it names
 * an entry the target project already holds or one this import will add, by id, name or alias; a day must be a whole number inside
 * the coherence limits. Invalid values are left out rather than making the whole commit fail or disappearing without a trace.
 */
export function sceneMappingLosses(
  tree: readonly PreviewNode[],
  edits: PreviewEdits,
  mapping: Readonly<Record<string, FieldTarget>>,
  entries: readonly SceneMappingCodexEntry[],
  rows: readonly PreviewCodexRow[],
  answers: Readonly<Record<string, CodexAnswer>>,
): PreviewLoss[] {
  const ids = new Set<string>();
  const names = new Set<string>();
  const addName = (value: string | undefined): void => {
    const key = value?.trim().toLowerCase();
    if (key !== undefined && key !== '') names.add(key);
  };
  for (const entry of entries) {
    if (entry.id.trim() !== '') ids.add(entry.id);
    addName(entry.name);
    for (const alias of entry.aliases ?? []) addName(alias);
  }
  for (const row of rows) {
    const name = entryNameOf(row, answers);
    if (name === undefined) continue;
    addName(row.name);
    for (const alias of row.aliases ?? []) addName(alias);
    addName(name);
  }
  const counts = new Map<string, number>();
  const lose = (message: string): void => {
    counts.set(message, (counts.get(message) ?? 0) + 1);
  };
  // Per mapped target: whether a value is kept, and the loss for a second value or an invalid one.
  const rules = {
    pov: {
      valid: (value: string) => ids.has(value) || names.has(value.toLowerCase()),
      twice: (value: string) => t`POV “${{ value }}” stays out because a scene keeps one point of view.`,
      invalid: (value: string) => t`POV “${{ value }}” is not in the codex, so it stays out of the import.`,
    },
    day: {
      valid: (value: string) => dayOffsetOf(value) !== undefined,
      twice: (value: string) => t`Day “${{ value }}” stays out because a scene keeps one day.`,
      invalid: (value: string) => t`Day “${{ value }}” is not a whole number of days, so it stays out of the import.`,
    },
  };
  const walk = (nodes: readonly PreviewNode[], excluded: boolean): void => {
    for (const node of nodes) {
      const out = excluded || edits.excluded.includes(node.id);
      if (!out && !isFolderNode(node)) {
        const seen = new Set<'pov' | 'day'>();
        const directPov = node.sceneMeta?.pov?.trim();
        if (firstMapped(node, mapping, 'pov') === undefined && directPov !== undefined && directPov !== '' && !rules.pov.valid(directPov)) lose(rules.pov.invalid(directPov));
        for (const [key, raw] of Object.entries(node.fields ?? {})) {
          const target = mapping[key] ?? 'ignore';
          if (target !== 'pov' && target !== 'day') continue;
          for (const value of asList(raw)) {
            if (seen.has(target)) lose(rules[target].twice(value));
            else {
              seen.add(target);
              if (!rules[target].valid(value)) lose(rules[target].invalid(value));
            }
          }
        }
      }
      walk(node.children ?? [], out);
    }
  };
  walk(tree, false);
  return [...counts.entries()].map(([message, count]) => ({ message, ...(count === 1 ? {} : { count }) }));
}

/** The writer's preview as the one command that commits it. Pure: the session stages the pictures and dispatches. */
export function buildCommit(input: CommitInput, helpers: PreviewHelpers): CommitPlan {
  const { plan, edits } = input;
  const tree = applyEdits(plan.tree, edits);
  const nodes: ImportTreeNode[] = [];
  const indexOf = new Map<string, number>();
  const notices: string[] = [];
  const unkept: string[] = [];
  const addedStatuses = new Set<string>();
  const addedLabels = new Set<string>();
  let documents = 0;
  let folders = 0;
  const destination = input.destination;
  const intoManuscript = destination === 'manuscript';

  const metaOf = (node: PreviewNode): Partial<ImportTreeNode> => {
    let synopsis = node.synopsis;
    const keywords = [...(node.keywords ?? [])];
    let status: string | undefined;
    let label: string | undefined;
    const notes: string[] = node.notes === undefined || node.notes === '' ? [] : [node.notes];
    for (const [key, raw] of Object.entries(node.fields ?? {})) {
      const target = input.mapping[key] ?? 'ignore';
      const values = asList(raw);
      if (values.length === 0 || target === 'ignore') continue;
      if (target === 'synopsis') synopsis = [synopsis, values.join(', ')].filter((part) => part !== undefined && part !== '').join('\n\n');
      else if (target === 'keywords') keywords.push(...values);
      else if (target === 'notes') notes.push(`${key}: ${values.join(', ')}`);
      else if (target === 'status') status = resolveTerm(values[0] as string, input.statuses, input.statusAnswers, addedStatuses) ?? status;
      else if (target === 'label') label = resolveTerm(values[0] as string, input.labels, input.labelAnswers, addedLabels) ?? label;
    }
    const uniqueKeywords = keptKeywords(keywords).slice(0, 32);
    return {
      ...(synopsis === undefined || synopsis === '' ? {} : { synopsis: clip(synopsis, 2000) }),
      ...(uniqueKeywords.length === 0 ? {} : { keywords: uniqueKeywords }),
      ...(status === undefined ? {} : { status }),
      ...(label === undefined ? {} : { label }),
      ...(notes.length === 0 ? {} : { notes: clip(notes.join('\n\n'), 50_000) }),
      ...(node.excludeFromCompile === true ? { excludeFromCompile: true } : {}),
    };
  };

  const push = (node: PreviewNode, parent: number | undefined, place: 'research' | undefined): void => {
    if (edits.excluded.includes(node.id)) return;
    if (node.role === 'front' || node.role === 'back') {
      const where = node.place ?? 'research';
      if (where === 'skip') {
        notices.push(t`“${{ title: node.title }}” was left out, as chosen in the preview.`);
        return;
      }
      if (where === 'research') {
        addDocument(node, parent, parent === undefined ? 'research' : undefined);
        return;
      }
      // Into the manuscript: a document needs a chapter there, so it gets a folder of its own name.
      if (intoManuscript && parent === undefined) inOwnChapter(node);
      else addDocument(node, parent, undefined);
      return;
    }
    if (isFolderNode(node)) {
      const folderPlace = parent === undefined && node.place === 'research' ? 'research' : place;
      nodes.push({ type: 'folder', title: node.title, ...(node.kind === undefined ? {} : { kind: node.kind }), ...(parent === undefined ? {} : { parent }), ...(folderPlace === undefined ? {} : { place: folderPlace }), ...metaOf(node) });
      folders += 1;
      const at = nodes.length - 1;
      indexOf.set(node.id, at);
      for (const child of node.children ?? []) push(child, at, undefined);
      return;
    }
    // A scene at the top of an import into the manuscript: a chapter of its own name holds it (the chapter rule).
    if (parent === undefined && intoManuscript && place === undefined) inOwnChapter(node);
    else addDocument(node, parent, place);
  };

  const inOwnChapter = (node: PreviewNode): void => {
    nodes.push({ type: 'folder', title: node.title });
    folders += 1;
    addDocument(node, nodes.length - 1, undefined);
  };

  const canonicalProse = (importedBody: string, title: string): string => {
    const canonical = helpers.canonicalizeBodyWithWarnings(importedBody);
    if (canonical.warnings.length > 0 || !helpers.keepsImportedBody(canonical.body, title)) unkept.push(title);
    return canonical.body;
  };

  function addDocument(node: PreviewNode, parent: number | undefined, place: 'research' | undefined): void {
    const importedBody = node.body ?? '';
    const body = node.kind === undefined ? canonicalProse(importedBody, node.title) : importedBody;
    if (node.kind !== undefined && !helpers.keepsImportedBody(body, node.title)) unkept.push(node.title);
    const pov = firstMapped(node, input.mapping, 'pov');
    const day = firstMapped(node, input.mapping, 'day');
    const dayOffset = day === undefined ? undefined : dayOffsetOf(day);
    const sceneMeta = { ...node.sceneMeta, ...(pov === undefined ? {} : { pov }), ...(dayOffset === undefined ? {} : { dayOffset }) };
    if (day !== undefined && dayOffset === undefined) delete sceneMeta.dayOffset;
    nodes.push({ type: 'document', title: node.title, body, ...(Object.keys(sceneMeta).length === 0 ? {} : { sceneMeta }), ...(node.kind === undefined ? {} : { kind: node.kind }), ...(parent === undefined ? {} : { parent }), ...(place === undefined ? {} : { place }), ...metaOf(node) });
    indexOf.set(node.id, nodes.length - 1);
    documents += 1;
  }

  for (const node of tree) push(node, undefined, undefined);

  // A renamed imported row is the entity a scene declaration means when it uses the row's source name.
  const renamedCodex = new Map<string, string>();
  for (const row of input.codexRows) {
    const renamed = renamedTo(input.codexAnswers[row.id]);
    if (renamed !== undefined) renamedCodex.set(row.name.trim().toLowerCase(), renamed);
  }
  const codexRef = (value: string): string => renamedCodex.get(value.trim().toLowerCase()) ?? value;

  // Stable preview-node payoff refs survive exclusions and reordering; only here do they become the node indexes
  // `binder.importTree` validates. A target the writer excluded drops its thread rather than pointing at another scene.
  for (const [nodeIndex, node] of nodes.entries()) {
    const meta = node.sceneMeta;
    if (meta === undefined) continue;
    const threads = meta.threads?.flatMap((thread) => {
      if (!thread.payoff.startsWith('pending-node:')) return [thread];
      const target = indexOf.get(thread.payoff.slice('pending-node:'.length));
      return target === undefined ? [] : [{ ...thread, payoff: `pending:import:${target}` }];
    });
    const sceneMeta = { ...meta };
    if (sceneMeta.pov !== undefined) sceneMeta.pov = codexRef(sceneMeta.pov);
    if (sceneMeta.expectedPresent !== undefined) sceneMeta.expectedPresent = sceneMeta.expectedPresent.map(codexRef);
    if (sceneMeta.locations !== undefined) sceneMeta.locations = sceneMeta.locations.map(codexRef);
    if (threads !== undefined) {
      if (threads.length === 0) delete sceneMeta.threads;
      else sceneMeta.threads = threads;
    }
    nodes[nodeIndex] = { ...node, sceneMeta };
  }

  // The codex rows, by the writer's answers. Identity-carrying relations resolve here, after skips and renames are known.
  const rowOutcomes = new Map(input.codexRows.flatMap((row) => {
    const name = entryNameOf(row, input.codexAnswers);
    return name === undefined ? [] : [[row.id, name] as const];
  }));
  let dropped = 0;
  let droppedKeywords = 0;
  const entries: ImportTreeCodexEntry[] = [];
  const pages: { title: string; body: string }[] = [];
  for (const row of input.codexRows) {
    const answer = codexAnswerOf(row, input.codexAnswers);
    if (answer.action === 'skip') continue;
    if (answer.action === 'page') {
      if (row.page !== undefined) pages.push({ title: row.page.title, body: canonicalProse(row.page.body, row.page.title) });
      else notices.push(t`“${{ rowName: row.name }}” has no text of its own, so it was not imported as a page.`);
      continue;
    }
    const name = rowOutcomes.get(row.id);
    if (name === undefined) continue;
    const rowKeywords = keptKeywords(row.keywords ?? []);
    droppedKeywords += Math.max(0, rowKeywords.length - 32);
    const base = {
      name,
      type: row.type,
      ...(row.description === undefined || row.description === '' ? {} : { description: clip(row.description, 2000) }),
      ...(rowKeywords.length === 0 ? {} : { keywords: rowKeywords.slice(0, 32) }),
      ...(row.aliases === undefined || row.aliases.length === 0 ? {} : { aliases: [...row.aliases] }),
      ...(row.includePolicy === undefined ? {} : { includePolicy: row.includePolicy }),
      ...(row.visualRefs === undefined || row.visualRefs.length === 0 ? {} : { visualRefs: [...row.visualRefs] }),
      ...(row.relations === undefined || row.relations.length === 0 ? {} : { relations: row.relations.flatMap((relation) => {
        const target = relation.targetRowId === undefined ? codexRef(relation.target) : rowOutcomes.get(relation.targetRowId);
        if (target === undefined) {
          dropped += 1;
          return [];
        }
        return [{ target }];
      }) }),
    };
    const extra = (row.attachmentNodes ?? []).flatMap((id) => {
      const at = indexOf.get(id);
      return at === undefined ? [] : [at];
    });
    const attach = extra.length === 0 ? {} : { alsoAttach: extra };
    const cite = row.preferPage === true ? undefined : citeOf(row, nodes, indexOf, helpers);
    if (cite !== undefined) {
      entries.push({ ...base, ...attach, node: cite.node, cite: { from: cite.from, to: cite.to, quote: cite.quote } });
      continue;
    }
    const citeQuote = row.cite?.quote ?? row.name;
    const pageBody = row.page === undefined ? undefined : canonicalProse(row.page.body, row.page.title);
    const canonicalQuote = pageBody === undefined ? '' : canonicalCitation(citeQuote, helpers);
    const pageQuote = pageBody !== undefined && pageBody.includes(citeQuote) ? citeQuote : pageBody !== undefined && canonicalQuote !== '' && pageBody.includes(canonicalQuote) ? canonicalQuote : undefined;
    if (row.page !== undefined && pageBody !== undefined && pageQuote !== undefined) {
      pages.push({ title: row.page.title, body: pageBody });
      const from = pageBody.indexOf(pageQuote);
      entries.push({ ...base, ...attach, page: pages.length - 1, cite: { from, to: from + pageQuote.length, quote: pageQuote } });
      continue;
    }
    if (row.allowUnattached === true) {
      entries.push({ ...base, unattached: true, ...attach });
      continue;
    }
    notices.push(t`“${{ rowName: row.name }}” is not named in the imported text, so its codex entry was not made.`);
  }

  if (droppedKeywords > 0) notices.push(plural(droppedKeywords, { one: '# keyword left out.', other: '# keywords left out.' }));

  // Relations whose target row was skipped, imported as a page only, or dropped for a blank rename go too; a relation never points at nothing.
  const entryTerms = new Set([...entries.map((entry) => entry.name.toLowerCase()), ...input.codexHeld.map((term) => term.toLowerCase())]);
  for (const [index, entry] of entries.entries()) {
    if (entry.relations === undefined) continue;
    const kept = entry.relations.filter((relation) => entryTerms.has(relation.target.trim().toLowerCase()));
    dropped += entry.relations.length - kept.length;
    entries[index] = { ...entry, ...(kept.length === 0 ? {} : { relations: kept }) };
    if (kept.length === 0) delete entries[index]!.relations;
  }

  if (dropped > 0) notices.push(plural(dropped, { one: '# relation left out.', other: '# relations left out.' }));

  // The pictures the kept bodies use, and only those — codex pages' bodies count too, since an entity page carries
  // its picture.
  const bodies = [...nodes.map((node) => node.body ?? ''), ...pages.map((page) => page.body)].join('\n');
  const visualRefs = new Set(entries.flatMap((entry) => entry.visualRefs ?? []));
  const pictures = input.pictures.filter((picture) => bodies.includes(`](${picture.ref}`) || visualRefs.has(picture.ref));
  dropped = input.pictures.length - pictures.length;
  if (dropped > 0) {
    const count = plural(dropped, { one: '# picture', other: '# pictures' });
    notices.push(dropped === 1 ? t`${count} in left-out text was not imported.` : t`${count} in left-out text were not imported.`);
  }

  const vocabulary: { statuses?: string[]; labels?: string[] } = {};
  const termColors: { statuses?: Record<string, string>; labels?: Record<string, string> } = {};
  for (const [kind, added] of [['statuses', addedStatuses], ['labels', addedLabels]] as const) {
    if (added.size === 0) continue;
    vocabulary[kind] = [...added];
    const colors = Object.fromEntries([...added].flatMap((name) => {
      const color = input.termColors?.[kind]?.[name];
      return color === undefined ? [] : [[name, color]];
    }));
    if (Object.keys(colors).length > 0) termColors[kind] = colors;
  }
  const params: Omit<ImportTreeParams, 'pictures'> = {
    parentId: destination,
    nodes,
    ...(Object.keys(vocabulary).length === 0 ? {} : { vocabulary }),
    ...(Object.keys(termColors).length === 0 ? {} : { termColors }),
    ...(entries.length + pages.length === 0 ? {} : { codex: { entries, ...(pages.length === 0 ? {} : { pages }) } }),
    ...(plan.goals === undefined || plan.goals.length === 0 ? {} : { goals: [...plan.goals] }),
  };
  return {
    params,
    pictures: pictures.map((picture) => ({ ref: picture.ref, bytes: picture.data(), ...(picture.alt === undefined ? {} : { alt: picture.alt }) })),
    notices,
    unkept,
    documents,
    folders,
  };
}

/** The quote as the canonical body spells it, without the document-ending newline the canonicalizer adds. */
function canonicalCitation(quote: string, helpers: PreviewHelpers): string {
  return helpers.canonicalizeBody(quote).replace(/\n$/, '');
}

/** Where a codex row's quote is in the imported documents: its own node first, then the first document that holds it. */
function citeOf(row: PreviewCodexRow, nodes: readonly ImportTreeNode[], indexOf: ReadonlyMap<string, number>, helpers: PreviewHelpers): { node: number; from: number; to: number; quote: string } | undefined {
  const quote = (row.cite?.quote ?? row.name).slice(0, 300);
  if (quote === '') return undefined;
  const canonical = canonicalCitation(quote, helpers);
  const quotes = canonical === quote || canonical === '' ? [quote] : [quote, canonical];
  const own = row.cite?.nodeId === undefined ? undefined : indexOf.get(row.cite.nodeId);
  const order = own === undefined ? nodes.keys() : [own, ...nodes.keys()];
  for (const index of order) {
    const node = nodes[index];
    if (node?.type !== 'document' || node.place === 'research') continue;
    for (const candidate of quotes) {
      const from = (node.body ?? '').indexOf(candidate);
      if (from >= 0) return { node: index, from, to: from + candidate.length, quote: candidate };
    }
  }
  return undefined;
}

/** The status line after an import: what was made, and what was left out. */
export function importedSentence(fileName: string, commit: CommitPlan): string {
  const documents = commit.documents + (commit.params.codex?.pages?.length ?? 0);
  const folders = commit.folders;
  const made = t`Imported ${plural(documents, { one: '# document', other: '# documents' })} in ${plural(folders, { one: '# folder', other: '# folders' })} from ${fileName}.`;
  return [made, ...commit.notices].join(' ');
}