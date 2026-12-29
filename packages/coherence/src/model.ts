/**
 * The `coherence.json` data model — [coherence.md §3–§5](../../../docs/architecture/coherence.md).
 *
 * Field names, enum members and limits are the spec's. Where the engine needs a
 * value the spec does not name (a one-line finding message, the free-text note of
 * a dismissal, the run's report lines) the field is optional and additive, and it
 * is marked as such beside its declaration. Nothing here is a second source of
 * truth for the manuscript: a finding quotes it, a scene declaration sits beside it.
 */

import type { MessageRef } from '@caotang/i18n';

/** project-format §1: a top-level file beside `caotang.json`, loaders ignore it when unknown. */
export const COHERENCE_FILE = 'coherence.json';

/** §3: `formatVersion: 1`. The file is additive, so there is no bump (project-format §2). */
export const COHERENCE_FORMAT_VERSION = 1 as const;

/** §3 `Evidence.quote`: "≤ 300 chars, verbatim slice". */
export const EVIDENCE_QUOTE_LIMIT = 300;

/** §3 `WorldRule.text`: "≤ 300 chars". */
export const WORLD_RULE_TEXT_LIMIT = 300;

/** §4.4 `KnowledgeFact.text`: "one sentence, ≤ 300 chars". */
export const KNOWLEDGE_TEXT_LIMIT = 300;

/**
 * Engine assumption, not a spec value: §3 says run history is "capped (§6)" and §6
 * names no number. Fifty keeps the Run history section short and the file small.
 */
export const RUN_HISTORY_LIMIT = 50;

/** Engine assumption: a dismissed or fixed finding keeps its last ten re-detections. */
export const REDETECTION_LIMIT = 10;

/** §6.3 free-text note on a dismissal or fix. The spec sets no number; this is one. */
export const NOTE_LIMIT = 500;

/**
 * project-format §4's rolling depth, applied to `coherence.json`: the previous
 * generations are kept as `coherence.json.bak.1` … `.bak.3`, and a load restores
 * from the newest one that reads (file.ts).
 */
export const COHERENCE_SNAPSHOT_COUNT = 3;

/** §6.2: a scope over more than this many documents needs explicit approval. */
export const SCAN_DOC_GUARD = 20;

/** §7 tool 16: `maxFindings` defaults to 50 and is capped at 200. */
export const MAX_FINDINGS_DEFAULT = 50;
export const MAX_FINDINGS_CAP = 200;

export const FINDING_CLASSES = ['deterministic', 'llm'] as const;
export type FindingClass = (typeof FINDING_CLASSES)[number];

export const FINDING_SEVERITIES = ['error', 'warning', 'info'] as const;
export type FindingSeverity = (typeof FINDING_SEVERITIES)[number];

export const FINDING_STATUSES = ['open', 'dismissed', 'fixed'] as const;
export type FindingStatus = (typeof FINDING_STATUSES)[number];

export const RUN_KINDS = ['deterministic', 'llm'] as const;
export type RunKind = (typeof RUN_KINDS)[number];

export const RUN_STATUSES = ['complete', 'partial', 'discarded'] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export const WORLD_RULE_ORIGINS = ['manual', 'found'] as const;
export type WorldRuleOrigin = (typeof WORLD_RULE_ORIGINS)[number];

/**
 * The deterministic registry, closed (§5.4: adding a check is a spec change with fixtures). The first eight are §5.1's; the
 * rest come from the specs that ride this rule (screenplay.md §4, storyboard.md §5, dialogue-narrative.md §5, §5.5, §4.4,
 * comics.md §3.2 and §4, av-script.md §7). New ids are appended, so the order of the first eight, which the run report and
 * the check order depend on, does not move.
 */
export const DETERMINISTIC_CHECK_IDS = [
  'codex.alias-collisions',
  'codex.never-mentioned',
  'timeline.order-drift',
  'timeline.relation',
  'timeline.window',
  'timeline.overlap',
  'pov.coverage',
  'presence.expected',
  'script.cue-collision',
  'script.cue-consistency',
  'script.shot-coverage',
  'branch.loose-end',
  'branch.dead-end',
  'dialogue.speaker-unknown',
  'timeline.gap',
  'plot.unresolved-thread',
  'knowledge.leak',
  'medium.speaker-parity',
  'comic.balloon-density',
  'comic.em-dash',
  'comic.caps-policy',
  'comic.balloon-coverage',
  'av.untimed-segment',
  'av.speaker-unknown',
  'av.runtime-overrun',
  'reference.unresolved',
  'term.used-not-defined',
  'term.defined-not-used',
  'term.defined-twice',
  'term.capitalisation',
  'term.used-before-definition',
  'draft.placeholders',
  'citation.unregistered',
  'citation.uncited',
  'citation.quote-mismatch',
  'citation.pinpoint-missing',
] as const;
export type DeterministicCheckId = (typeof DETERMINISTIC_CHECK_IDS)[number];

/** The three checks whose findings the dialogue module computes and the app passes in (dialogue-narrative.md §5). */
export const BRANCH_CHECK_IDS = ['branch.loose-end', 'branch.dead-end', 'dialogue.speaker-unknown'] as const;
export type BranchCheckName = (typeof BRANCH_CHECK_IDS)[number];

/**
 * The plain-words name of each check, for the Settings section and the scope line. The spec names the checks by id;
 * a writer reads these. Kept beside the ids so a check added to the registry cannot ship without a label.
 */
export const DETERMINISTIC_CHECK_LABELS: Readonly<Record<DeterministicCheckId, string>> = {
  'codex.alias-collisions': 'Two codex entries share a name or alias',
  'codex.never-mentioned': 'A codex entry is never named in the manuscript',
  'timeline.order-drift': 'Scenes run out of chronological order',
  'timeline.relation': 'A scene is placed before a scene it must follow',
  'timeline.window': 'A scene falls outside its folder’s declared days',
  'timeline.overlap': 'Sibling scenes overlap in time',
  'pov.coverage': 'A declared point of view is never named in its scene',
  'presence.expected': 'A character expected in a scene is never named there',
  'script.cue-collision': 'A screenplay character cue matches no codex entry',
  'script.cue-consistency': 'One screenplay character is cued with two spellings',
  'script.shot-coverage': 'Storyboard shots miss dialogue, a duration or an anchor',
  'branch.loose-end': 'A dialogue branch runs out without an ending',
  'branch.dead-end': 'A dialogue knot can never be reached',
  'dialogue.speaker-unknown': 'A dialogue speaker matches no codex entry',
  'timeline.gap': 'A scene is days after the scene before it',
  'plot.unresolved-thread': 'A thread’s declared payoff is not in the manuscript',
  'knowledge.leak': 'A character knows something before they learn it',
  'medium.speaker-parity': 'The screenplay and its dialogue name different speakers',
  'comic.balloon-density': 'A balloon or panel carries more words than the lettering guidance',
  'comic.em-dash': 'A balloon uses an em dash instead of a double dash',
  'comic.caps-policy': 'A ß in a caps book will be lettered as SS',
  'comic.balloon-coverage': 'A script line has no balloon, or a balloon no longer matches its script line',
  'av.untimed-segment': 'An AV segment has no timing and is left out of the episode total',
  'av.speaker-unknown': 'An AV speaker matches no codex entry',
  'av.runtime-overrun': 'An AV episode runs over its target runtime',
  'reference.unresolved': 'A cross-reference names a label the project does not define',
  'term.used-not-defined': 'A term is used without a definition',
  'term.defined-not-used': 'A defined term is never used in the manuscript',
  'term.defined-twice': 'Two term entries define the same term',
  'term.capitalisation': 'A term is written with different capitalisation',
  'term.used-before-definition': 'A term is used before its definition',
  'draft.placeholders': 'A placeholder such as TODO or XX is left in the text',
  'citation.unregistered': 'A citation key matches no source or authority in the register',
  'citation.uncited': 'A source or authority in the register is never cited',
  'citation.quote-mismatch': 'A linked quote does not match the stored text of its source',
  'citation.pinpoint-missing': 'A linked quote’s passage is missing from its source',
};

/** §5.3's five ConStory categories. The enum is closed; subtypes are model-proposed strings. */
export const LLM_CATEGORIES = ['timeline-plot', 'characterization', 'world-building', 'factual', 'narrative-style'] as const;
export type LlmCategory = (typeof LLM_CATEGORIES)[number];

/** §5.2.1: `timelineMode`. Absent means `linear`. `time-skip` exempts `timeline.gap` and no other check (§11 D12). */
export const TIMELINE_MODES = [
  'linear',
  'flashback',
  'flash-forward',
  'parallel',
  'frame',
  'dream',
  'mythic',
  'backstory',
  'simultaneous',
  'circular',
  'time-skip',
] as const;
export type TimelineMode = (typeof TIMELINE_MODES)[number];

/**
 * §5.2.2: `storyPart`. Absent means the main story. Declared, never inferred from days or binder position; independent of
 * `timelineMode`. Its one check consumer is `timeline.gap`, which never compares two scenes across a part boundary.
 */
export const STORY_PARTS = ['prologue', 'epilogue'] as const;
export type StoryPart = (typeof STORY_PARTS)[number];

/** §5.2.2: `dayOffset` is a whole number from −this to +this. Day 0 is the reference day, usually the opening. */
export const DAY_OFFSET_LIMIT = 10_000_000;

/** A quoted span. Offsets are into the body projection (project-format §3), never into the editor. */
export interface Evidence {
  docId: string;
  quote: string;
  from: number;
  to: number;
  /** Cross-run reporting key only (edit-anchors §4) — never an apply-time anchor. Unset until a hash is specified. */
  paraHash?: string;
}

/** A later run that found a dismissed or fixed finding again (§6.1 cases 2 and 3). */
export interface Redetection {
  runId: string;
  at: string;
  evidence: Evidence[];
}

export interface ModelMeta {
  model: string;
  promptTokens: number;
  completionTokens: number;
}

export interface Finding {
  /** "f_" + 10 Crockford base32 (§3). */
  id: string;
  /** The run that produced or last updated it. */
  runId: string;
  class: FindingClass;
  /** A §5.1 check id, or `llm:<category>` for the model-judged class (§4.1). */
  checkId: string;
  /** Stable subtype key. */
  type: string;
  severity: FindingSeverity;
  status: FindingStatus;
  /** `lower(entity + '|' + attribute)` (§4.2). Findings sharing it render as one group card. */
  factGroup: string;
  /**
   * 1–2 passages (§3). Codex-level findings (alias collisions, never-mentioned)
   * quote no manuscript passage, so their list is empty; the spec is silent there.
   */
  evidence: Evidence[];
  /** Evidence chain, llm class only (§3). */
  reasoning?: string;
  modelMeta?: ModelMeta;
  createdAt: string;
  updatedAt: string;
  /** §6.3: required when `status` is `dismissed`; a value from the picker. */
  dismissedReason?: string;
  /** §3: finding id that replaced this one. Reserved; nothing supersedes yet. */
  supersededBy?: string;
  /** Additive (not in §3): the one-line statement the inbox card shows. */
  message: string;
  /**
   * §3's additive message reference (I7): a deterministic check's stable id, values and English
   * template. It sits beside {@link message}, which stays exactly as written for old files and for
   * the MCP server, the SDK and the CLI. `llm:*` findings never carry one: the model writes its
   * prose in the language of the scan and a later interface switch must not rewrite it.
   */
  messageRef?: MessageRef;
  /** Additive (not in §3): the declaration side, rendered as the "expected" line (§5.1). */
  expected?: string;
  /** Additive (not in §3): the free-text note from the last dismissal or fix. */
  note?: string;
  /** Additive (not in §3): later runs that found this again while it was dismissed or fixed (§6.1). */
  redetections?: Redetection[];
  /**
   * Additive (not in §3): the run that created the finding. `runId` moves with every
   * update, so it cannot say who made the finding. Discard run (§7.1) needs that.
   */
  createdByRunId?: string;
  /**
   * Additive (not in §3): when the writer last touched the finding (dismiss, re-open,
   * mark fixed), or the agent's successful fix. A touched finding survives a discarded
   * run with its history (§7.1), whatever its status is now.
   */
  touchedAt?: string;
}

export interface CoherenceRun {
  /** "r_" + 10 base32. */
  id: string;
  at: string;
  kind: RunKind;
  checkIds: string[];
  /**
   * The documents the run read. `mode` is what the writer asked for (coherence.md §6.2), so "Run again" can scan the same scope;
   * a run recorded before it was kept has no mode (additive, so the format version does not change).
   */
  scope: { docIds: string[]; mode?: 'doc' | 'changed' | 'full' };
  findingsUpserted: string[];
  tokens?: { promptTokens: number; completionTokens: number };
  model?: string;
  status: RunStatus;
  /** Additive (not in §4.1): the run report, one plain line per fact (§7 "turn report"). */
  notes?: string[];
}

/** §5.5: a thread the writer declares on the scene that sets it up. `id` is the writer's handle, `payoff` the document that pays it off. */
export interface SceneThread {
  id: string;
  payoff: string;
  /** One line on what the payoff is for. No check reads it. */
  note?: string;
}

/** §4.4: a character (a codex entry id) and a knowledge fact (a `k_` id). The unit `learns` and `knows` are lists of. */
export interface KnowledgeLink {
  entryId: string;
  factId: string;
}

/** §5.2 plus §5.2.1, §5.5 and §4.4. Keys of `sceneMeta` are binder node ids: documents, and folders for window spans. */
export interface SceneMeta {
  /** A codex entry id (§5.2). Free text is accepted and reported as an unanchored finding. */
  pov?: string;
  /**
   * Whole days from day 0, the story's reference day. Offsets, never real dates (§5.2). May be negative, down to
   * −{@link DAY_OFFSET_LIMIT}, for what happens before day 0, such as a prologue (§5.2.2).
   */
  dayOffset?: number;
  /** Integer days, default 0 — a scene occupies one day unless declared (§5.2, §5.1 overlap note). */
  durationDays?: number;
  /** Finish-to-start dependencies on document ids (§5.2). */
  after?: string[];
  /** Codex entry ids that must be named in this scene (§5.2). */
  expectedPresent?: string[];
  /** §5.2.1. Absent is `linear`. */
  timelineMode?: TimelineMode;
  /** §5.5. Additive: absent and an empty list both mean the scene declares no thread. */
  threads?: SceneThread[];
  /** §4.4. Additive: absent and an empty list both mean the scene teaches no one anything. */
  learns?: KnowledgeLink[];
  /** §4.4. Additive: absent and an empty list both mean the scene shows no one acting on a fact. */
  knows?: KnowledgeLink[];
  /** §5.1 `medium.speaker-parity`. Additive: the id of the dialogue container this scene's speakers are compared with; absent means not compared. */
  dialogueContainer?: string;
  /**
   * §5.2.2. Additive: the part of the book this scene belongs to. On a folder it covers the scenes under it, unless a scene
   * (or a nearer folder) declares its own. Absent is the main story.
   */
  storyPart?: StoryPart;
  /** timeline.md §2.3: declared in the main story, overriding a prologue or epilogue inherited from a folder above. Additive; only `true` is stored. */
  mainStory?: true;
}

export interface WorldRule {
  /** "w_" + 10 base32. */
  id: string;
  /** One sentence, at most {@link WORLD_RULE_TEXT_LIMIT} characters. */
  text: string;
  /** `manual` is writer canon; `found` is extracted and stays in review until anchored (§4.3). */
  origin: WorldRuleOrigin;
  source?: Evidence;
  verified?: boolean;
  createdAt: string;
  updatedAt: string;
}

/** §4.4: a fact whose spread through the cast is tracked. Which characters know it, and since when, is derived from the scenes' `learns`. */
export interface KnowledgeFact {
  /** "k_" + 10 base32. */
  id: string;
  /** One sentence, at most {@link KNOWLEDGE_TEXT_LIMIT} characters. */
  text: string;
  /** The world rule this fact restates, when the writer linked one. */
  ruleId?: string;
  /** The codex entry this fact is about, when the writer linked one. */
  entryId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ReviewStateEntry {
  lastReviewedRevision: number;
  lastReviewedAt: string;
}

/** §3's `CoherenceFile`, one per project. */
export interface CoherenceFile {
  formatVersion: typeof COHERENCE_FORMAT_VERSION;
  findings: Finding[];
  runs: CoherenceRun[];
  sceneMeta: Record<string, SceneMeta>;
  worldRules: WorldRule[];
  /** §4.4. Additive: a file without the key loads as an empty list. */
  knowledge: KnowledgeFact[];
  reviewState: Record<string, ReviewStateEntry>;
}

export function emptyCoherenceFile(): CoherenceFile {
  return {
    formatVersion: COHERENCE_FORMAT_VERSION,
    findings: [],
    runs: [],
    sceneMeta: {},
    worldRules: [],
    knowledge: [],
    reviewState: {},
  };
}

/**
 * §4.3: a rule is canon when the writer wrote it, or when an extraction was
 * anchored to a verified source span. An unanchored extraction is never canon.
 */
export function isCanonRule(rule: WorldRule): boolean {
  if (rule.origin === 'manual') return true;
  return rule.verified === true && rule.source !== undefined;
}
