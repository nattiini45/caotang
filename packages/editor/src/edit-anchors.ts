// The ambient `diff-match-patch` types travel with the module that imports it, so a program that
// reaches this file through a workspace import gets them without listing the editor's private d.ts;
// a `declare module` file cannot be imported, so the lint rule's `import` alternative does not apply.
// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference path="./ambient.d.ts" />

/**
 * [edit-anchors.md] §3 — the resolution ladder, at apply time: where in the body as it stands now
 * does the text a plan card captured live? Five steps, first match wins; step 5 is an outcome
 * (`unresolvable`, with candidates and `revisionDrift`), never a guess. Engine-agnostic (§5): it
 * runs on the body string only.
 *
 * - **The edit budget is enforced here.** `diff-match-patch@1.0.5`'s `match_main(text, pattern,
 *   loc)` has no edit-distance parameter; it stops on a coupled score
 *   (`errors / len + proximity / Match_Distance <= Match_Threshold`). So the locator is configured
 *   to `Match_Threshold: 1` and `Match_Distance: NEAR_OFFSET_WINDOW` (it proposes anything in the
 *   ±2000 window) and §3's `max(2, ⌈len/10⌉)` is applied with `distance()`.
 * - **The library's constructor reads no arguments**: its knobs are fields assigned after
 *   construction, so an options object would be a silent no-op ({@link LOCATOR_CONFIGURATION}).
 * - **Lazy and synchronous at once.** §4 wants the library lazy-loaded and §3's signature is
 *   synchronous, so the locator is bound by {@link preloadAnchorLibraries} (or injected by
 *   {@link bindAnchorLibraries}) and `resolveAnchor` reads whatever is bound. A ladder that needs
 *   step 3 with nothing bound refuses and says so, rather than silently skipping a rung.
 */
import { distance } from 'fastest-levenshtein';
import { loadDmp } from './load-dmp.js';

import type { TextAnchor } from './seam.js';

/** §7 A2's frozen defaults, named once so a test asserts them against the spec. */
export const NEAR_OFFSET_WINDOW = 2000;
export const CONTEXT_MATCH_FLOOR = 0.8;
export const FUZZY_SIMILARITY_FLOOR = 0.85;
export const MAX_CANDIDATES = 3;
/** §2: "`exact` ≤ 2000 chars (plan-card previewable)". */
export const MAX_EXACT_CHARS = 2000;
/** §2's context bounds, and the reason {@link TextAnchor.prefix}/`suffix` are ≤ 32. */
export const CONTEXT_CHARS = 32;

/**
 * `diff-match-patch@1.0.5`'s `Match_MaxBits`, which `match_bitap_` enforces by throwing. It equals
 * §2's `CONTEXT_CHARS`, but `TextAnchor` bounds nothing (a plan card's anchor can be edited), so
 * {@link fuzzyLocate} declines a longer context instead of letting the library throw mid-turn.
 */
export const MATCH_MAX_BITS = 32;

/** §3's `method` union, verbatim — one row per rung that can succeed. */
export type AnchorMethod = 'exact' | 'near-offset' | 'context-fuzzy' | 'unique-global';

export interface AnchorRange {
  from: number;
  to: number;
}

/** §3's `candidates` element: offsets plus the similarity that ranked it. */
export interface AnchorCandidate extends AnchorRange {
  similarity: number;
}

/**
 * §3's `AnchorResolution`, with `revisionDrift` on the `unresolvable` branch too: step 5's
 * ask-back carries it, though the spec's type block omits it.
 */
export type AnchorResolution =
  | {
      readonly status: 'ok';
      readonly range: AnchorRange;
      readonly method: AnchorMethod;
      readonly revisionDrift: number;
    }
  | {
      readonly status: 'unresolvable';
      readonly reason: string;
      readonly candidates: readonly AnchorCandidate[];
      readonly revisionDrift: number;
    };

/**
 * §3's Bitap-class locate: `match_main`, narrowed to the three parameters it accepts. A type, so
 * the ladder has no `import` of the library and a test can inject a locator that counts calls.
 */
export type BitapLocator = (text: string, pattern: string, loc: number) => number;

/**
 * The two fields the ladder sets on the engine, as data the test asserts on the built instance.
 * `Match_Threshold: 1` means proximity alone never rejects: the reachable window is
 * `threshold × distance` = 2000, §3's ±2000.
 */
export const LOCATOR_CONFIGURATION = {
  Match_Threshold: 1,
  Match_Distance: NEAR_OFFSET_WINDOW,
} as const;

let boundLocator: BitapLocator | undefined;
let pendingLoad: Promise<BitapLocator> | undefined;

/**
 * Bind the fuzzy locator, or release it with no argument (the module's boot state), so a test that
 * bound one cannot leave it bound for the next.
 */
export const bindAnchorLibraries = (locator?: BitapLocator): void => {
  boundLocator = locator;
  pendingLoad = undefined;
};

/** Whether a locator is bound. `false` means steps 3 and 4 cannot run and will say so. */
export const anchorLibrariesLoaded = (): boolean => boundLocator !== undefined;

/** The bound locator, or `undefined`. For tests that assert *which* one ran. */
export const boundAnchorLocator = (): BitapLocator | undefined => boundLocator;

/**
 * §4's lazy load, shared with the prose-diff renderer through `load-dmp.ts`. Concurrent callers
 * share one import, and a failure clears it so the next call retries.
 */
export const preloadAnchorLibraries = async (): Promise<BitapLocator> => {
  if (boundLocator !== undefined) return boundLocator;
  pendingLoad ??= loadDmp()
    .then((ctor) => {
      const engine = new ctor();
      // Assigned, not passed: this is what makes §3's ±2000 window real.
      engine.Match_Threshold = LOCATOR_CONFIGURATION.Match_Threshold;
      engine.Match_Distance = LOCATOR_CONFIGURATION.Match_Distance;
      boundLocator = (text: string, pattern: string, loc: number): number =>
        engine.match_main(text, pattern, loc);
      return boundLocator;
    })
    .catch((thrown: unknown) => {
      pendingLoad = undefined;
      throw thrown;
    });
  return pendingLoad;
};

/**
 * Normalized similarity (§3 step 3's `≥ 0.85`), by the longer string's length, so it is symmetric
 * and means the same for a short target and a long one. Two empty strings are identical (`1`).
 */
export const similarity = (left: string, right: string): number => {
  if (left === right) return 1;
  const longest = Math.max(left.length, right.length);
  if (longest === 0) return 1;
  return 1 - distance(left, right) / longest;
};

/**
 * The normalization both folds apply: lower-case, `ς` → `σ` and `ſ` → `s` (the repo's matching
 * fold's replacements; Final_Sigma is contextual, which a per-character fold cannot see). Not
 * length-preserving (İ lower-cases to two units); `foldWithMap` keeps offsets exact anyway. The
 * search and the context check must share it, or the check refuses what the search found.
 */
const foldUnit = (character: string): string =>
  character.toLowerCase().replace(/ς/g, 'σ').replace(/ſ/g, 's');

/**
 * §3's context check on one side: ≥ 80 % of the characters match at corresponding positions,
 * case-insensitive, an empty side skipped. Right-aligned, because a prefix's last character is the
 * one before `from`; the denominator is the characters available to compare. It folds per UTF-16
 * unit while the search folds per code point, so two spellings of a cased astral letter still do
 * not meet here: closed for the BMP, open for the astral planes.
 */
const contextSidePasses = (expected: string, available: string): boolean => {
  if (expected.length === 0 || available.length === 0) return true;
  const skipped = expected.length - available.length;
  let matched = 0;
  let compared = 0;
  for (let i = Math.max(0, skipped); i < expected.length; i += 1) {
    compared += 1;
    if (foldUnit(expected.charAt(i)) === foldUnit(available.charAt(i - skipped))) matched += 1;
  }
  return compared > 0 && matched / compared >= CONTEXT_MATCH_FLOOR;
};

/** §3's context check over a candidate range (methods 2–4); each side is skipped when empty. */
export const contextMatches = (anchor: TextAnchor, body: string, range: AnchorRange): boolean => {
  const prefixFrom = Math.max(0, range.from - anchor.prefix.length);
  const prefix = contextSidePasses(anchor.prefix, body.slice(prefixFrom, range.from));
  if (!prefix) return false;
  const suffixTo = Math.min(body.length, range.to + anchor.suffix.length);
  const suffix = contextSidePasses(anchor.suffix, body.slice(range.to, suffixTo));
  return suffix;
};

/**
 * A string's fold, one code point at a time, with the map back to the source: an index into the
 * fold is not an index into the source once a code point folds to several units.
 */
interface FoldedText {
  /** The lower-cased text. */
  readonly folded: string;
  /** The source code point each unit of `folded` came from. */
  readonly origin: number[];
  /** Each source code point's offset, plus the string's length at the end. */
  readonly sourceStart: number[];
}

const foldWithMap = (source: string): FoldedText => {
  let folded = '';
  const origin: number[] = [];
  const sourceStart: number[] = [];
  let offset = 0;
  let index = 0;
  for (const character of source) {
    const lowered = foldUnit(character);
    sourceStart.push(offset);
    for (let unit = 0; unit < lowered.length; unit += 1) {
      folded += lowered[unit]!;
      origin.push(index);
    }
    offset += character.length;
    index += 1;
  }
  sourceStart.push(offset);
  return { folded, origin, sourceStart };
};

/**
 * Every case-insensitive occurrence of `needle` whose start lies in `[start, end]`, as ranges of
 * the body's own source characters (translated back through the fold's map).
 */
const findOccurrences = (body: string, needle: string, start: number, end: number): AnchorRange[] => {
  if (needle.length === 0) return [];
  const from = Math.max(0, start);
  const to = Math.min(body.length, end);
  if (to < from) return [];
  const { folded, origin, sourceStart } = foldWithMap(body.slice(from, to));
  const wanted = foldWithMap(needle).folded;
  if (wanted.length === 0) return [];
  const found: AnchorRange[] = [];
  let at = folded.indexOf(wanted);
  while (at !== -1) {
    const first = origin[at]!;
    const last = origin[at + wanted.length - 1]!;
    found.push({ from: from + sourceStart[first]!, to: from + sourceStart[last + 1]! });
    at = folded.indexOf(wanted, at + 1);
  }
  return found;
};

const sameRange = (left: AnchorRange, right: AnchorRange): boolean =>
  left.from === right.from && left.to === right.to;

/** §3 step 5's `"candidates (up to 3, offsets + similarity)"` — ranked, deduped, capped. */
const rankCandidates = (candidates: readonly AnchorCandidate[]): AnchorCandidate[] => {
  const unique = new Map<string, AnchorCandidate>();
  for (const candidate of candidates) {
    const key = `${candidate.from}:${candidate.to}`;
    const seen = unique.get(key);
    if (seen === undefined || candidate.similarity > seen.similarity) {
      unique.set(key, candidate);
    }
  }
  return [...unique.values()]
    .sort((left, right) =>
      right.similarity === left.similarity ? left.from - right.from : right.similarity - left.similarity,
    )
    .slice(0, MAX_CANDIDATES);
};

const candidateFor = (body: string, range: AnchorRange, anchor: TextAnchor): AnchorCandidate => ({
  from: range.from,
  to: range.to,
  similarity: similarity(body.slice(range.from, range.to), anchor.exact),
});

/** §3 step 3's budget: `"max edit distance ⌈len/10⌉, floor 2"`. */
export const editBudget = (patternLength: number): number =>
  Math.max(2, Math.ceil(patternLength / 10));

interface FuzzyOutcome {
  readonly range: AnchorRange | undefined;
  readonly similarity: number;
}

/**
 * §3 step 3, the only rung that consults the library. Both context sides must be present (with
 * one empty, the target's edge has no evidence, and steps 2 and 4 serve the anchor instead); the
 * located window and the edit budget are checked here, not left to the library.
 */
const fuzzyLocate = (
  anchor: TextAnchor,
  body: string,
  locator: BitapLocator,
): FuzzyOutcome => {
  const missed: FuzzyOutcome = { range: undefined, similarity: 0 };
  if (anchor.prefix.length === 0 || anchor.suffix.length === 0) return missed;

  const locate = (pattern: string, near: number): number | undefined => {
    if (pattern.length > MATCH_MAX_BITS) return undefined;
    // `loc` is the expected position: the library scans both directions from it, so this is a
    // ±2000 window; the window's lower edge would reach only forwards.
    const found = locator(body, pattern, Math.max(0, near));
    if (found < 0) return undefined;
    if (Math.abs(found - near) > NEAR_OFFSET_WINDOW) return undefined;
    const actual = body.slice(found, found + pattern.length);
    if (actual.length !== pattern.length) return undefined;
    if (distance(actual, pattern) > editBudget(pattern.length)) return undefined;
    return found;
  };

  const prefixAt = locate(anchor.prefix, anchor.from);
  if (prefixAt === undefined) return missed;
  // §2's `from` addresses the target, which starts after the prefix.
  const bodyStart = prefixAt + anchor.prefix.length;
  const suffixAt = locate(anchor.suffix, bodyStart);
  if (suffixAt === undefined || suffixAt < bodyStart) return missed;

  const between = body.slice(bodyStart, suffixAt);
  const score = similarity(between, anchor.exact);
  if (score < FUZZY_SIMILARITY_FLOOR) return { range: undefined, similarity: score };
  return { range: { from: bodyStart, to: suffixAt }, similarity: score };
};

/**
 * §3's ladder, first match wins. `applyRevision` is the value step 5's `revisionDrift` needs and
 * §3's signature cannot carry. Steps 1 and 2 never read the bound locator (§4's lazy boundary).
 */
export const resolveAnchor = (
  anchor: TextAnchor,
  body: string,
  applyRevision: number,
): AnchorResolution => {
  const revisionDrift = applyRevision - anchor.capturedRevision;
  const ok = (range: AnchorRange, method: AnchorMethod): AnchorResolution => ({
    status: 'ok',
    range,
    method,
    revisionDrift,
  });
  const refuse = (reason: string, candidates: readonly AnchorCandidate[] = []): AnchorResolution => ({
    status: 'unresolvable',
    reason,
    candidates: rankCandidates(candidates),
    revisionDrift,
  });

  if (anchor.exact.length === 0) {
    return refuse(
      'the anchor carries no `exact` text, so there is nothing to locate. Nothing was written.',
    );
  }
  if (anchor.exact.length > MAX_EXACT_CHARS) {
    return refuse(
      `the anchor carries ${anchor.exact.length} characters of \`exact\` and edit-anchors §2 bounds that field at ${MAX_EXACT_CHARS}, so this anchor could not have been captured from a legal plan card. Re-select the range and apply again; a longer target must be split into multiple anchored steps.`,
    );
  }

  // Step 1 — exact. Bounds are checked because `slice` clamps.
  const inBounds =
    anchor.from >= 0 && anchor.to > anchor.from && anchor.to <= body.length;
  if (inBounds && body.slice(anchor.from, anchor.to) === anchor.exact) {
    return ok({ from: anchor.from, to: anchor.to }, 'exact');
  }

  const windowStart = Math.max(0, anchor.from - NEAR_OFFSET_WINDOW);
  const windowEnd = Math.min(body.length, anchor.from + NEAR_OFFSET_WINDOW);
  const inWindow = findOccurrences(body, anchor.exact, windowStart, windowEnd);
  const global = findOccurrences(body, anchor.exact, 0, body.length);

  // Step 2 — near-offset: exactly one hit, then the context check.
  if (inWindow.length === 1) {
    const only = inWindow[0]!;
    if (contextMatches(anchor, body, only)) return ok(only, 'near-offset');
  }

  // Step 3 — context-fuzzy.
  const locator = boundLocator;
  const fuzzy: FuzzyOutcome =
    locator === undefined
      ? { range: undefined, similarity: 0 }
      : fuzzyLocate(anchor, body, locator);
  if (fuzzy.range !== undefined) {
    const passing: AnchorRange[] = [fuzzy.range, ...inWindow];
    const distinct = passing.filter(
      (range, at) => passing.findIndex((other) => sameRange(other, range)) === at,
    );
    // `"unique pass"`: one candidate range that clears the similarity floor.
    if (distinct.length === 1) return ok(distinct[0]!, 'context-fuzzy');
  }

  // Step 5's pool, built before step 4 because its refusal hands the pool to the ask-back.
  const pool: AnchorCandidate[] = [
    ...global.map((range) => candidateFor(body, range, anchor)),
    ...inWindow.map((range) => candidateFor(body, range, anchor)),
  ];
  if (fuzzy.range !== undefined) {
    pool.push({ from: fuzzy.range.from, to: fuzzy.range.to, similarity: fuzzy.similarity });
  }

  // Step 4 — unique-global, only with the library bound: otherwise an `ok` here would hide the
  // skipped fuzzy rung from the caller.
  if (locator !== undefined && global.length === 1) {
    const only = global[0]!;
    if (contextMatches(anchor, body, only)) return ok(only, 'unique-global');
  }

  // Step 5 — exhaustion: name the drift and rank up to three candidates.
  let reason: string;
  if (global.length === 0) {
    reason =
      fuzzy.similarity > 0 && fuzzy.similarity < FUZZY_SIMILARITY_FLOOR
        ? `the anchored text changed since the plan was captured: the nearest context match scores ${fuzzy.similarity.toFixed(3)} against the required ${FUZZY_SIMILARITY_FLOOR}, and the anchored text itself no longer appears anywhere in the document.`
        : 'selection text changed since plan: the anchored text no longer appears anywhere in this document. Re-select the range in the editor, or re-read the document with `doc.read` and re-plan the step.';
  } else if (global.length > 1) {
    reason = `the anchored text now appears ${global.length} times in this document and no single occurrence matches the captured context with enough of it (${Math.round(
      CONTEXT_MATCH_FLOOR * 100,
    )}% required). Quoting the span to target it is not possible without choosing one of them, so nothing was written.`;
  } else if (locator === undefined && inWindow.length !== 1) {
    // The one occurrence lies outside step 2's window, and the rung that would check it globally
    // could not run: the reason must not claim the context failed, since nothing asked.
    reason = `the anchored text appears once in this document, but the rung that would have checked its context could not run, so nothing has confirmed that this occurrence is the one the plan meant.`;
  } else {
    reason = `the anchored text appears once, but the context around it no longer matches (${Math.round(
      CONTEXT_MATCH_FLOOR * 100,
    )}% of the captured prefix and suffix required), so this occurrence is probably not the one the plan meant.`;
  }
  if (locator === undefined) {
    reason +=
      ' The fuzzy rung and the unique-global rung could not run because the locator is not loaded, so this answer is two rungs short of the ladder; await `preloadAnchorLibraries()` before resolving to get the full ladder.';
  }
  return refuse(reason, pool);
};
