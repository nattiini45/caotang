import { describe, expect, it } from 'vitest';

import type { DraftFinding } from '@caotang/coherence';

import { introducedFindings, parseCritiqueReply, reviewIsSerious, CRITIQUE_NOTES_MAX } from '../src/agent/roles.js';

const finding = (checkId: string, factGroup: string): DraftFinding => ({
  checkId,
  type: 'test',
  severity: 'major',
  factGroup,
  evidence: [],
  message: `${checkId} on ${factGroup}`,
}) as unknown as DraftFinding;

describe('parseCritiqueReply', () => {
  it('parses a well-formed reply and roots note ids in the agent path', () => {
    const reply = JSON.stringify({
      notes: [
        { category: 'brief', severity: 'high', quote: 'the door was open', note: 'The brief said the door was locked.' },
        { category: 'voice', severity: 'low', quote: 'she said', note: 'A flat tag.', suggestion: 'Give the line a beat.' },
      ],
    });
    const parsed = parseCritiqueReply(reply, 'turn-1/critic');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.notes).toHaveLength(2);
    expect(parsed.value.notes[0]?.id).toBe('turn-1/critic/n0');
    expect(parsed.value.notes[1]?.id).toBe('turn-1/critic/n1');
    expect(parsed.value.notes[1]?.suggestion).toBe('Give the line a beat.');
  });

  it('refuses a reply that is not JSON, and the draft is never blocked by it', () => {
    const parsed = parseCritiqueReply('not json at all', 'turn-1/critic');
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.error).toContain('not valid JSON');
  });

  it('refuses an undeclared key with the accepted set named', () => {
    const parsed = parseCritiqueReply(JSON.stringify({ notes: [], rewrite: 'the whole scene' }), 'turn-1/critic');
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.error).toContain('rewrite');
  });

  it('refuses a note over the cap of eight', () => {
    const notes = Array.from({ length: CRITIQUE_NOTES_MAX + 1 }, (_, index) => ({
      category: 'clarity',
      severity: 'low',
      quote: `q${index}`,
      note: `n${index}`,
    }));
    const parsed = parseCritiqueReply(JSON.stringify({ notes }), 'turn-1/critic');
    expect(parsed.ok).toBe(false);
  });

  it('strips a code fence before parsing', () => {
    const parsed = parseCritiqueReply('```json\n{"notes": []}\n```', 'turn-1/critic');
    expect(parsed.ok).toBe(true);
  });
});

describe('introducedFindings', () => {
  it('keeps only findings absent before the draft, compared by check and fact group', () => {
    const before = [finding('characters.dead-speaks', 'anna'), finding('props.appears', 'key')];
    const after = [finding('characters.dead-speaks', 'anna'), finding('props.appears', 'key'), finding('timeline.conflict', 'storm')];
    const introduced = introducedFindings(after, before);
    expect(introduced).toHaveLength(1);
    expect(introduced[0]?.factGroup).toBe('storm');
  });

  it('reports nothing when the draft adds no finding', () => {
    const before = [finding('characters.dead-speaks', 'anna')];
    expect(introducedFindings(before, before)).toHaveLength(0);
  });
});

describe('reviewIsSerious', () => {
  it('is serious on a high note or an introduced finding, and not otherwise', () => {
    expect(reviewIsSerious({ notes: [{ id: 'x/n0', category: 'brief', severity: 'high', quote: 'q', note: 'n' }] }, undefined)).toBe(true);
    expect(reviewIsSerious(undefined, { introduced: [finding('a', 'b')] })).toBe(true);
    expect(reviewIsSerious({ notes: [{ id: 'x/n0', category: 'brief', severity: 'medium', quote: 'q', note: 'n' }] }, { introduced: [] })).toBe(false);
    expect(reviewIsSerious(undefined, undefined)).toBe(false);
  });
});
