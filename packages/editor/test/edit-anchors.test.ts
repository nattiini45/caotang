/**
 * [edit-anchors.md] §3 — the resolution ladder, one fixture per rung.
 *
 * The failure mode is a wrong range reported as success, so every resolution is checked for its
 * method, its range, and the body text at that range. Each rung's fixture is built to defeat the
 * others (steps 1, 2 and 4 all find `exact`), and asserts the method it must have taken. §4's lazy
 * boundary is measured with a counting locator (steps 1, 2 and 4 never call it); the fuzzy rung runs
 * against the real `preloadAnchorLibraries()`, with a wrong-locator control.
 */
import { readFileSync } from 'node:fs';

import { afterEach, describe, expect, it } from 'vitest';

import {
  anchorLibrariesLoaded,
  bindAnchorLibraries,
  boundAnchorLocator,
  contextMatches,
  editBudget,
  preloadAnchorLibraries,
  resolveAnchor,
  similarity,
  CONTEXT_CHARS,
  CONTEXT_MATCH_FLOOR,
  FUZZY_SIMILARITY_FLOOR,
  LOCATOR_CONFIGURATION,
  MATCH_MAX_BITS,
  MAX_CANDIDATES,
  MAX_EXACT_CHARS,
  NEAR_OFFSET_WINDOW,
  type AnchorResolution,
  type BitapLocator,
  type TextAnchor,
} from '../src/index.js';

const TICK_REVISION = 7;

/** §2's capture, verbatim, so no test hand-writes context that agrees with its own assertion. */
const capture = (body: string, needle: string, revision = TICK_REVISION): TextAnchor => {
  const from = body.indexOf(needle);
  if (from === -1) throw new Error(`fixture: "${needle}" is not in the body it was captured from`);
  return {
    from,
    to: from + needle.length,
    exact: needle,
    prefix: body.slice(Math.max(0, from - CONTEXT_CHARS), from),
    suffix: body.slice(from + needle.length, from + needle.length + CONTEXT_CHARS),
    capturedRevision: revision,
  };
};

/** `assertOk` in one place, so a refusal in a test that expects success fails by name. */
const expectOk = (resolution: AnchorResolution) => {
  if (resolution.status !== 'ok') {
    throw new Error(`expected an ok resolution, got unresolvable: ${resolution.reason}`);
  }
  return resolution;
};

const expectUnresolvable = (resolution: AnchorResolution) => {
  if (resolution.status !== 'unresolvable') {
    throw new Error(
      `expected unresolvable, got ${resolution.method} at ${resolution.range.from}-${resolution.range.to}`,
    );
  }
  return resolution;
};

/** Filler that cannot contain any of the fixtures' phrases: one repeated letter. */
const filler = (length: number, char = 'x'): string => char.repeat(length);

const PARAGRAPH_BEFORE = 'The harbour master kept the log by hand, and the wind kept the rest. ';
const PARAGRAPH_AFTER =
  ' She counted the boats twice, because the first count was always the hopeful one.';
const SENTENCE = 'The ferry was late, as always.';
/** Two characters of drift: `SENTENCE` no longer occurs anywhere. */
const DRIFTED = 'The ferry ran late, as always.';

/** The diff-match-patch source the loader binds, read to pin what the pin itself does. */
const dmpSource = (): string =>
  readFileSync(new URL('../node_modules/diff-match-patch/index.js', import.meta.url), 'utf8');

const baseBody = (): string => `${PARAGRAPH_BEFORE}${SENTENCE}${PARAGRAPH_AFTER}`;

/**
 * A locator that records every call and reaches no further than the real one, ±{@link NEAR_OFFSET_WINDOW}:
 * a whole-body search would answer step 3 where the real library answers step 4.
 */
const countingLocator = (): { locator: BitapLocator; calls: () => number } => {
  let calls = 0;
  const locator: BitapLocator = (text, pattern, loc) => {
    calls += 1;
    const at = text.indexOf(pattern, Math.max(0, loc - NEAR_OFFSET_WINDOW));
    if (at === -1) return -1;
    return Math.abs(at - loc) <= NEAR_OFFSET_WINDOW ? at : -1;
  };
  return { locator, calls: () => calls };
};

afterEach(() => {
  // The locator is module-level state; a leaked one would make a later "never touched" assertion pass.
  bindAnchorLibraries();
});

describe('edit-anchors §3 — the ladder, one fixture per rung', () => {
  it('step 1 — exact: the offsets still address the anchored text, and only step 1 can say so', () => {
    const body = baseBody();
    const anchor = capture(body, SENTENCE);
    const spy = countingLocator();
    bindAnchorLibraries(spy.locator);

    const resolution = expectOk(resolveAnchor(anchor, body, TICK_REVISION));

    expect(resolution.method).toBe('exact');
    expect(resolution.range).toEqual({ from: anchor.from, to: anchor.to });
    expect(body.slice(resolution.range.from, resolution.range.to)).toBe(anchor.exact);
    expect(resolution.revisionDrift).toBe(0);
    // §4's lazy boundary: the library was never needed for this answer.
    expect(spy.calls()).toBe(0);
  });

  it('step 2 — near-offset: the text moved but is still in the window, and its context still matches', () => {
    const original = baseBody();
    const anchor = capture(original, SENTENCE);
    const inserted = 'A gull settled on the rail and watched them do nothing at all. ';
    const body = `${inserted}${original}`;

    const spy = countingLocator();
    bindAnchorLibraries(spy.locator);
    const resolution = expectOk(resolveAnchor(anchor, body, TICK_REVISION + 2));

    expect(resolution.method).toBe('near-offset');
    expect(resolution.range).toEqual({ from: anchor.from + inserted.length, to: anchor.to + inserted.length });
    // The visible change the row demands: the anchored text is at the returned
    // range, and the offsets the anchor carried no longer address it.
    expect(body.slice(resolution.range.from, resolution.range.to)).toBe(SENTENCE);
    expect(body.slice(anchor.from, anchor.to)).not.toBe(SENTENCE);
    expect(resolution.revisionDrift).toBe(2);
    expect(spy.calls()).toBe(0);
  });

  it('step 3 — context-fuzzy: the anchored text is GONE, so only the context can find it', async () => {
    const original = baseBody();
    const anchor = capture(original, SENTENCE);
    // Steps 2 and 4 both search for `exact` and therefore cannot answer this.
    const drifted = DRIFTED;
    const body = baseBody().replace(SENTENCE, drifted);
    expect(body).not.toContain(SENTENCE);

    await preloadAnchorLibraries();
    const resolution = expectOk(resolveAnchor(anchor, body, TICK_REVISION + 1));

    expect(resolution.method).toBe('context-fuzzy');
    const between = body.slice(
      resolution.range.from,
      resolution.range.to,
    );
    // §3's floor, measured here rather than assumed: the rung passes because the
    // text between the located context sides is ≥ 0.85 similar to `exact`.
    expect(similarity(between, anchor.exact)).toBeGreaterThanOrEqual(FUZZY_SIMILARITY_FLOOR);
    expect(body.slice(resolution.range.from, resolution.range.to)).toContain(between);
    // And the range visibly moved: it addresses the drifted sentence, not the offsets.
    expect(resolution.range.from).toBe(body.indexOf(drifted));
    expect(resolution.range.to).toBe(body.indexOf(drifted) + drifted.length);
  });

  it('step 4 — unique-global: 3000 characters away, past the ±2000 window, still exactly one hit', async () => {
    const original = baseBody();
    const anchor = capture(original, SENTENCE);
    const gap = filler(3000);
    const body = `${gap}${original}`;
    expect(Math.abs(body.indexOf(SENTENCE) - anchor.from)).toBeGreaterThan(NEAR_OFFSET_WINDOW);

    const spy = countingLocator();
    bindAnchorLibraries(spy.locator);
    const resolution = expectOk(resolveAnchor(anchor, body, TICK_REVISION + 5));

    expect(resolution.method).toBe('unique-global');
    expect(resolution.range).toEqual({ from: anchor.from + gap.length, to: anchor.to + gap.length });
    expect(body.slice(resolution.range.from, resolution.range.to)).toBe(SENTENCE);
    // Step 3 tried first and declined, so the "never touched" assertions above are about rungs 1 and 2.
    expect(spy.calls()).toBeGreaterThan(0);
  });

  it('step 5 — unresolvable: two hits, neither with matching context, and ≤ 3 ranked candidates', async () => {
    const original = baseBody();
    const anchor = capture(original, SENTENCE);
    // Stale offsets, and the sentence occurs twice with different surroundings: no rung may guess.
    const decoy = `Nothing of the sort here. ${SENTENCE} The kettle had gone cold.`;
    const body = `A gull settled on the rail. ${original}\n\n${decoy}`;
    await preloadAnchorLibraries();

    const resolution = expectUnresolvable(resolveAnchor(anchor, body, TICK_REVISION + 1));

    expect(resolution.candidates.length).toBeGreaterThan(0);
    expect(resolution.candidates.length).toBeLessThanOrEqual(MAX_CANDIDATES);
    for (const candidate of resolution.candidates) {
      expect(candidate.similarity).toBeGreaterThan(0);
      expect(candidate.to).toBeGreaterThan(candidate.from);
    }
    // Ranked by similarity, which is §3's "candidates (up to 3, offsets + similarity)".
    const scores = resolution.candidates.map((candidate) => candidate.similarity);
    expect([...scores].sort((left, right) => right - left)).toEqual(scores);
    expect(resolution.reason).toMatch(/appears 2 times/);
    expect(resolution.revisionDrift).toBe(1);
  });

  it('step 5 — unresolvable: one hit whose context does not match, refused by the context check', async () => {
    const original = baseBody();
    const anchor = capture(original, SENTENCE);
    // The same sentence, surrounded by different text: a unique hit the context
    // check must refuse, which is the refusing side of §3's 80% rule.
    const body = `Completely unrelated opening. ${SENTENCE} A different closing thought entirely.`;
    await preloadAnchorLibraries();

    const resolution = expectUnresolvable(resolveAnchor(anchor, body, TICK_REVISION));

    expect(resolution.reason).toMatch(/appears once, but the context around it no longer matches/);
    expect(resolution.candidates).toHaveLength(1);
  });

  it('step 5 — the cap is §3’s "up to 3", and a fixture that reaches it is the only thing that says so', async () => {
    // The fixture has to reach the cap: six occurrences of `exact`, none with matching context, so
    // steps 2 and 4 both decline. One is lower-cased: still found (case-insensitive), but scored below
    // the rest, so the ranking is observable.
    await preloadAnchorLibraries();
    const original = baseBody();
    const anchor = capture(original, SENTENCE);
    const decoy = (label: string, sentence: string): string =>
      `Nothing of the sort here, ${label}. ${sentence} The kettle had gone cold.`;
    const body = [
      decoy('one', SENTENCE),
      decoy('two', SENTENCE.toLowerCase()),
      decoy('three', SENTENCE),
      decoy('four', SENTENCE),
      decoy('five', SENTENCE),
      original,
    ].join('\n\n');

    const resolution = expectUnresolvable(resolveAnchor(anchor, body, TICK_REVISION + 1));

    // Counted case-insensitively, as `findOccurrences` sees them; `toHaveLength` is the load-bearing half.
    expect(body.toLowerCase().split(SENTENCE.toLowerCase()).length - 1).toBe(6);
    expect(resolution.candidates).toHaveLength(MAX_CANDIDATES);
    // Still §3's shape: offsets, plus the similarity that ranked them.
    for (const candidate of resolution.candidates) {
      expect(candidate.to).toBeGreaterThan(candidate.from);
      expect(body.slice(candidate.from, candidate.to).toLowerCase()).toBe(
        SENTENCE.toLowerCase(),
      );
    }
    const scores = resolution.candidates.map((candidate) => candidate.similarity);
    expect([...scores].sort((left, right) => right - left)).toEqual(scores);
    // Ranked out, which is what a cap does: the case-variant scores far below the
    // five exact hits, so none of the three survivors may be it.
    expect(scores.every((score) => score === 1)).toBe(true);
  });

  it('§6 fixtures — an empty body, out-of-range offsets and an over-long `exact` all refuse with reasons', async () => {
    await preloadAnchorLibraries();
    const anchor = capture(baseBody(), SENTENCE);

    const empty = expectUnresolvable(resolveAnchor(anchor, '', TICK_REVISION));
    expect(empty.reason).toMatch(/no longer appears anywhere/);
    expect(empty.candidates).toHaveLength(0);

    const beyondEnd = expectUnresolvable(
      resolveAnchor({ ...anchor, from: 9_999, to: 10_050 }, 'a short body', TICK_REVISION),
    );
    expect(beyondEnd.reason).toMatch(/no longer appears anywhere/);

    const overLong = expectUnresolvable(
      resolveAnchor({ ...anchor, exact: 'z'.repeat(MAX_EXACT_CHARS + 1) }, baseBody(), TICK_REVISION),
    );
    expect(overLong.reason).toMatch(new RegExp(`bounds that field at ${MAX_EXACT_CHARS}`));

    const noText = expectUnresolvable(resolveAnchor({ ...anchor, exact: '' }, baseBody(), TICK_REVISION));
    expect(noText.reason).toMatch(/carries no `exact` text/);
  });
});

describe('§3’s context check — 80%, from both sides', () => {
  const base = (): TextAnchor => ({
    from: 10,
    to: 14,
    exact: 'TEXT',
    prefix: '',
    suffix: '',
    capturedRevision: 1,
  });

  it('passes at exactly the floor and refuses just below it', () => {
    const anchor = { ...base(), prefix: 'abcdefghij' };
    const body = 'xx' + 'abcdefghXX' + 'yy';

    // 8 of 10 characters match = exactly 0.8, so a `>` check would refuse it.
    const matches = [...'abcdefghij'].filter((char, at) => char === body[2 + at]);
    expect(matches).toHaveLength(8);
    expect(contextMatches(anchor, body, { from: 12, to: 16 })).toBe(true);

    // 7 of 10 is one character short of the floor.
    const belowFloor = `xx${'abcdefgXXX'}yy`;
    expect(contextMatches(anchor, belowFloor, { from: 12, to: 16 })).toBe(false);
  });

  it('is case-insensitive, and skips a side that is empty or has nothing to compare', () => {
    const anchor = { ...base(), prefix: 'ABCDEFGHIJ', suffix: 'KLMNOPQRST' };
    expect(
      contextMatches(anchor, 'abcdefghijTEXTklmnopqrst', { from: 10, to: 14 }),
    ).toBe(true);

    // §3: "empty prefix/suffix skipped" — so an anchor at the document edge is
    // judged on the context it does carry.
    const edge = { ...base(), prefix: '', suffix: 'KLMNOPQRST' };
    expect(contextMatches(edge, 'XXXXTEXTklmnopqrst', { from: 4, to: 8 })).toBe(true);
    // A side whose leading characters ran off the front of the body is judged on those still there.
    const truncated = { ...base(), prefix: 'ZZab', suffix: '' };
    expect(contextMatches(truncated, 'ab', { from: 2, to: 6 })).toBe(true);
  });

  it('folds the BMP case pair and not the astral one, and the limit is measured', () => {
    // The search folds per code point and this check per UTF-16 code unit, so they agree for the BMP
    // and not for a cased astral script (Deseret). The control is the pair the shared fold closes.
    const bmp = { ...base(), prefix: 'xς' };
    expect(contextMatches(bmp, 'xσzz', { from: 2, to: 4 })).toBe(true);
    // The astral pair: the low surrogates differ, and the check counts it as drift.
    const astral = { ...base(), prefix: 'x\u{10428}' };
    expect(contextMatches(astral, 'x\u{10400}zz', { from: 3, to: 5 })).toBe(false);
  });

  it('counts only the characters available, right-aligned to the range edge', () => {
    // Only the last 17 of a 32-character prefix are still in the body, so the window is right-aligned:
    // `prefix[k]` sits at `from - prefix.length + k`.
    const anchor = { ...base(), prefix: 'abcdefghijklmnopqrstuvwxyz012345', suffix: 'and the rest' };
    const body = `qrstuvwxyz012345${'TEXT'}${anchor.suffix}`;
    const from = body.indexOf('TEXT');
    expect(from).toBe(16);
    expect(contextMatches(anchor, body, { from, to: from + 4 })).toBe(true);

    // And the floor still bites when the available characters are genuinely wrong:
    // the same length, entirely different text.
    const wrong = `XXXXXXXXXXXXXXXXX${'TEXT'}${anchor.suffix}`;
    expect(contextMatches(anchor, wrong, { from, to: from + 4 })).toBe(false);
  });
});

describe('§4’s lazy boundary — measured, and with a control', () => {
  it('the real preload binds a Bitap that finds a pattern with one edit in it', async () => {
    const locator = await preloadAnchorLibraries();
    expect(anchorLibrariesLoaded()).toBe(true);
    expect(boundAnchorLocator()).toBe(locator);

    // A control on the mechanism: a stub that answered `0` would satisfy "something is bound".
    const text = `aaaa ${'b'.repeat(20)} cccc`;
    const located = locator(text, `${'b'.repeat(19)}d`, text.indexOf('b'));
    expect(located).toBeGreaterThan(0);
    expect(text.slice(located, located + 20)).toHaveLength(20);
    // The ceiling is a throw rather than a decline: what §2's bound prevents.
    expect(() => locator(text, 'b'.repeat(MATCH_MAX_BITS + 1), 0)).toThrow(/too long/i);
  });

  it('step 3 refuses when the locator is wrong, so its success depends on the locator', async () => {
    const original = baseBody();
    const anchor = capture(original, SENTENCE);
    const body = baseBody().replace(SENTENCE, DRIFTED);

    await preloadAnchorLibraries();
    expect(expectOk(resolveAnchor(anchor, body, TICK_REVISION + 1)).method).toBe('context-fuzzy');

    // A locator that always reports offset 0 is wrong for this document, and the
    // rung must notice rather than apply a context from the top of the file.
    bindAnchorLibraries(() => 0);
    const refused = expectUnresolvable(resolveAnchor(anchor, body, TICK_REVISION + 1));
    expect(refused.reason).toMatch(/no longer appears anywhere/);
  });

  it('step 3 refuses, and says so by name, when no locator is bound at all', () => {
    // `bindAnchorLibraries()` releases, which is the state of a caller that did not await the preload.
    bindAnchorLibraries();
    expect(anchorLibrariesLoaded()).toBe(false);

    const anchor = capture(baseBody(), SENTENCE);
    const body = baseBody().replace(SENTENCE, DRIFTED);
    const resolution = resolveAnchor(anchor, body, TICK_REVISION + 1);

    expect(resolution.status).toBe('unresolvable');
    if (resolution.status === 'unresolvable') {
      expect(resolution.reason).toMatch(/locator is not loaded/);
    }
  });

  it('a context longer than the library’s pattern ceiling refuses instead of throwing', async () => {
    // `match_bitap_` throws above `Match_MaxBits`, and an anchor edited inline can carry a longer
    // context, so the rung has to decline.
    await preloadAnchorLibraries();
    expect(MATCH_MAX_BITS).toBe(CONTEXT_CHARS);

    const anchor: TextAnchor = {
      from: 40,
      to: 44,
      exact: SENTENCE,
      prefix: 'x'.repeat(MATCH_MAX_BITS + 1),
      suffix: 'yyyy',
      capturedRevision: 1,
    };
    const body = `zz ${anchor.prefix} ${DRIFTED} ${anchor.suffix} zz`;

    const resolution = resolveAnchor(anchor, body, 2);
    expect(resolution.status).toBe('unresolvable');
  });

  it('§3’s ±2000 window is the bound: 1500 resolves fuzzily, 2500 does not', async () => {
    const original = baseBody();
    const anchor = capture(original, SENTENCE);
    const drifted = DRIFTED;
    const shifted = baseBody().replace(SENTENCE, drifted);

    await preloadAnchorLibraries();

    const near = `${filler(1500)}${shifted}`;
    const nearResolution = expectOk(resolveAnchor(anchor, near, TICK_REVISION + 1));
    expect(nearResolution.method).toBe('context-fuzzy');
    expect(near.slice(nearResolution.range.from, nearResolution.range.to)).toContain(drifted);

    const far = `${filler(2500)}${shifted}`;
    const farResolution = resolveAnchor(anchor, far, TICK_REVISION + 1);
    // With the anchored text gone there is nothing for step 4 either.
    expect(farResolution.status).toBe('unresolvable');
  });

  it('§3’s edit budget is enforced by the ladder, in both directions', async () => {
    await preloadAnchorLibraries();
    // A 10-character prefix: §3's budget is `max(2, ⌈10/10⌉)` = 2 edits.
    const anchor: TextAnchor = {
      from: 20,
      to: 24,
      exact: SENTENCE,
      prefix: 'abcdefghij',
      suffix: 'klmnopqrst',
      capturedRevision: 1,
    };
    const drifted = DRIFTED;
    const anchoredOn = (body: string, prefix: string): TextAnchor => ({
      ...anchor,
      from: body.indexOf(prefix),
      to: body.indexOf(prefix) + 4,
    });

    // Two edits: inside the budget, so the rung resolves.
    const twoEdits = `xx abcXefghYj ${drifted} klmnopqrst yy`;
    expect(
      expectOk(resolveAnchor(anchoredOn(twoEdits, 'abcXefghYj'), twoEdits, 2)).method,
    ).toBe('context-fuzzy');

    // Three: refused even though the library proposed it, which is why the gate lives here.
    const threeEdits = `xx abcXefghYZ ${drifted} klmnopqrst yy`;
    const refused = expectUnresolvable(resolveAnchor(anchoredOn(threeEdits, 'abcXefghYZ'), threeEdits, 2));
    expect(refused.reason).toMatch(/no longer appears anywhere/);

    // The budget itself, so the refusals above are about the library's limit rather
    // than about a number that was mistyped once.
    expect(editBudget(10)).toBe(2);
    expect(editBudget(100)).toBe(10);
    expect(editBudget(1)).toBe(2);
  });

  it('the engine the loader built really carries §3’s window, not the library default', async () => {
    // The pinned constructor ignores its arguments, so the configuration is two field assignments:
    // asserted as numbers and as the reach they produce.
    expect(LOCATOR_CONFIGURATION).toEqual({ Match_Threshold: 1, Match_Distance: 2000 });

    await preloadAnchorLibraries();
    const locator = boundAnchorLocator()!;
    const source = dmpSource();
    // The constructor really does read no arguments — this is the fact the whole
    // field-assignment shape rests on.
    expect(source).toContain('var diff_match_patch = function() {');

    const anchor = capture(baseBody(), SENTENCE);
    const shifted = baseBody().replace(SENTENCE, DRIFTED);
    const at = (gap: number): AnchorResolution => resolveAnchor(anchor, `${filler(gap)}${shifted}`, 1);

    expect(at(NEAR_OFFSET_WINDOW - 1).status).toBe('ok');
    expect(at(NEAR_OFFSET_WINDOW + 100).status).toBe('unresolvable');
    expect(locator).toBeTypeOf('function');
  });

  it('step 4 is not reached when the locator is unbound, and the refusal says which rung is missing', () => {
    // The anchored text is present and unique 3000 characters away, so step 4 would answer `ok`;
    // with nothing bound the ladder must refuse and name the missing rung, not skip to step 4.
    // The step-4 test above is the control.
    bindAnchorLibraries();
    expect(anchorLibrariesLoaded()).toBe(false);

    const original = baseBody();
    const anchor = capture(original, SENTENCE);
    const body = `${filler(3000)}${original}`;
    expect(Math.abs(body.indexOf(SENTENCE) - anchor.from)).toBeGreaterThan(NEAR_OFFSET_WINDOW);

    const resolution = resolveAnchor(anchor, body, TICK_REVISION + 5);
    expect(resolution.status).toBe('unresolvable');
    if (resolution.status === 'unresolvable') {
      expect(resolution.reason).toMatch(/locator is not loaded/);
    }
  });

  it('when step 2 already checked the single occurrence, the refusal says the context failed', () => {
    // Here the only occurrence is inside the window, so step 2 checked its context and the refusal
    // must report that failure, not a rung that could not run.
    bindAnchorLibraries();
    expect(anchorLibrariesLoaded()).toBe(false);

    const original = baseBody();
    const anchor = capture(original, SENTENCE);
    // Both context sides replaced; the sentence stays unique, well inside the window.
    const body = `${filler(40, 'a')} ${SENTENCE} ${filler(40, 'b')}`;
    expect(Math.abs(body.indexOf(SENTENCE) - anchor.from)).toBeLessThan(NEAR_OFFSET_WINDOW);

    const resolution = expectUnresolvable(resolveAnchor(anchor, body, TICK_REVISION + 5));
    expect(resolution.reason).toMatch(/context around it no longer matches/);
    expect(resolution.reason).not.toMatch(/the rung that would have checked its context could not run/);
    // The missing locator is still disclosed, after the primary reason.
    expect(resolution.reason).toMatch(/locator is not loaded/);
  });
});

describe('§3’s case-insensitive search — offsets in the body’s own coordinates', () => {
  /** U+0130: the one character whose lower case is *longer* than it is. */
  const DOTTED_I = 'İ';

  /** Stale by one character, so step 1 cannot answer and the search has to. */
  const dottedAnchor = (): TextAnchor => ({
    from: 5,
    to: 15,
    exact: 'the target',
    prefix: '',
    suffix: ' words here',
    capturedRevision: 1,
  });

  it('resolves to the anchored text when the body carries a character whose lower case is longer', () => {
    // `toLowerCase()` turns U+0130 into two code units, so an offset on a lower-cased copy is shifted,
    // and the right-aligned context check still scores 100%.
    const body = `${DOTTED_I.repeat(3)} The target words here`;
    const anchor = dottedAnchor();
    expect(body.slice(anchor.from, anchor.to)).not.toBe(anchor.exact);

    const resolution = expectOk(resolveAnchor(anchor, body, 2));
    expect(resolution.method).toBe('near-offset');
    // The range the rung names has to be the anchored text's own range.
    expect(resolution.range).toEqual({ from: 4, to: 14 });
    expect(body.slice(resolution.range.from, resolution.range.to).toLowerCase()).toBe('the target');
  });

  it('resolves to the anchored text on the global rung too, not only the near one', () => {
    // The second call site of the same search, past the ±2000 window.
    const spy = countingLocator();
    bindAnchorLibraries(spy.locator);

    const body = `${filler(3000)}${DOTTED_I.repeat(3)} The target words here`;
    const anchor = dottedAnchor();

    const resolution = expectOk(resolveAnchor(anchor, body, 2));
    expect(resolution.method).toBe('unique-global');
    expect(resolution.range).toEqual({ from: 3004, to: 3014 });
    expect(body.slice(resolution.range.from, resolution.range.to).toLowerCase()).toBe('the target');
  });

  it('matches Greek across a case-only edit, where the fold must unify final sigma with medial sigma', () => {
    // `Σ` lower-cases to `ς` only at the end of a word, and a per-character fold always answers `σ`;
    // the fold normalizes `ς` → `σ` on both sides, which is length-preserving.
    const upper = 'Η πρόταση ΛΟΓΟΣ περιέχει τελικό σίγμα.';
    const lower = upper.toLowerCase();
    expect(lower).toContain('λογος');
    expect(lower.indexOf('λογος')).toBe(upper.indexOf('ΛΟΓΟΣ'));

    // Upper-cased capture, lower-cased body: the whole-string fold of the body
    // produced the final sigma, the per-character fold of the needle did not.
    const down = expectOk(resolveAnchor(capture(upper, 'ΛΟΓΟΣ'), lower, TICK_REVISION + 1));
    expect(down.method).toBe('near-offset');
    expect(lower.slice(down.range.from, down.range.to)).toBe('λογος');

    // And the mirror: a lower-cased capture resolved against the upper-cased
    // body, the direction a shouty rewrite of the same sentence produces.
    const up = expectOk(resolveAnchor(capture(lower, 'λογος'), upper, TICK_REVISION + 1));
    expect(up.method).toBe('near-offset');
    expect(upper.slice(up.range.from, up.range.to)).toBe('ΛΟΓΟΣ');
  });

  it('folds the captured context the same way the search does, so a sigma spelling cannot refuse the rung', () => {
    // The context check must fold like the search, or it refuses what the search found. Four context
    // characters with one sigma: a single mismatch is below §3's 80%.
    const upper = 'ΕΙΣ ΤΗΝ ΑΓΟΡΑΝ';
    const lower = 'εις την αγοραν';
    const anchor = capture(upper, 'ΤΗΝ');
    expect(anchor.prefix).toBe('ΕΙΣ ');
    expect(CONTEXT_MATCH_FLOOR * anchor.prefix.length).toBeGreaterThan(3);
    // The two spellings really are the two spellings: the capture carries the
    // capital sigma, the body the final one.
    expect(anchor.prefix).toContain('Σ');
    expect(lower.slice(0, 4)).toContain('ς');
    // The locator is unbound, so a refusal would be the end of the ladder and
    // not a rung that rescues it.
    bindAnchorLibraries();
    expect(anchorLibrariesLoaded()).toBe(false);

    const resolution = expectOk(resolveAnchor(anchor, lower, TICK_REVISION + 1));
    expect(resolution.method).toBe('near-offset');
    expect(lower.slice(resolution.range.from, resolution.range.to)).toBe('την');
  });
});

describe('the library the ladder is measured against', () => {
  it('match_main takes three arguments — §3’s fourth parameter does not exist', () => {
    // The budget is enforced by the ladder because the library cannot be told it.
    const source = dmpSource();
    const signature = source.match(/prototype\.match_main = function\(([^)]*)\)/);
    expect(signature).not.toBeNull();
    expect((signature?.[1] ?? '').split(',')).toHaveLength(3);
    expect(source).toContain('d < pattern.length');
    // And the window is ours to set, not the library's default of 1000.
    expect(source).toContain('this.Match_Distance = 1000');
    expect(NEAR_OFFSET_WINDOW).toBe(2000);
    expect(CONTEXT_MATCH_FLOOR).toBe(0.8);
    expect(FUZZY_SIMILARITY_FLOOR).toBe(0.85);
  });
});