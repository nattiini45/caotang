// i18n: package-refs
/**
 * Defined-term checks — [coherence.md §5.1](../../../../docs/architecture/coherence.md): `term.used-not-defined`,
 * `term.defined-not-used`, `term.defined-twice`, `term.capitalisation` and `term.used-before-definition`.
 *
 * A defined term is a codex entry of type `term`; its definition is the entry's `definition` detail field (halls.md §4.3).
 * The checks read only what the writer declared: the entry and its aliases, the mention counts, and, for where a term
 * is defined, the entry's declared `sources`. Nothing is inferred from the prose.
 */

import { canonical, caseFold, compileCodex, cueTermsOf, scanMentions } from '@caotang/codex';
import type { CodexEntry } from '@caotang/store';

import type { DeterministicCheckId, Evidence } from '../model.js';
import { DETERMINISTIC_CHECK_LABELS, EVIDENCE_QUOTE_LIMIT } from '../model.js';
import { resolveDefinitionOffset } from '../term-sources.js';
import type { ScannedScene } from '../scope.js';
import { groupKey, labelOf, pairKey, stated, termsOf, type CheckInput, type CheckOutput, type DraftFinding, type UnresolvedPosition } from './common.js';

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

/**
 * A term the manuscript uses but the codex never defines. One positive hit in a document whose counts are available
 * proves the use, so a different document without counts cannot invalidate the warning; partial coverage is noted.
 */
export function checkTermUsedNotDefined(input: CheckInput): CheckOutput {
  const label = `“${DETERMINISTIC_CHECK_LABELS['term.used-not-defined']}”`;
  if (input.scenes.length === 0) return { drafts: [], notes: [`${label} not evaluated: no scanned documents`] };
  const available = input.scenes.filter((scene) => input.hits.has(scene.docId));
  if (available.length === 0) {
    return { drafts: [], notes: [`${label} not evaluated: mention counts are unavailable for ${input.scenes.length} scanned document(s)`] };
  }
  const drafts: DraftFinding[] = [];
  for (const entry of termEntries(input)) {
    if (isDefined(entry)) continue;
    const used = available.some((scene) => (input.hits.get(scene.docId)?.get(entry.id) ?? 0) > 0);
    if (!used) continue;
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
  const missing = input.scenes.length - available.length;
  const notes =
    missing > 0
      ? [`${label} checked ${available.length} of ${input.scenes.length} scanned document(s): ${missing} have no mention counts, so a term used only there is not reported`]
      : [];
  return { drafts, notes };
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
      const key = caseFold(canonical(term).trim());
      if (key !== '' && !map.has(key)) map.set(key, term);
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

/**
 * The manuscript writes a term in a capitalisation the codex does not declare. Only spans the full codex scan awards to
 * this entry are judged, with the cue terms the mention scan reads, so a longer term of another entry that owns the
 * span is never told to change its spelling.
 */
export function checkTermCapitalisation(input: CheckInput): CheckOutput {
  const entries = termEntries(input).filter((entry) => entry.caseSensitive !== true);
  if (entries.length === 0) return { drafts: [], notes: [] };
  const byId = new Map(entries.map((entry) => [entry.id, entry] as const));
  const declaredById = new Map(entries.map((entry) => [entry.id, termsOf(entry)] as const));
  const formsById = new Map(entries.map((entry) => [entry.id, new Set(termsOf(entry).map((term) => canonical(term)))] as const));
  const compiled = compileCodex(input.entries);
  const variants = new Map<
    string,
    Map<string, { readonly scene: ScannedScene; readonly surface: string; readonly bodyOffset: number }>
  >();
  const scenes = input.scopeDocIds === undefined ? input.scenes : input.scenes.filter((scene) => input.scopeDocIds?.has(scene.docId) === true);
  for (const scene of scenes) {
    const cues = cueTermsOf(scene.kind, scene.body, input.entries);
    for (const match of scanMentions(scene.body, compiled, cues).matches) {
      const entry = byId.get(match.entryId);
      if (entry === undefined) continue;
      const byScene = variants.get(entry.id) ?? new Map<string, { readonly scene: ScannedScene; readonly surface: string; readonly bodyOffset: number }>();
      if (byScene.has(scene.docId)) continue;
      if (formsById.get(entry.id)?.has(match.surface) === true) continue;
      byScene.set(scene.docId, { scene, surface: match.surface, bodyOffset: match.start });
      variants.set(entry.id, byScene);
    }
  }
  const drafts: DraftFinding[] = [];
  for (const entry of entries) {
    const byScene = variants.get(entry.id);
    if (byScene === undefined) continue;
    for (const scene of scenes) {
      const variant = byScene.get(scene.docId);
      if (variant === undefined) continue;
      const folded = caseFold(canonical(variant.surface));
      const declared = (declaredById.get(entry.id) ?? []).find((term) => caseFold(canonical(term)) === folded) ?? labelOf(entry);
      drafts.push({
        checkId: 'term.capitalisation',
        type: 'inconsistent-capitalisation',
        severity: 'warning',
        factGroup: groupKey(entry.id, 'term:capitalisation'),
        evidence: [aroundEvidence(variant.scene, variant.bodyOffset)],
        ...stated({
          id: 'coherence.term.capitalisation',
          message: '"{term}" is written "{found}" in "{sceneTitle}", not "{declared}"',
          values: { term: labelOf(entry), found: variant.surface, sceneTitle: variant.scene.title, declared },
        }),
        expected: 'write the term as its codex entry spells it',
      });
    }
  }
  return { drafts, notes: [] };
}

/** The manuscript uses a term before the source the codex declares as its definition. */
export function checkTermUsedBeforeDefinition(input: CheckInput): CheckOutput {
  const drafts: DraftFinding[] = [];
  const sceneById = new Map(input.scenes.map((scene) => [scene.docId, scene] as const));
  const compiled = compileCodex(input.entries);
  const firstByScene = new Map<string, ReadonlyMap<string, number>>();
  const firstOffsetsOf = (scene: ScannedScene): ReadonlyMap<string, number> => {
    let held = firstByScene.get(scene.docId);
    if (held === undefined) {
      const cues = cueTermsOf(scene.kind, scene.body, input.entries);
      held = scanMentions(scene.body, compiled, cues).firstOffsets;
      firstByScene.set(scene.docId, held);
    }
    return held;
  };
  const verifiedSites = input.termDefinitionSites;
  const inconclusive: string[] = [];
  const unresolved: UnresolvedPosition[] = [];
  let unsourced = 0;
  for (const entry of termEntries(input)) {
    if (!isDefined(entry)) continue;
    const sources = entry.sources ?? [];
    const entrySites = verifiedSites?.get(entry.id);
    let earliest: ScannedScene | undefined;
    let offsets: Array<number | undefined> = [];
    for (let index = 0; index < sources.length; index += 1) {
      const source = sources[index];
      if (source === undefined) continue;
      const scene = sceneById.get(source.docId);
      if (scene === undefined) continue;
      const site = entrySites?.[index];
      const offset =
        entrySites === undefined
          ? resolveDefinitionOffset(scene.body, source)
          : site?.docId === source.docId
            ? site.offset
            : undefined;
      if (earliest === undefined || scene.binderIndex < earliest.binderIndex) {
        earliest = scene;
        offsets = [offset];
      } else if (scene.binderIndex === earliest.binderIndex) {
        offsets.push(offset);
      }
    }
    if (earliest === undefined) {
      unsourced += 1;
      // No declared source was readable; only then is a term's ordering comparison inconclusive.
      if (sources.length > 0) inconclusive.push(entry.id);
      continue;
    }
    const verifiedOffsets = offsets.filter((offset): offset is number => offset !== undefined);
    // The earliest source document decides; if any site in it is unresolved it could be earlier than a verified one.
    const definition: { readonly scene: ScannedScene; readonly offset: number | undefined } = {
      scene: earliest,
      offset: verifiedOffsets.length === offsets.length ? Math.min(...verifiedOffsets) : undefined,
    };
    let used: { readonly scene: ScannedScene; readonly offset: number } | undefined;
    for (const scene of input.scenes) {
      const offset = firstOffsetsOf(scene).get(entry.id);
      if (offset === undefined) continue;
      used = { scene, offset };
      break;
    }
    if (used === undefined) continue;
    const sameScene = used.scene.binderIndex === definition.scene.binderIndex;
    if (sameScene && definition.offset === undefined) {
      unresolved.push({ entryId: entry.id, docId: definition.scene.docId });
      continue;
    }
    const before =
      used.scene.binderIndex < definition.scene.binderIndex ||
      (sameScene && definition.offset !== undefined && used.offset < definition.offset);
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
  const notes: string[] = [];
  if (unsourced > 0) notes.push(`${unsourced} defined term(s) declare no definition source in the scanned document(s); not compared`);
  if (unresolved.length > 0) {
    notes.push(`${unresolved.length} defined term(s) have no verified definition position in the scene that uses them; the order within that scene is not compared`);
  }
  return {
    drafts,
    notes,
    ...(inconclusive.length === 0 ? {} : { inconclusiveEntryIds: inconclusive }),
    ...(unresolved.length === 0 ? {} : { unresolvedPositions: unresolved }),
  };
}
