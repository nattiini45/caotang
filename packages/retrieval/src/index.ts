import type { CodexEntry, ProjectState, TreeNode } from '@caotang/store';
import { bm25Matches, bm25Params, compare, corpusStats, counted, parseQuery, passages, wordTokens, type Counted, type Token } from './internals.js';

export type UnitField = 'body' | 'synopsis' | 'notes' | 'codex';
type SearchNode = Pick<TreeNode, 'id' | 'parentId' | 'type' | 'title' | 'order' | 'synopsis' | 'notes'>;
export interface SearchState {
  readonly manifest: { readonly tree: readonly SearchNode[]; readonly codex?: readonly (Pick<CodexEntry, 'id' | 'name' | 'aliases' | 'description' | 'includePolicy'> & Partial<Pick<CodexEntry, 'attachments'>>)[]; readonly project: Pick<ProjectState['manifest']['project'], 'language'> };
  readonly documents: ProjectState['documents'];
}
export type HitPosition = 'manuscript' | 'before-focus' | 'focus' | 'after-focus' | 'research' | 'codex';
export interface SearchUnit {
  readonly id: string;
  readonly nodeId: string;
  readonly field: UnitField;
  readonly from: number;
  readonly to: number;
  readonly text: string;
  readonly revision: number;
}
export interface SearchHit {
  readonly unit: SearchUnit;
  readonly title: string;
  readonly rank: number;
  readonly score: number;
  readonly matched: readonly string[];
  readonly snippet: { readonly text: string; readonly from: number; readonly to: number };
  readonly position: HitPosition;
}
export function codexSearchable(entry: { readonly id: string; readonly includePolicy: string; readonly attachments?: readonly string[] }, excluded?: ReadonlySet<string>): boolean {
  if (entry.includePolicy === 'never' || excluded?.has(entry.id)) return false;
  return excluded === undefined || entry.attachments === undefined || entry.attachments.length === 0 || !entry.attachments.every((id) => excluded.has(id));
}
export interface SearchOptions {
  readonly limit?: number;
  readonly fields?: readonly UnitField[];
  readonly scope?: readonly string[];
  readonly excludeAfter?: string;
  readonly focus?: string;
  readonly excluded?: ReadonlySet<string>;
}
export interface LexicalIndexStats {
  readonly units: number;
  readonly terms: number;
  readonly documentPasses: number;
  readonly matches: number;
}
export interface LexicalIndex {
  search(state: SearchState, query: string, options?: SearchOptions): readonly SearchHit[];
  bumpCodexRevision(): number;
  readonly stats: LexicalIndexStats;
}

interface IndexedUnit extends Counted { readonly unit: SearchUnit }
interface CachedNode { readonly body: string; readonly synopsis: string; readonly notes: string; readonly revision: number; readonly units: readonly IndexedUnit[] }
const FIELDS: readonly UnitField[] = ['body', 'synopsis', 'notes', 'codex'];


function binderOrder(tree: readonly SearchNode[]): readonly SearchNode[] {
  const children = new Map<string | null, SearchNode[]>();
  for (const node of tree) {
    const group = children.get(node.parentId) ?? [];
    group.push(node);
    children.set(node.parentId, group);
  }
  for (const group of children.values()) group.sort((a, b) => a.order - b.order || compare(a.id, b.id));
  const result: SearchNode[] = [];
  const seen = new Set<string>();
  const stack = [...(children.get(null) ?? [])].reverse();
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (seen.has(node.id)) continue;
    seen.add(node.id);
    result.push(node);
    stack.push(...[...(children.get(node.id) ?? [])].reverse());
  }
  return result;
}

export function searchCandidates(state: SearchState, options: SearchOptions = {}): { readonly ordered: readonly SearchNode[]; readonly eligible: readonly SearchNode[]; readonly research: ReadonlySet<string> } {
  const ordered = binderOrder(state.manifest.tree);
  const roots = options.scope === undefined ? undefined : new Set(options.scope);
  const scope = new Set<string>();
  const research = new Set<string>();
  for (const node of ordered) {
    if (node.id === 'research' || research.has(node.parentId ?? '')) research.add(node.id);
    if (roots?.has(node.id) || scope.has(node.parentId ?? '')) scope.add(node.id);
  }
  const afterIndex = ordered.findIndex((node) => node.id === options.excludeAfter);
  const eligible = options.fields?.every((field) => field === 'codex') ? [] : ordered.filter((node, index) => !options.excluded?.has(node.id) && (roots === undefined || scope.has(node.id)) && (afterIndex < 0 || index <= afterIndex || research.has(node.id)));
  return { ordered, eligible, research };
}

function contentRevision(text: string): number {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 16777619);
  return hash >>> 0;
}

export function createLexicalIndex(config: { readonly locale?: string; readonly k1?: number; readonly b?: number } = {}): LexicalIndex {
  const params = bm25Params(config);
  const docs = new Map<string, CachedNode>();
  const codex = new Map<string, IndexedUnit>();
  let locale: string | undefined;
  let segmenter = new Intl.Segmenter(undefined, { granularity: 'word' });
  let codexRevision = 0;
  let documentPasses = 0;
  let stats: LexicalIndexStats = { units: 0, terms: 0, documentPasses: 0, matches: 0 };
  const tokenize = (text: string): Token[] => wordTokens(segmenter, text);
  const indexUnit = (nodeId: string, field: UnitField, from: number, to: number, text: string, revision: number): IndexedUnit => ({ unit: { id: `${nodeId}:${field}:${from}`, nodeId, field, from, to, text, revision }, ...counted(tokenize(text)) });

  return {
    get stats() { return { ...stats }; },
    bumpCodexRevision() { codex.clear(); return ++codexRevision; },
    search(state, query, options = {}) {
      const nextLocale = config.locale ?? state.manifest.project.language;
      if (nextLocale !== locale) {
        try { segmenter = new Intl.Segmenter(nextLocale || undefined, { granularity: 'word' }); }
        catch { segmenter = new Intl.Segmenter(undefined, { granularity: 'word' }); }
        locale = nextLocale;
        docs.clear();
        codex.clear();
      }
      const { ordered, eligible, research } = searchCandidates(state, options);
      const nodes = new Map(ordered.map((node) => [node.id, node]));
      const order = new Map(ordered.map((node, index) => [node.id, index]));
      const focus = order.get(options.focus ?? options.excludeAfter ?? '');
      const visible = new Set(eligible.map((node) => node.id));
      for (const id of docs.keys()) if (!visible.has(id)) docs.delete(id);
      const corpus: IndexedUnit[] = [];
      for (const node of eligible) {
        const document = state.documents.get(node.id);
        const body = document?.body ?? '';
        const revision = document?.revision ?? 0;
        let cached = docs.get(node.id);
        if (cached === undefined || cached.revision !== revision || cached.body !== body || cached.synopsis !== node.synopsis || cached.notes !== node.notes) {
          const units: IndexedUnit[] = [];
          for (const [from, to] of passages(body)) units.push(indexUnit(node.id, 'body', from, to, body.slice(from, to), revision));
          for (const field of ['synopsis', 'notes'] as const) if (node[field] !== '') units.push(indexUnit(node.id, field, 0, node[field].length, node[field], revision));
          cached = { body, revision, synopsis: node.synopsis, notes: node.notes, units };
          docs.set(node.id, cached);
          if (node.type === 'document') documentPasses += 1;
        }
        corpus.push(...cached.units);
      }
      const visibleCodex = new Set<string>();
      const codexNames = new Map<string, string>();
      if (options.scope === undefined) for (const entry of [...(state.manifest.codex ?? [])].sort((a, b) => compare(a.id, b.id))) {
        if (!codexSearchable(entry, options.excluded)) continue;
        visibleCodex.add(entry.id);
        codexNames.set(entry.id, entry.name);
        const text = [entry.name, ...entry.aliases, entry.description].join('\n');
        let indexed = codex.get(entry.id);
        if (indexed?.unit.text !== text) { indexed = indexUnit(entry.id, 'codex', 0, text.length, text, contentRevision(text)); codex.set(entry.id, indexed); }
        corpus.push(indexed!);
      }
      for (const id of codex.keys()) if (!visibleCodex.has(id)) codex.delete(id);
      const units = corpus.filter((item) => item.tokens.length > 0 && (options.fields === undefined || options.fields.includes(item.unit.field)));
      const counts = corpusStats(units);
      stats = { units: units.length, terms: counts.frequencies.size, documentPasses, matches: 0 };
      const parsed = parseQuery(query, tokenize);
      if (parsed.terms.length === 0 || units.length === 0) return [];
      const matches: Omit<SearchHit, 'rank'>[] = bm25Matches(units, (item) => item.unit.text, parsed, counts, params).map(({ unit: item, matched, score, start, end }) => {
        const index = order.get(item.unit.nodeId)!;
        const position: HitPosition = item.unit.field === 'codex' ? 'codex' : research.has(item.unit.nodeId) ? 'research' : focus === undefined ? 'manuscript' : index === focus ? 'focus' : index < focus ? 'before-focus' : 'after-focus';
        const title = nodes.get(item.unit.nodeId)?.title ?? codexNames.get(item.unit.nodeId) ?? '';
        return { unit: item.unit, title, score: Math.round(score * 1e6) / 1e6, matched, snippet: { text: item.unit.text.slice(start, end), from: item.unit.from + start, to: item.unit.from + end }, position };
      });
      matches.sort((a, z) => z.score - a.score || (order.get(a.unit.nodeId) ?? Infinity) - (order.get(z.unit.nodeId) ?? Infinity) || FIELDS.indexOf(a.unit.field) - FIELDS.indexOf(z.unit.field) || a.unit.from - z.unit.from || compare(a.unit.nodeId, z.unit.nodeId));
      stats = { ...stats, matches: matches.length };
      return matches.slice(0, Math.max(0, Math.min(25, options.limit ?? 8))).map((hit, index) => ({ ...hit, rank: index + 1 }));
    },
  };
}
