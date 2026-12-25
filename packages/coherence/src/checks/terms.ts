// i18n: package-refs
/**
 * Defined-term checks — [coherence.md §5.1](../../../../docs/architecture/coherence.md): `term.used-not-defined`,
 * `term.defined-not-used`, `term.defined-twice`, `term.capitalisation` and `term.used-before-definition`.
 *
 * A defined term is a codex entry of type `term`; its definition is the entry's `definition` detail field (halls.md §4.3).
 * The checks read only what the writer declared: the entry and its aliases, the mention counts, and, for where a term
 * is defined, the entry's declared `sources`. Nothing is inferred from the prose.
 */

import { atWordBoundary, canonical, caseFold, compileCodex, isLatinTerm, scanMentions } from '@caotang/codex';
import type { CodexEntry } from '@caotang/store';

import type { DeterministicCheckId, Evidence } from '../model.js';
import { DETERMINISTIC_CHECK_LABELS, EVIDENCE_QUOTE_LIMIT } from '../model.js';
import type { ScannedScene } from '../scope.js';
import { groupKey, labelOf, pairKey, stated, termsOf, type CheckInput, type CheckOutput, type DraftFinding } from './common.js';

function byId(a: CodexEntry, b: CodexEntry): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** The codex `term` entries, in id order so a run is stable. */
function termEntries(input: CheckInput): CodexEntry[] {
  return input.entries.filter((entry) => entry.type === 'term').sort(byId);
}

/** The definition the writer gave the term: its `definition` detail field, trimmed. Empty when none was written. */
export function definitionOf(entry: CodexEntry): string {
  const value = entry.details?.['definition'];
  return typeof value === 'string' ? value.trim() : '';
}

function isDefined(entry: CodexEntry): boolean {
  return definitionOf(entry) !== '';
}

/** Mention hits for one entry across every scanned document, or undefined when a document has no usable count. */
function totalHits(input: CheckInput, entryId: string): number | undefined {
  let total = 0;
  for (const scene of input.scenes) {
    const hits = input.hits.get(scene.docId);
    if (hits === undefined) return undefined;
    total += hits.get(entryId) ?? 0;
  }
  return total;
}

/** The run note for a check that reads mention counts, when they cannot be used. */
function countsUnavailable(input: CheckInput, id: DeterministicCheckId): string | undefined {
  if (input.scenes.length === 0) return `“${DETERMINISTIC_CHECK_LABELS[id]}” not evaluated: no scanned documents`;
  const missing = input.scenes.filter((scene) => !input.hits.has(scene.docId)).length;
  if (missing > 0) {
    return `“${DETERMINISTIC_CHECK_LABELS[id]}” not evaluated: mention counts are unavailable for ${missing} scanned document(s)`;
  }
  return undefined;
}

/** A term the manuscript uses but the codex never defines. */
export function checkTermUsedNotDefined(input: CheckInput): CheckOutput {
  const skipped = countsUnavailable(input, 'term.used-not-defined');
  if (skipped !== undefined) return { drafts: [], notes: [skipped] };
  const drafts: DraftFinding[] = [];
  for (const entry of termEntries(input)) {
    if (isDefined(entry)) continue;
    if ((totalHits(input, entry.id) ?? 0) === 0) continue;
    drafts.push({
      checkId: 'term.used-not-defined',
      type: 'used-not-defined',
      severity: 'warning',
      factGroup: groupKey(entry.id, 'term:undefined'),
      evidence: [],
      ...stated({
        id: 'coherence.term.usedNotDefined',
        message: '"{term}" is used in the scanned manuscript but has no definition',
        values: { term: labelOf(entry) },
      }),
      expected: 'write a definition for the term in its codex entry',
    });
  }
  return { drafts, notes: [] };
}

/** A defined term the manuscript never uses. */
export function checkTermDefinedNotUsed(input: CheckInput): CheckOutput {
  const skipped = countsUnavailable(input, 'term.defined-not-used');
  if (skipped !== undefined) return { drafts: [], notes: [skipped] };
  const drafts: DraftFinding[] = [];
  for (const entry of termEntries(input)) {
    if (!isDefined(entry)) continue;
    if ((totalHits(input, entry.id) ?? 0) > 0) continue;
    drafts.push({
      checkId: 'term.defined-not-used',
      type: 'defined-not-used',
      severity: 'info',
      factGroup: groupKey(entry.id, 'term:unused'),
      evidence: [],
      ...stated({
        id: 'coherence.term.definedNotUsed',
        message: '"{term}" is defined but never used in the scanned manuscript',
        values: { term: labelOf(entry) },
      }),
      expected: 'use the term in the manuscript, or remove its codex entry',
    });
  }
  return { drafts, notes: [] };
}

/** Two defined term entries that answer to the same spelling (name or alias, case-insensitive). */
export function checkTermDefinedTwice(input: CheckInput): CheckOutput {
  const entries = termEntries(input).filter(isDefined);
  const maps = entries.map((entry) => {
    const map = new Map<string, string>();
    for (const term of termsOf(entry)) {
      const key = term.toLowerCase();
      if (!map.has(key)) map.set(key, term);
    }
    return map;
  });
  const drafts: DraftFinding[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    for (let j = i + 1; j < entries.length; j += 1) {
      const a = entries[i];
      const b = entries[j];
      const termsA = maps[i];
      const termsB = maps[j];
      if (a === undefined || b === undefined || termsA === undefined || termsB === undefined) continue;
      for (const [key, surface] of termsA) {
        if (!termsB.has(key)) continue;
        drafts.push({
          checkId: 'term.defined-twice',
          type: 'defined-twice',
          severity: 'warning',
          factGroup: groupKey(pairKey(a.id, b.id), `term:${key}`),
          evidence: [],
          ...stated({
            id: 'coherence.term.definedTwice',
            message: '"{firstTerm}" and "{secondTerm}" both define "{term}"',
            values: { firstTerm: labelOf(a), secondTerm: labelOf(b), term: surface },
          }),
          expected: 'one term entry defines each term',
        });
      }
    }
  }
  return { drafts, notes: [] };
}

interface Occurrence {
  /** Offsets in the canonical text. */
  readonly start: number;
  readonly end: number;
  /** The starting offset in the body itself, for evidence. */
  readonly bodyOffset: number;
  /** The text as the body writes it, in canonical form. */
  readonly surface: string;
  /** The declared spelling it matched, ignoring case. */
  readonly declared: string;
  readonly priority: number;
}

/** Start offsets of `needle` in `haystack`, overlapping occurrences included (codex.md §4). */
function startsOf(haystack: string, needle: string): number[] {
  const starts: number[] = [];
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + 1)) starts.push(at);
  return starts;
}

/**
 * Maps an index in the canonical text back to its character in the raw body. The same rule as codex.md §4's mention scan:
 * NFC may compose a base letter and its combining marks into one code unit, so raw and canonical indices differ only there.
 */
function rawIndexOf(text: string, canon: string): (index: number) => number {
  if (canon.length === text.length) return (index) => index;
  const starts: number[] = [];
  for (const cluster of text.matchAll(/\P{M}\p{M}*|\p{M}+/gu)) {
    const rawStart = cluster.index ?? 0;
    const pieceLength = canonical(cluster[0]).length;
    for (let unit = 0; unit < pieceLength; unit += 1) starts.push(rawStart);
  }
  return (index) => (index < starts.length ? (starts[index] ?? text.length) : text.length);
}

/**
 * Surviving occurrences of the declared spellings in one body, on the codex's own canonical form (NFC and folded
 * apostrophes, case-folded) so a match agrees with the mention scan, with codex.md §4's boundary, exclusion and
 * leftmost-longest rules.
 */
function occurrencesIn(body: string, phrases: readonly { readonly text: string; readonly priority: number }[], exclude: readonly string[]): Occurrence[] {
  const canon = canonical(body);
  const folded = caseFold(canon);
  const toBody = rawIndexOf(body, canon);
  const rejected: Array<readonly [number, number]> = [];
  for (const raw of exclude) {
    const needle = caseFold(canonical(raw).trim());
    if (needle === '') continue;
    const latin = isLatinTerm(needle);
    for (const start of startsOf(folded, needle)) {
      const end = start + needle.length;
      if (latin && !atWordBoundary(folded, start, end)) continue;
      rejected.push([start, end]);
    }
  }
  const found: Occurrence[] = [];
  for (const phrase of phrases) {
    const declared = phrase.text.trim();
    const needle = caseFold(canonical(declared));
    if (needle === '') continue;
    const latin = isLatinTerm(needle);
    for (const start of startsOf(folded, needle)) {
      const end = start + needle.length;
      if (latin && !atWordBoundary(folded, start, end)) continue;
      if (rejected.some(([from, to]) => from <= start && end <= to)) continue;
      found.push({ start, end, bodyOffset: toBody(start), surface: canon.slice(start, end), declared, priority: phrase.priority });
    }
  }
  found.sort((a, b) => a.start - b.start || b.end - a.end || a.priority - b.priority);
  const accepted: Occurrence[] = [];
  let frontier = 0;
  for (const hit of found) {
    if (hit.start < frontier) continue;
    frontier = hit.end;
    accepted.push(hit);
  }
  return accepted;
}

/** The passage around an occurrence as evidence: a verbatim slice of the body, at most the quote limit. */
function aroundEvidence(scene: Pick<ScannedScene, 'docId' | 'body'>, offset: number): Evidence {
  const body = scene.body;
  const limit = EVIDENCE_QUOTE_LIMIT;
  let from = Math.max(0, offset - 60);
  let to = Math.min(body.length, from + limit);
  if (to - from < limit) from = Math.max(0, to - limit);
  if (from > 0 && isLowSurrogate(body.charCodeAt(from))) from += 1;
  if (to > 0 && to < body.length && isHighSurrogate(body.charCodeAt(to - 1))) to -= 1;
  const quote = body.slice(from, to);
  return { docId: scene.docId, quote, from, to: from + quote.length };
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

/** The manuscript writes a term in a capitalisation the codex does not declare. */
export function checkTermCapitalisation(input: CheckInput): CheckOutput {
  const drafts: DraftFinding[] = [];
  for (const entry of termEntries(input)) {
    if (entry.caseSensitive === true) continue;
    const declared = termsOf(entry);
    if (declared.length === 0) continue;
    const declaredForms = declared.map((term) => canonical(term));
    const phrases = [{ text: entry.name, priority: 0 }, ...entry.aliases.map((alias) => ({ text: alias, priority: 1 }))];
    const exclude = entry.exclude ?? [];
    for (const scene of input.scenes) {
      const variant = occurrencesIn(scene.body, phrases, exclude).find((hit) => !declaredForms.includes(hit.surface));
      if (variant === undefined) continue;
      drafts.push({
        checkId: 'term.capitalisation',
        type: 'inconsistent-capitalisation',
        severity: 'warning',
        factGroup: groupKey(entry.id, 'term:capitalisation'),
        evidence: [aroundEvidence(scene, variant.bodyOffset)],
        ...stated({
          id: 'coherence.term.capitalisation',
          message: '"{term}" is written "{found}" in "{sceneTitle}", not "{declared}"',
          values: { term: labelOf(entry), found: variant.surface, sceneTitle: scene.title, declared: variant.declared },
        }),
        expected: 'write the term as its codex entry spells it',
      });
      break;
    }
  }
  return { drafts, notes: [] };
}

/** The manuscript uses a term before the source the codex declares as its definition. */
export function checkTermUsedBeforeDefinition(input: CheckInput): CheckOutput {
  const drafts: DraftFinding[] = [];
  const sceneById = new Map(input.scenes.map((scene) => [scene.docId, scene] as const));
  let unsourced = 0;
  for (const entry of termEntries(input)) {
    if (!isDefined(entry)) continue;
    let definition: { readonly scene: ScannedScene; readonly offset: number } | undefined;
    for (const source of entry.sources ?? []) {
      const scene = sceneById.get(source.docId);
      if (scene === undefined) continue;
      const offset = typeof source.from === 'number' ? source.from : 0;
      if (
        definition === undefined ||
        scene.binderIndex < definition.scene.binderIndex ||
        (scene.binderIndex === definition.scene.binderIndex && offset < definition.offset)
      ) {
        definition = { scene, offset };
      }
    }
    if (definition === undefined) {
      unsourced += 1;
      continue;
    }
    const compiled = compileCodex([entry]);
    let used: { readonly scene: ScannedScene; readonly offset: number } | undefined;
    for (const scene of input.scenes) {
      const offset = scanMentions(scene.body, compiled).firstOffsets.get(entry.id);
      if (offset === undefined) continue;
      used = { scene, offset };
      break;
    }
    if (used === undefined) continue;
    const before =
      used.scene.binderIndex < definition.scene.binderIndex ||
      (used.scene.binderIndex === definition.scene.binderIndex && used.offset < definition.offset);
    if (!before) continue;
    drafts.push({
      checkId: 'term.used-before-definition',
      type: 'used-before-definition',
      severity: 'warning',
      factGroup: groupKey(entry.id, 'term:before-definition'),
      evidence: [aroundEvidence(used.scene, used.offset)],
      ...stated({
        id: 'coherence.term.usedBeforeDefinition',
        message: '"{term}" is used in "{useTitle}" before its definition in "{definitionTitle}"',
        values: { term: labelOf(entry), useTitle: used.scene.title, definitionTitle: definition.scene.title },
      }),
      expected: `define "${labelOf(entry)}" in "${used.scene.title}" or earlier`,
    });
  }
  const notes = unsourced > 0 ? [`${unsourced} defined term(s) declare no definition source in the scanned document(s); not compared`] : [];
  return { drafts, notes };
}
