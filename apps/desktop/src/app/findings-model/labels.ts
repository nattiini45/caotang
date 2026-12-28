/**
 * The findings tab's words: the severity sections, the check, type, reason, model-category, mode and story-part label
 * tables, the status filter, the plain-words names of a check or a dismissal reason, and the day label. Part of the
 * findings model (findings-model.ts); pure label tables and their readers, no views built here.
 */
import { i18n, type MessageDescriptor } from '@lingui/core';
import { msg, t } from '@lingui/core/macro';
import { DISMISSAL_REASONS, type DeterministicCheckId, type EffectiveStoryPart, type FindingSeverity, type FindingStatus } from '@caotang/coherence';
import { isolate, numberFormat } from '@caotang/i18n';
import { formatterLocale } from '../../i18n/format-locale.js';

/* lingui-set comment="Counts are display values; title and model identify writer content and the selected model. Check labels form a standalone list after a colon." */

/** The severity sections, most severe first (coherence.md §5.3: the severity the check or the category gives). */
export const SEVERITY_SECTIONS: readonly { readonly severity: FindingSeverity; readonly label: string }[] = [
  { severity: 'error', get label() { return t`Errors`; } },
  { severity: 'warning', get label() { return t`Warnings`; } },
  { severity: 'info', get label() { return t`Notes`; } },
];

/* lingui-set comment="Counts are display values; title and model identify writer content and the selected model. Check labels form a standalone list after a colon." */

const CHECK_LABELS: Readonly<Record<DeterministicCheckId, MessageDescriptor>> = {
  'codex.alias-collisions': msg`Two codex entries share a name or alias`,
  'codex.never-mentioned': msg`A codex entry is never named in the manuscript`,
  'timeline.order-drift': msg`Scenes run out of chronological order`,
  'timeline.relation': msg`A scene is placed before a scene it must follow`,
  'timeline.window': msg`A scene falls outside its folder’s declared days`,
  'timeline.overlap': msg`Sibling scenes overlap in time`,
  'pov.coverage': msg`A declared point of view is never named in its scene`,
  'presence.expected': msg`A character expected in a scene is never named there`,
  'script.cue-collision': msg`A screenplay character cue matches no codex entry`,
  'script.cue-consistency': msg`One screenplay character is cued with two spellings`,
  'script.shot-coverage': msg`Storyboard shots miss dialogue, a duration or an anchor`,
  'branch.loose-end': msg`A dialogue branch runs out without an ending`,
  'branch.dead-end': msg`A dialogue knot can never be reached`,
  'dialogue.speaker-unknown': msg`A dialogue speaker matches no codex entry`,
  'timeline.gap': msg`A scene is days after the scene before it`,
  'plot.unresolved-thread': msg`A thread’s declared payoff is not in the manuscript`,
  'knowledge.leak': msg`A character knows something before they learn it`,
  'medium.speaker-parity': msg`The screenplay and its dialogue name different speakers`,
  'comic.balloon-density': msg`A balloon or panel carries more words than the lettering guidance`,
  'comic.em-dash': msg`A balloon uses an em dash instead of a double dash`,
  'comic.caps-policy': msg`A ß in a caps book will be lettered as SS`,
  'comic.balloon-coverage': msg`A script line has no balloon, or a balloon no longer matches its script line`,
  'av.untimed-segment': msg`An AV segment has no timing and is left out of the episode total`,
  'av.speaker-unknown': msg`An AV speaker matches no codex entry`,
  'av.runtime-overrun': msg`An AV episode runs over its target runtime`,
  'reference.unresolved': msg`A cross-reference names a label the project does not define`,
  'term.used-not-defined': msg`A term is used without a definition`,
  'term.defined-not-used': msg`A defined term is never used in the manuscript`,
  'term.defined-twice': msg`Two term entries define the same term`,
  'term.capitalisation': msg`A term is written with different capitalisation`,
  'term.used-before-definition': msg`A term is used before its definition`,
  'draft.placeholders': msg`A placeholder such as TODO or XX is left in the text`,
  'citation.unregistered': msg`A citation key matches no source or authority in the register`,
  'citation.uncited': msg`A source or authority in the register is never cited`,
  'citation.quote-mismatch': msg`A linked quote does not match the stored text of its source`,
  'citation.pinpoint-missing': msg`A linked quote’s passage is missing from its source`,
};

export const TYPE_LABELS: Readonly<Record<string, MessageDescriptor>> = {
  'alias-collision': msg`Shared name`,
  'never-mentioned': msg`Never named`,
  'order-drift': msg`Out of order`,
  'strand-order-drift': msg`Out of order in its strand`,
  'after-violated': msg`Placed before a scene it follows`,
  'outside-span': msg`Outside the folder’s days`,
  'sibling-overlap': msg`Overlapping scenes`,
  'time-gap': msg`A gap in time`,
  'knows-before-learns': msg`Knows before learning`,
  'never-learns': msg`Never learns it`,
  'pov-unresolved': msg`Unknown point of view`,
  'pov-not-named': msg`Point of view not named`,
  'expected-absent': msg`Expected character missing`,
  'cue-unmatched': msg`Cue matches no codex entry`,
  'cue-spelling': msg`Cue spelled two ways`,
  'duration-missing': msg`Shot without a duration`,
  uncovered: msg`Not covered by a shot`,
  'anchor-drift': msg`Shot anchor moved`,
  'loose-end': msg`Loose end`,
  unreachable: msg`Unreachable knot`,
  'unresolved-speaker': msg`Unknown speaker`,
  'ambiguous-speaker': msg`Speaker matches two entries`,
  'speaker-differs': msg`Speaker spelled differently`,
  'speaker-screenplay-only': msg`Only the screenplay has this speaker`,
  'speaker-dialogue-only': msg`Only the dialogue has this speaker`,
  unletteredLine: msg`Script line without a balloon`,
  staleAnchor: msg`Balloon’s script text changed`,
  brokenBalloon: msg`Balloon missing from its panel`,
  staleDocument: msg`Lettered from another script`,
  'untimed-segment': msg`Segment without a timing`,
  'runtime-overrun': msg`Over the target runtime`,
  'broken-reference': msg`Broken cross-reference`,
  'used-not-defined': msg`Used but not defined`,
  'defined-not-used': msg`Defined but never used`,
  'defined-twice': msg`Defined twice`,
  'inconsistent-capitalisation': msg`Inconsistent capitalisation`,
  'used-before-definition': msg`Used before its definition`,
  placeholder: msg`Placeholder left in the text`,
  'citation-unregistered': msg`Citation key not in the register`,
  'citation-uncited': msg`Registered source or authority never cited`,
  'quote-drifted': msg`Linked quote no longer matches`,
  'quote-moved': msg`Linked quote moved`,
  'quote-ambiguous': msg`Linked quote appears more than once`,
  'pinpoint-missing': msg`Linked passage missing`,
};

const REASON_LABELS: Readonly<Record<(typeof DISMISSAL_REASONS)[number]['id'], MessageDescriptor>> = {
  flashback: msg`Flashback`,
  'in-world-lie': msg`In-world lie`,
  'unreliable-narrator': msg`Unreliable narrator`,
  intentional: msg`Intentional`,
  'false-positive': msg`False positive`,
};

/** The model review's categories in words; a category this build does not name is shown as its id with spaces. */
const MODEL_CATEGORY_LABELS: Readonly<Record<string, MessageDescriptor>> = {
  'timeline-plot': msg`Model: timeline plot`,
  characterization: msg`Model: characterization`,
  'world-building': msg`Model: world building`,
  factual: msg`Model: factual`,
  'narrative-style': msg`Model: narrative style`,
};

/** The timeline modes by name; no declaration reads as linear, and a mode this build does not name is shown as its id. */
const MODE_LABELS: Readonly<Record<string, MessageDescriptor>> = {
  linear: msg`Linear (the default)`,
  flashback: msg`Flashback`,
  'flash-forward': msg`Flash forward`,
  parallel: msg`Parallel`,
  frame: msg`Frame`,
  dream: msg`Dream`,
  mythic: msg`Mythic`,
  backstory: msg`Backstory`,
  simultaneous: msg`Simultaneous`,
  circular: msg`Circular`,
  'time-skip': msg`Time skip`,
};

const STORY_PART_LABELS: Readonly<Record<EffectiveStoryPart, MessageDescriptor>> = {
  prologue: msg`Prologue`,
  epilogue: msg`Epilogue`,
  main: msg`Main story`,
};

/** The label a table holds for `key`, or `undefined` when it holds none (a key from a newer build, or an inherited name). */
export function labelIn(labels: Readonly<Record<string, MessageDescriptor>>, key: string): string | undefined {
  return Object.hasOwn(labels, key) ? i18n._(labels[key] as MessageDescriptor) : undefined;
}

/** The status filter the tab offers. `open` is the default: a dismissed or fixed finding is history until someone asks for it. */
export type FindingFilter = FindingStatus | 'all';

export const FILTER_LABELS: Readonly<Record<FindingFilter, string>> = {
  get open() { return t`Open`; },
  get dismissed() { return t`Dismissed`; },
  get fixed() { return t`Marked fixed`; },
  get all() { return t`All`; },
};

/** A run's check id in words: a deterministic check by its label, a model category as "Model: <category>". */
export function checkLabelForRun(id: string): string {
  if (id.startsWith('llm:')) {
    const category = id.slice('llm:'.length);
    return labelIn(MODEL_CATEGORY_LABELS, category) ?? t`Model: ${{ category: isolate(category.replace(/-/g, ' ')) }}`;
  }
  return Object.hasOwn(CHECK_LABELS, id) ? checkLabelOf(id as DeterministicCheckId) : id;
}

/** The plain-words name of one check, for the Settings section. */
export function checkLabelOf(id: DeterministicCheckId): string {
  return i18n._(CHECK_LABELS[id]);
}

/** One reason on the dismissal picker: its label, its tooltip where the spec gives one, and whether it cross-links to the mode picker. */
export interface ReasonView {
  readonly id: string;
  readonly label: string;
  readonly tooltip: string | undefined;
  readonly crossLink: string | undefined;
}

/** A dismissal reason in the picker's words, as a card shows it. A reason the picker does not hold is shown as written. */
export function dismissalLabelOf(reason: string): string {
  const known = DISMISSAL_REASONS.find((candidate) => candidate.id === reason);
  return known === undefined ? reason : i18n._(REASON_LABELS[known.id]);
}

/** The dismissal picker's reasons, in the order §6.3 lists them. Technique reasons carry the cross-link line. */
export function dismissalReasons(): ReasonView[] {
  return DISMISSAL_REASONS.map((reason) => ({
    id: reason.id,
    label: dismissalLabelOf(reason.id),
    tooltip: reason.id === 'in-world-lie' ? t`In-story deception between characters.` : reason.id === 'unreliable-narrator' ? t`Narration-level deception.` : undefined,
    crossLink: reason.modeCrossLink ? t`Declare this as a scene mode instead.` : undefined,
  }));
}

/** A readable name for a timeline mode, for the picker. */
export function modeLabel(mode: string | undefined): string {
  const named = mode ?? 'linear';
  return labelIn(MODE_LABELS, named) ?? named.replace(/-/g, ' ').replace(/^./, (letter) => letter.toUpperCase());
}

/** A story part as the writer reads it: Prologue, Epilogue, or Main story (coherence.md §5.2.2). */
export function storyPartLabel(part: EffectiveStoryPart): string {
  return i18n._(STORY_PART_LABELS[part]);
}

/** The writer's reading of a day number: a true minus sign, grouped for the formatter locale, as in "Day −14" (coherence.md §8). */
export function dayLabel(day: number): string {
  const magnitude = numberFormat(formatterLocale()).format(Math.abs(day));
  const value = day < 0 ? `−${magnitude}` : magnitude;
  return t`Day ${{ day: isolate(value) }}`;
}
