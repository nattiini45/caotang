import { entryWithheld } from '@caotang/context';
import { loadComicBook } from '@caotang/comic';
import {
  resolveDefinitionOffset,
  scanCompute,
  type CoherenceCheckFile,
  type KnowledgeFact,
  type ReviewStateEntry,
  type SceneMeta,
  type ScanComputeOutcome,
  type ScopeSpec,
  type VerifiedDefinitionSite,
  type VerifiedDefinitionSites,
} from '@caotang/coherence';
import { loadInkCompiler } from '@caotang/dialogue';
import type { ReadingProjection } from '@caotang/sources';
import { emptyAgentFiles, type CodexEntry, type DocumentRecord, type ProjectState, type TreeNode } from '@caotang/store';

import { containersOf, countIn, dialogueFactsOf, inManuscript } from './coherence-facts.js';
import { defined, isRecord } from './util.js';

export interface ScanWorkerInput {
  readonly state: ProjectState;
  readonly file: CoherenceCheckFile;
  readonly params: Readonly<Record<string, unknown>>;
  readonly approvedLargeScope?: boolean;
  readonly excludedDocIds?: readonly string[];
  /** The shelf's reading projections by source id, when the host read them (sources-and-evidence.md §3.1, §5.6). */
  readonly sourceProjections?: Record<string, ReadingProjection>;
  readonly termDefinitionSites?: VerifiedDefinitionSites;
  readonly policyRestricted?: boolean;
  readonly withheldCodexIds?: readonly string[];
}

function kindOf(node: TreeNode): string | undefined {
  const kind = (node as { readonly kind?: unknown }).kind;
  return typeof kind === 'string' && kind !== '' ? kind : undefined;
}

function projectAnchor(anchor: unknown): Record<string, unknown> | undefined {
  if (!isRecord(anchor)) return undefined;
  const { from, to, exact, prefix, suffix, capturedRevision } = anchor;
  return defined({ from, to, exact, prefix, suffix, capturedRevision });
}

function projectCoverage(entries: unknown, hidden: ReadonlySet<string>): unknown[] {
  if (!Array.isArray(entries)) return [];
  const kept: unknown[] = [];
  for (const entry of entries) {
    if (!isRecord(entry)) continue;
    const docId = entry['docId'];
    if (typeof docId === 'string' && hidden.has(docId)) continue;
    const anchor = projectAnchor(entry['anchor']);
    kept.push(defined({ kind: entry['kind'], docId, anchor, balloonId: entry['balloonId'] }));
  }
  return kept;
}

function projectShot(shot: NonNullable<TreeNode['shot']>, hidden: ReadonlySet<string>): NonNullable<TreeNode['shot']> {
  if (!isRecord(shot)) return {};
  const raw = shot as Record<string, unknown>;
  return defined({
    durationSec: raw['durationSec'],
    dialogue: Array.isArray(raw['dialogue']) ? projectCoverage(raw['dialogue'], hidden) : undefined,
  }) as NonNullable<TreeNode['shot']>;
}

function projectComic(comic: NonNullable<TreeNode['comic']>): NonNullable<TreeNode['comic']> {
  if (!isRecord(comic)) return {};
  const raw = comic as Record<string, unknown>;
  const { readingDirection, letteringFace, capsTransform, esszett, pageSize, scriptDocId } = raw;
  return defined({ readingDirection, letteringFace, capsTransform, esszett, pageSize, scriptDocId }) as NonNullable<TreeNode['comic']>;
}

function projectBalloons(balloons: readonly unknown[]): unknown[] {
  return balloons.map((balloon) => {
    if (!isRecord(balloon)) return balloon;
    return defined({ id: balloon['id'], text: balloon['text'] });
  });
}

function projectPanels(panels: readonly unknown[], hidden: ReadonlySet<string>): unknown[] {
  return panels.map((panel) => {
    if (!isRecord(panel)) return panel;
    return defined({
      id: panel['id'],
      balloons: Array.isArray(panel['balloons']) ? projectBalloons(panel['balloons']) : undefined,
      script: panel['script'] === undefined ? undefined : projectCoverage(panel['script'], hidden),
    });
  });
}

function projectComicPage(comicPage: NonNullable<TreeNode['comicPage']>, hidden: ReadonlySet<string>): NonNullable<TreeNode['comicPage']> {
  if (!isRecord(comicPage)) return {};
  const raw = comicPage as Record<string, unknown>;
  return defined({
    size: raw['size'],
    layout: raw['layout'],
    panels: Array.isArray(raw['panels']) ? projectPanels(raw['panels'], hidden) : undefined,
  }) as NonNullable<TreeNode['comicPage']>;
}

/** The AV show settings the coherence checks read, copied field by field so feed and presentation metadata stay out of the worker. */
function projectShowMeta(showMeta: NonNullable<TreeNode['showMeta']>): NonNullable<TreeNode['showMeta']> {
  if (!isRecord(showMeta)) return {};
  const raw = showMeta as Record<string, unknown>;
  return defined({
    targetRuntimeSec: raw['targetRuntimeSec'],
    speechRateWpm: raw['speechRateWpm'],
    ratePreset: raw['ratePreset'],
    cueVocabulary: Array.isArray(raw['cueVocabulary']) ? [...raw['cueVocabulary']] : undefined,
    defaultSpeaker: raw['defaultSpeaker'],
  });
}

function projectScanNode(node: TreeNode, hidden: ReadonlySet<string>): TreeNode {
  return {
    id: node.id,
    parentId: node.parentId,
    type: node.type,
    title: node.title,
    order: node.order,
    status: node.status,
    label: null,
    keywords: [],
    synopsis: '',
    notes: '',
    ...defined({
      kind: node.kind,
      shot: node.shot === undefined ? undefined : projectShot(node.shot, hidden),
      comic: node.comic === undefined ? undefined : projectComic(node.comic),
      comicPage: node.comicPage === undefined ? undefined : projectComicPage(node.comicPage, hidden),
      showMeta: node.showMeta === undefined ? undefined : projectShowMeta(node.showMeta),
    }),
  };
}

/** A term entry's `definition` detail, the only detail the defined-term checks read; no other entry carries details across. */
function projectTermDefinition(entry: CodexEntry): CodexEntry['details'] {
  if (entry.type !== 'term') return undefined;
  const definition = entry.details?.['definition'];
  return typeof definition === 'string' && definition.trim() !== '' ? { definition } : undefined;
}

/** A term entry's declared sources after projection: the document ids only, never the provenance quote or stale offset. */
function projectTermSources(entry: CodexEntry): CodexEntry['sources'] {
  if (entry.type !== 'term') return [];
  return (entry.sources ?? []).map((source) => ({ docId: source.docId, quote: '' }));
}

/**
 * A term entry's definition sites, verified against the current body before projection and carried beside the persisted
 * sources: the document id and the verified (or uniquely relocated) offset only. An unresolved position carries no
 * offset, so the check compares documents and never assumes zero.
 */
function projectTermSites(entry: CodexEntry, documents: ReadonlyMap<string, DocumentRecord>): readonly VerifiedDefinitionSite[] {
  return (entry.sources ?? []).map((source) => {
    const body = documents.get(source.docId)?.body;
    const offset = body === undefined ? undefined : resolveDefinitionOffset(body, source);
    return offset === undefined ? { docId: source.docId } : { docId: source.docId, offset };
  });
}

function projectScanEntry(entry: CodexEntry): CodexEntry {
  return {
    id: entry.id,
    name: entry.name,
    aliases: [...entry.aliases],
    type: entry.type,
    includePolicy: entry.includePolicy,
    caseSensitive: entry.caseSensitive,
    exclude: [...entry.exclude],
    attachments: [...entry.attachments],
    description: '',
    keywords: [],
    ...(entry.citation === undefined ? {} : { citation: { ...entry.citation } }),
    origin: 'manual',
    ...defined({ details: projectTermDefinition(entry) }),
    sources: projectTermSources(entry),
  };
}

function projectSceneMeta(meta: SceneMeta): SceneMeta {
  const links = (list: readonly { readonly entryId: string; readonly factId: string }[] | undefined) => list?.map((link) => ({ entryId: link.entryId, factId: link.factId }));
  return defined({
    pov: meta.pov,
    dayOffset: meta.dayOffset,
    durationDays: meta.durationDays,
    after: meta.after === undefined ? undefined : [...meta.after],
    expectedPresent: meta.expectedPresent === undefined ? undefined : [...meta.expectedPresent],
    timelineMode: meta.timelineMode,
    threads: meta.threads?.map((thread) => ({ id: thread.id, payoff: thread.payoff })),
    learns: links(meta.learns),
    knows: links(meta.knows),
    dialogueContainer: meta.dialogueContainer,
    storyPart: meta.storyPart,
    mainStory: meta.mainStory,
  });
}

function projectKnowledge(fact: KnowledgeFact): KnowledgeFact {
  return { id: fact.id, text: fact.text, ...defined({ ruleId: fact.ruleId, entryId: fact.entryId }), createdAt: fact.createdAt, updatedAt: fact.updatedAt };
}

function projectReviewState(entry: ReviewStateEntry): ReviewStateEntry {
  return { lastReviewedRevision: entry.lastReviewedRevision, lastReviewedAt: entry.lastReviewedAt };
}

function scanBodyIds(state: ProjectState, hidden: ReadonlySet<string>, scope: ScopeSpec | undefined): Set<string> {
  const byId = new Map(state.manifest.tree.map((node) => [node.id, node] as const));
  const named = scope?.mode === 'doc' ? new Set(scope.docIds) : new Set<string>();
  const scriptIds = new Set<string>();
  for (const node of state.manifest.tree) {
    if (hidden.has(node.id) || kindOf(node) !== 'comic') continue;
    const scriptDocId = loadComicBook(node.comic).value.scriptDocId;
    if (scriptDocId === undefined) continue;
    const linked = byId.get(scriptDocId);
    if (linked !== undefined && linked.type === 'document' && kindOf(linked) === 'comic-script' && !hidden.has(linked.id)) scriptIds.add(linked.id);
  }
  const ids = new Set<string>();
  for (const node of state.manifest.tree) {
    if (hidden.has(node.id)) continue;
    if (node.type === 'dialogue') {
      if ((scope === undefined || scope.mode === 'full') && node.status !== 'archived' && inManuscript(byId, node)) ids.add(node.id);
      continue;
    }
    if (node.type !== 'document') continue;
    if (scriptIds.has(node.id)) { ids.add(node.id); continue; }
    if (node.status === 'archived') continue;
    if (inManuscript(byId, node) || named.has(node.id)) ids.add(node.id);
  }
  return ids;
}

function projectScanState(
  state: ProjectState,
  hidden: ReadonlySet<string>,
  scope: ScopeSpec | undefined,
): { readonly state: ProjectState; readonly termDefinitionSites: VerifiedDefinitionSites; readonly withheldCodexIds: readonly string[] } {
  const tree = state.manifest.tree.filter((node) => !hidden.has(node.id)).map((node) => projectScanNode(node, hidden));
  const bodyIds = scanBodyIds(state, hidden, scope);
  const documents = new Map<string, DocumentRecord>();
  for (const id of bodyIds) {
    const record = state.documents.get(id);
    if (record !== undefined) documents.set(id, { id: record.id, body: record.body, revision: record.revision });
  }
  const allCodex = state.manifest.codex ?? [];
  const visibleCodex = allCodex.filter((entry) => !entryWithheld(entry, hidden));
  const withheldCodexIds = allCodex.filter((entry) => entryWithheld(entry, hidden)).map((entry) => entry.id);
  const termDefinitionSites = new Map<string, readonly VerifiedDefinitionSite[]>();
  for (const entry of visibleCodex) {
    if (entry.type === 'term' && (entry.sources?.length ?? 0) > 0) termDefinitionSites.set(entry.id, projectTermSites(entry, documents));
  }
  const identity = state.manifest.project;
  return {
    state: {
      manifest: {
        app: state.manifest.app,
        formatVersion: state.manifest.formatVersion,
        project: { id: identity.id, name: identity.name, createdAt: identity.createdAt, modifiedAt: identity.modifiedAt, ...defined({ language: identity.language }) },
        vocabulary: { statuses: [], labels: [] },
        tree,
        derived: { wordCounts: {}, computedAt: state.manifest.derived.computedAt },
        codex: visibleCodex.map(projectScanEntry),
      },
      documents,
      ...(state.sources === undefined ? {} : { sources: state.sources }),
      revisionFloors: new Map(),
      declinedCodexFiles: new Set(),
      declinedDocFiles: new Set(),
      declinedText: new Map(),
      skills: new Map(),
      carriedExtensions: new Map(),
      removedSkillFiles: new Set(),
      agentFiles: emptyAgentFiles(),
      removedAgentFiles: new Set(),
    },
    termDefinitionSites,
    withheldCodexIds,
  };
}

function excludedDocIdsOf(state: ProjectState, hidden: ReadonlySet<string>, scope: ScopeSpec | undefined): string[] {
  const byId = new Map(state.manifest.tree.map((node) => [node.id, node] as const));
  const ids = new Set<string>();
  for (const node of state.manifest.tree) {
    if (node.type === 'document' && hidden.has(node.id) && inManuscript(byId, node)) ids.add(node.id);
  }
  if (scope?.mode === 'doc') for (const id of scope.docIds) if (hidden.has(id)) ids.add(id);
  return [...ids];
}

export function projectScanInput(
  state: ProjectState,
  file: CoherenceCheckFile,
  withheld: ReadonlySet<string> | undefined,
  scope?: ScopeSpec,
): {
  readonly state: ProjectState;
  readonly file: CoherenceCheckFile;
  readonly termDefinitionSites: VerifiedDefinitionSites;
  readonly excludedDocIds?: readonly string[];
  readonly policyRestricted?: boolean;
  readonly withheldCodexIds?: readonly string[];
} {
  const hidden = withheld ?? new Set<string>();
  const visible = new Set(state.manifest.tree.filter((node) => !hidden.has(node.id)).map((node) => node.id));
  const sceneMeta: Record<string, SceneMeta> = {};
  for (const [id, meta] of Object.entries(file.sceneMeta)) if (visible.has(id)) sceneMeta[id] = projectSceneMeta(meta);
  const reviewState: Record<string, ReviewStateEntry> = {};
  for (const [id, entry] of Object.entries(file.reviewState)) if (visible.has(id)) reviewState[id] = projectReviewState(entry);
  const excludedDocIds = excludedDocIdsOf(state, hidden, scope);
  const projected = projectScanState(state, hidden, scope);
  return {
    state: projected.state,
    file: { sceneMeta, reviewState, knowledge: file.knowledge.map(projectKnowledge) },
    termDefinitionSites: projected.termDefinitionSites,
    ...defined({ excludedDocIds: excludedDocIds.length === 0 ? undefined : excludedDocIds }),
    ...defined({ policyRestricted: hidden.size > 0 ? true : undefined }),
    ...defined({ withheldCodexIds: projected.withheldCodexIds.length === 0 ? undefined : projected.withheldCodexIds }),
  };
}

export async function computeScanWorker(input: ScanWorkerInput): Promise<ScanComputeOutcome> {
  const scopeMode = (input.params['scope'] as { readonly mode?: string } | undefined)?.mode ?? 'full';
  if (scopeMode === 'full' && containersOf(input.state).length > 0) await loadInkCompiler();
  const dialogue = scopeMode === 'full' ? dialogueFactsOf(input.state) : undefined;
  const sourceProjections = input.sourceProjections === undefined ? undefined : new Map(Object.entries(input.sourceProjections));
  return scanCompute(input.params, {
    state: input.state,
    file: input.file,
    ...defined({
      approvedLargeScope: input.approvedLargeScope,
      excludedDocIds: input.excludedDocIds,
      termDefinitionSites: input.termDefinitionSites,
      policyRestricted: input.policyRestricted,
      withheldCodexIds: input.withheldCodexIds,
    }),
    detector: countIn,
    ...defined({ dialogue, sourceProjections }),
  });
}
