/** `ToolResults`, the result specs as a TypeScript type, and the check that the two agree (results.ts says why). */

import type { ToolData, ToolValue } from '@caotang/bus';

import type { SessionHistoryPage } from '../tools/session-history.js';
import type { TextSearchData } from '../tools/text-search.js';
import type { RESULT_SPECS } from './specs.js';

type Words = number;
type Text = string;
type Names = readonly string[];

/** One node a change touched, as `ToolValue.affected` names it. Not part of `data`. */
type Ref = { readonly id: string; readonly title: string };

/** One card of the codex, as `@caotang/codex` shapes it. Declared open in the spec: an entry carries what its type needs. */
type CodexCard = Readonly<Record<string, unknown>>;

type DelegateHelperData = {
  readonly agent: 'reader' | 'general';
  readonly agentPath: string;
  readonly status: 'done' | 'partial' | 'failed';
  readonly summary: string;
  readonly proposedSteps: readonly Readonly<Record<string, unknown>>[];
  readonly read: Names;
  readonly usage: { readonly modelCalls: number; readonly promptTokens: number; readonly completionTokens: number };
};

type BriefBase = {
  readonly briefId: string;
  readonly expiresAt: string;
  readonly framing: string;
  readonly reply: string;
  readonly applyWith: Readonly<Record<string, unknown>>;
  readonly applyTool: 'scene.apply' | 'dialogue.apply' | 'shots.apply';
  readonly droppedContext: Names;
};

type Brief = BriefBase & {
  readonly revision: number;
  readonly messages: readonly { readonly role: string; readonly content: string }[];
};

type SynopsisBrief = Omit<BriefBase, 'applyTool'> & {
  readonly applyTool: 'synopsis.apply';
  readonly docs: readonly Ref[];
  readonly revisions: Readonly<Record<string, number>>;
  readonly calls: readonly {
    readonly doc: Ref;
    readonly messages: readonly { readonly role: string; readonly content: string }[];
    readonly droppedContext: Names;
  }[];
};

type DialogueDraft = {
  readonly container: string;
  readonly newBeats: Names;
  readonly warnings: Names;
};

type SceneDraft = {
  readonly doc: Ref;
  readonly mode: 'draft' | 'continue' | 'rewrite_selection';
  readonly words: Words;
  readonly range: { readonly from: number; readonly to: number };
  readonly revision: number;
};

type FindingGroupData = {
  readonly checkId: string;
  readonly factGroup: string;
  readonly type: string;
  readonly severity: 'error' | 'warning' | 'info';
  readonly count: number;
  readonly findingIds: Names;
  readonly docIds: Names;
};

type VocabularyTerm = { readonly id: string; readonly name: string };

/**
 * What `ToolValue.data` holds on success, by tool. Hand-written beside the specs (specs.ts); `SpecAgrees` keeps the two in step.
 * An optional key is one the spec does not require.
 */
export interface ToolResults {
  'project.overview': {
    readonly title: string;
    readonly empty: boolean;
    readonly tree: readonly {
      readonly id: string;
      readonly title: string;
      readonly type: string;
      readonly status: string | null;
      readonly children: readonly { readonly id: string; readonly title: string; readonly type: string; readonly status: string | null }[];
      readonly childrenTotal?: number;
    }[];
    readonly vocabulary: { readonly statuses: readonly VocabularyTerm[]; readonly labels: readonly VocabularyTerm[] };
    readonly totalWords: Words;
    readonly session: { readonly todayWords: Words; readonly target: number | null } | null;
    readonly savedFilters: number;
    readonly filters: readonly { readonly id: string; readonly name: string }[];
    readonly goals: readonly { readonly id: string; readonly name: string; readonly target: number }[];
    /** The hall the project started from, in one line (halls.md §7.4); absent for a hall-less project, whose overview bytes do not change. */
    readonly hall?: { readonly id: string; readonly name: string; readonly starter?: string };
    readonly withheld?: number;
  };
  'binder.read_tree': {
    readonly root: Ref;
    readonly depth: number;
    readonly include: 'counts' | 'synopsis' | 'none';
    readonly nodes: readonly {
      readonly id: string;
      readonly title: string;
      readonly type: string;
      readonly parentId: string | null;
      readonly order: number;
      readonly depth: number;
      readonly status: string | null;
      readonly label: string | null;
      readonly synopsis?: string;
      readonly words?: Words;
    }[];
    readonly total: number;
    readonly truncated: boolean;
    readonly withheld?: number;
    readonly note?: Text;
  };
  'doc.read': {
    readonly doc: Ref;
    readonly range?: { readonly from: number; readonly to: number; readonly length: number };
    readonly format: 'detailed' | 'concise';
    readonly text?: Text;
    readonly words?: Words;
    readonly characters?: number;
    readonly structure?: {
      readonly words: Words;
      readonly characters: number;
      readonly paragraphs: number;
      readonly scenes: number;
      readonly headings: readonly { readonly level: number; readonly text: string }[];
    };
    readonly synopsis?: Text;
    readonly lead?: Text;
  };
  'notes.read': { readonly doc: Ref; readonly synopsis?: Text; readonly keywords?: Names; readonly notes?: Text };
  'meta.set': {
    readonly changed: readonly Ref[];
    readonly patch: {
      readonly status?: string;
      readonly label?: string;
      readonly keywords_add?: Names;
      readonly keywords_remove?: Names;
    };
  };
  'notes.append': { readonly doc: Ref; readonly appended: number };
  'synopsis.fill': {
    readonly rows: readonly { readonly doc: Ref; readonly action: 'create' | 'replace'; readonly words: Words }[];
    readonly count: number;
  };
  'scene.draft': SceneDraft;
  'binder.restructure': { readonly applied: number; readonly operations: Names };
  'continuity.scan': {
    readonly scope: Names;
    readonly aspects: Names;
    readonly findings: readonly {
      readonly aspect: 'timeline' | 'characters' | 'props' | 'custom';
      readonly severity: 'info' | 'minor' | 'major';
      readonly docs: Names;
      readonly quote: string;
      readonly note: string;
    }[];
    readonly count: number;
  };
  'export.compile': {
    readonly scope: 'manuscript' | 'part';
    readonly format: string;
    readonly command: 'export.compile' | 'export.compileSelection';
    readonly includeRootIds: Names;
    readonly result: Readonly<Record<string, unknown>> | null;
    readonly recipe?: string;
  };
  'codex.read': {
    readonly entries: readonly CodexCard[];
    readonly total: number;
    readonly truncated: boolean;
    readonly withheld?: number;
    readonly note?: Text;
  };
  'codex.write': {
    readonly created: Names;
    readonly updated: Names;
    readonly attachmentChanges: number;
    readonly diffs: readonly CodexCard[];
    readonly diffsOmitted?: number;
  };
  'doc.import': {
    readonly doc: Ref;
    readonly parent: { readonly title: string };
    readonly words: Words;
    readonly characters: number;
    readonly scan?: Readonly<Record<string, unknown>>;
  };
  'codex.import': {
    readonly created: Names;
    readonly attached: number;
    readonly origin: 'import';
    readonly diffs: readonly CodexCard[];
    readonly diffsOmitted?: number;
    readonly scan?: Readonly<Record<string, unknown>>;
  };
  'coherence.scan': {
    readonly runId: string;
    readonly status: 'complete' | 'partial' | 'discarded';
    readonly findingsUpserted: number;
    readonly documents: number;
    readonly groups: readonly FindingGroupData[];
    readonly notes: Names;
  };
  'coherence.review': {
    readonly runId: string;
    readonly status: 'complete' | 'partial';
    readonly findingsUpserted: number;
    readonly groups: readonly FindingGroupData[];
    readonly notes: Names;
  };
  'coherence.setFindingStatus': { readonly findingId: string; readonly status: 'fixed'; readonly alreadyFixed: boolean };
  'tool.search': {
    readonly matches: readonly {
      readonly source: 'native' | 'external';
      readonly name: string;
      readonly serverKey?: string;
      readonly serverName?: string;
      readonly toolName?: string;
      readonly excerpt: string;
      readonly risk: 'read' | 'write';
    }[];
    readonly surfaced: Names;
  };
  'shots.derive': { readonly folder: string; readonly scene: string; readonly shots: number };
  'shots.annotate': { readonly changed: number; readonly unchanged: number };
  'prompt.draft': { readonly vendor: string; readonly writes: number };
  'prompt.variant': {
    readonly shotId: string;
    readonly shotNumber: number;
    readonly vendor: string;
    readonly variation: string;
    readonly field: 'prompt.camera' | 'prompt.style' | 'audio.ambient';
    readonly current: string;
    readonly alternatives: readonly Readonly<Record<string, unknown>>[];
    readonly base: string;
    readonly model: string;
  };
  'dialogue.draft': DialogueDraft;
  'dialogue.table': {
    readonly containerId: string;
    readonly title: string;
    readonly format: 'csv' | 'json';
    readonly rows: number;
    readonly missingLineIds: number;
    readonly engineTarget: string | null;
    readonly locale: string | null;
    readonly table?: readonly Readonly<Record<string, unknown>>[];
    readonly csv?: string;
  };
  'hall.describe': {
    readonly hall: { readonly id: string; readonly name: string; readonly starter?: string };
    /** The briefing: what the hall is, what it asks of you here, and how it is stored. */
    readonly text: string;
    /** The lines the briefing left out to stay inside its cap, so nothing is dropped in silence. */
    readonly omitted?: readonly string[];
  };
  'skill.load': { readonly skill: string; readonly label: string; readonly instructions: string; readonly allowedTools?: readonly string[]; readonly note?: string; readonly files?: readonly string[] };
  'skill.read': { readonly skill: string; readonly path: string; readonly text: string };
  'memory.read': {
    readonly slug?: string;
    readonly type?: string;
    readonly title?: string;
    readonly body?: string;
    readonly origin?: string;
    readonly digest?: string;
    readonly instructions?: { readonly file: string | null; readonly characters: number; readonly digest: string };
    readonly notes?: readonly {
      readonly slug: string;
      readonly type: string;
      readonly title: string;
      readonly origin: string;
      readonly characters: number;
      readonly digest: string;
    }[];
    readonly noteLimit?: { readonly bodyCharacters: number };
    readonly unreadable?: Names;
  };
  'session.history': SessionHistoryPage;
  'text.search': TextSearchData;
  'agent.delegate': Partial<Omit<DelegateHelperData, 'summary'>> & {
    readonly notice: string;
    readonly summary: string;
    readonly results?: readonly ({ readonly chapter: string } & Pick<DelegateHelperData, 'status' | 'summary'> & Partial<Omit<DelegateHelperData, 'status' | 'summary'>>)[];
    readonly omitted?: string;
  };
  'scene.brief': Brief & { readonly doc: Ref; readonly mode: 'draft' | 'continue' | 'rewrite_selection' };
  'scene.apply': SceneDraft;
  'synopsis.brief': SynopsisBrief;
  'synopsis.apply': ToolResults['synopsis.fill'];
  'dialogue.brief': Brief & { readonly container: Ref };
  'dialogue.apply': DialogueDraft;
  'shots.brief': Brief & { readonly doc: Ref; readonly granularity: 'key-shots' | 'full-coverage' };
  'shots.apply': ToolResults['shots.derive'];
  'notes.replace': { readonly doc: Ref; readonly characters: number };
  'synopsis.set': { readonly doc: Ref; readonly characters: number };
  'vocabulary.upsert': {
    readonly kind: 'status' | 'label';
    readonly id: string | null;
    readonly name: string;
    readonly color?: string;
    readonly added: boolean;
  };
  'filter.save': { readonly id: string | null; readonly name: string };
  'goal.save': { readonly id: string | null; readonly node: string; readonly target: number };
  'memory.write': { readonly slug: string; readonly created: boolean; readonly digest: string };
  'research.read': {
    readonly records: readonly {
      readonly id: string;
      readonly kind: 'answer' | 'finding' | 'gap';
      readonly title: string;
      readonly origin: 'writer' | 'agent';
      readonly status?: 'open' | 'resolved' | 'dropped';
      readonly supersededBy?: string;
      readonly supersedes?: readonly string[];
      readonly citations: number;
      readonly excerpt: string;
      readonly body?: string;
      readonly sessionId?: string;
      readonly turnId?: string;
    }[];
    readonly total: number;
    readonly note?: string;
    readonly nextCursor?: string;
    readonly nextOffset?: number;
  };
  'research.save': { readonly recordId: string; readonly kind: 'answer' | 'finding'; readonly title: string; readonly citations: number; readonly created: boolean };
  'research.gap': { readonly recordId: string; readonly status: 'open' | 'resolved' | 'dropped'; readonly created: boolean };
  'instructions.propose': { readonly file: 'CAOTANG.md'; readonly characters: number; readonly digest: string };
}

/** The data type of a call to `N`: the row's own when `N` is a literal tool name, any JSON object otherwise. */
export type ResultData<N extends string> = N extends keyof ToolResults ? ToolResults[N] : ToolData;

/** A successful call to `N`, typed by its row. */
export type ResultOf<N extends keyof ToolResults> = ToolValue<ToolResults[N]>;

/**
 * Whether a value came from the row `name`, so its `data` can be read by key. The value is known by the call that made it: a tool's
 * answer has its row's shape, which the tests hold every tool to (`testing.ts`), so the production reader does not check it again.
 */
export function isResultOf<N extends keyof ToolResults>(name: N, tool: string, _value: ToolValue): _value is ResultOf<N> {
  return tool === name;
}

/* ------------------------------------------------------------------ *
 * Spec and type must agree
 * ------------------------------------------------------------------ */

type OptionalKeys<T> = { [K in keyof T]-?: object extends Pick<T, K> ? K : never }[keyof T];
type RequiredKeys<T> = Exclude<keyof T, OptionalKeys<T>>;
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

/**
 * True when a spec built with `param.object` and the type it stands for list the same keys and require the same ones. The
 * check is on the top level of the result, which is where a renamed or dropped field is most likely; the runtime check
 * (`testing.ts`) walks the nesting.
 */
export type SpecAgrees<S extends { readonly properties: object; readonly required: readonly string[] }, T> =
  Same<keyof S['properties'], keyof T> extends true ? Same<S['required'][number], RequiredKeys<T>> : false;

/** The rows of `ToolResults` the first-load registry declares. */
export type CoreResultTypeName = Exclude<keyof ToolResults, 'synopsis.brief' | 'synopsis.apply'>;
/** Every first-load entry of `ToolResults` against its spec: a `false` here is a compile error where `RESULT_AGREEMENT` is declared. */
export type ResultAgreement = { readonly [N in CoreResultTypeName]: SpecAgrees<(typeof RESULT_SPECS)[N], ToolResults[N]> };
