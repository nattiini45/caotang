/** The video-prompt host-model pair (agent-harness §3, "External-only rows"); its goldens are in briefs.test.ts. */

import { describe, expect, it } from 'vitest';
import { refusalOf, snapshotOf, valueOf } from './fixtures.js';
import { hostOf, brief, apply, briefOf, stateWithShot, PROMPT_REPLY, external } from './brief-host.js';

describe('prompt.brief and prompt.apply', () => {
  const SCENE = 'n_SCRN000001';


  it('writes a valid reply through the prompt commit behind confirmation, and undo restores the shot', () => {
    const { state, harness, shotId } = stateWithShot();
    const before = snapshotOf(state);
    const given = briefOf(brief(harness, 'prompt.brief', { shot: shotId, vendor: 'runway-gen4' }).data);
    const done = valueOf(apply(harness, 'prompt.apply', { ...given.applyWith, reply: PROMPT_REPLY }));
    expect(done.data).toMatchObject({ vendor: 'runway-gen4', writes: 1 });
    const shot = state.manifest.tree.find((node) => node.id === shotId);
    expect(JSON.stringify(shot?.shot)).toContain('quiet realism');
    expect(harness.undo.undo(done.undoGroupId ?? '').ok).toBe(true);
    expect(snapshotOf(state)).toBe(before);
  });

  it('refuses malformed JSON with the parser’s own message, and writes nothing', () => {
    const { state, harness, shotId } = stateWithShot();
    const before = snapshotOf(state);
    const given = briefOf(brief(harness, 'prompt.brief', { shot: shotId, vendor: 'runway-gen4' }).data);
    const malformed = refusalOf(apply(harness, 'prompt.apply', { ...given.applyWith, reply: 'not json' }));
    expect(malformed.message).toContain('prompt.draft reply is not usable: the reply is not JSON');
    const picked = refusalOf(apply(harness, 'prompt.apply', { ...given.applyWith, reply: PROMPT_REPLY, pick: 'quiet realism' }));
    expect(picked.message).toContain('takes no pick');
    expect(snapshotOf(state)).toBe(before);
  });

  it('keeps read-denied covered script and codex entries out of the brief', () => {
    const { state, shotId } = stateWithShot();
    const entry = state.manifest.codex?.find((candidate) => candidate.name === 'Elena');
    if (entry === undefined) throw new Error('fixture has no Elena entry');
    entry.attachments = [SCENE];
    (entry as typeof entry & { visualRefs: string[] }).visualRefs = ['asset-hidden'];
    const { harness } = hostOf(state, () => ({ rules: [{ effect: 'deny', tool: 'prompt.draft', scope: { subtree: SCENE }, access: 'read', source: 'project' }] }));
    const data = briefOf(brief(harness, 'prompt.brief', { shot: shotId, vendor: 'runway-gen4' }).data);
    const text = JSON.stringify(data.messages);
    expect(text).not.toContain('I was gone nine years');
    expect(text).not.toContain('The keeper.');
  });

  it('refuses a brief minted before another prompt write reached the same shot', () => {
    const { harness, shotId } = stateWithShot();
    const first = briefOf(brief(harness, 'prompt.brief', { shot: shotId, vendor: 'runway-gen4' }).data);
    const second = briefOf(brief(harness, 'prompt.brief', { shot: shotId, vendor: 'runway-gen4' }).data);
    valueOf(apply(harness, 'prompt.apply', { ...first.applyWith, reply: PROMPT_REPLY }));
    const stale = refusalOf(apply(harness, 'prompt.apply', { ...second.applyWith, reply: PROMPT_REPLY }));
    expect(stale.code).toBe('revision-conflict');
  });

  it('refuses another vendor and a changed storyboard context before anything is written', () => {
    const { state, harness, shotId } = stateWithShot();
    const given = briefOf(brief(harness, 'prompt.brief', { shot: shotId, vendor: 'runway-gen4' }).data);
    const wrong = refusalOf(apply(harness, 'prompt.apply', { ...given.applyWith, vendor: 'veo-3.1', reply: PROMPT_REPLY }));
    expect(wrong.message).toContain('another shot, vendor, creative direction or variation');
    const node = state.manifest.tree.find((candidate) => candidate.id === shotId);
    if (node?.shot !== undefined) node.shot = { ...node.shot, action: 'Elena runs.' };
    const stale = refusalOf(apply(harness, 'prompt.apply', { ...given.applyWith, reply: PROMPT_REPLY }));
    expect(stale.code).toBe('revision-conflict');
    expect(stale.message).toContain('storyboard context the prompt brief assembled has changed');
  });


  it('refuses a variant with creative direction, and one for a shot that has no prompt, before a brief is minted', () => {
    const { harness, shotId } = stateWithShot();
    const both = refusalOf(external(harness, 'prompt.brief', { shot: shotId, vendor: 'runway-gen4', variation: 'style', instruction: 'x' }, 'variant-both'));
    expect(both.message).toContain('takes variation, not instruction');
    const noPrompt = refusalOf(external(harness, 'prompt.brief', { shot: shotId, vendor: 'runway-gen4', variation: 'style' }, 'variant-empty'));
    expect(noPrompt.message).toContain('Run prompt.draft on it first');
  });

  it('writes the picked variant through the shared pick path, refuses another value, and undo restores the prompt', () => {
    const { state, harness, shotId } = stateWithShot();
    const drafted = briefOf(brief(harness, 'prompt.brief', { shot: shotId, vendor: 'runway-gen4' }).data);
    valueOf(apply(harness, 'prompt.apply', { ...drafted.applyWith, reply: PROMPT_REPLY }));
    const before = snapshotOf(state);
    const reply = JSON.stringify({ alternatives: ['hard noon light', 'soft dawn light', 'blue night light'] });
    const given = briefOf(brief(harness, 'prompt.brief', { shot: shotId, vendor: 'runway-gen4', variation: 'lighting' }).data);
    const missing = refusalOf(apply(harness, 'prompt.apply', { ...given.applyWith, reply }));
    expect(missing.message).toContain('needs pick');
    const wrong = refusalOf(apply(harness, 'prompt.apply', { ...given.applyWith, reply, pick: 'candlelight' }));
    expect(wrong.message).toContain('not one of the three alternatives');
    const long = 'soft dawn light'.padEnd(1200, ' x');
    const invalid = refusalOf(apply(harness, 'prompt.apply', { ...given.applyWith, reply: JSON.stringify({ alternatives: [long, 'soft dawn light', 'blue night light'] }), pick: long }));
    expect(invalid.message).toContain('prompt.variant reply is not usable:');
    const done = valueOf(apply(harness, 'prompt.apply', { ...given.applyWith, reply, pick: 'soft dawn light' }));
    expect(done.data).toMatchObject({ vendor: 'runway-gen4', writes: 1 });
    const shot = state.manifest.tree.find((node) => node.id === shotId);
    expect(JSON.stringify(shot?.shot)).toContain('soft dawn light');
    expect(JSON.stringify(shot?.shot)).toContain('waits at the harbour');
    const stale = refusalOf(apply(harness, 'prompt.apply', { ...given.applyWith, reply, pick: 'blue night light' }));
    expect(stale.code).toBe('revision-conflict');
    expect(harness.undo.undo(done.undoGroupId ?? '').ok).toBe(true);
    expect(snapshotOf(state)).toBe(before);
  });

  it('holds a read-deny and a write-deny written for prompt.variant to the host pair', () => {
    const { state, harness: setup, shotId } = stateWithShot();
    const drafted = briefOf(brief(setup, 'prompt.brief', { shot: shotId, vendor: 'runway-gen4' }).data);
    valueOf(apply(setup, 'prompt.apply', { ...drafted.applyWith, reply: PROMPT_REPLY }));
    const readDenied = hostOf(state, () => ({ rules: [{ effect: 'deny', tool: 'prompt.variant', scope: { subtree: shotId }, access: 'read', source: 'project' }] })).harness;
    expect(refusalOf(readDenied.external.call({ name: 'prompt.brief', callId: 'variant-read-denied', params: { shot: shotId, vendor: 'runway-gen4', variation: 'style' } }, { turnId: 'mcp-turn' })).code).toBe('permission-denied');

    const writeDenied = hostOf(state, () => ({ rules: [{ effect: 'deny', tool: 'prompt.variant', scope: { subtree: shotId }, access: 'write', source: 'project' }] })).harness;
    const given = briefOf(brief(writeDenied, 'prompt.brief', { shot: shotId, vendor: 'runway-gen4', variation: 'style' }).data);
    const refused = refusalOf(apply(writeDenied, 'prompt.apply', { ...given.applyWith, reply: '{"alternatives":["a","b","c"]}', pick: 'a' }));
    expect(refused.code).toBe('permission-denied');
    expect(JSON.stringify(state.manifest.tree.find((node) => node.id === shotId)?.shot)).not.toContain('"style":"a"');
  });

  it('keeps an already-invalid vendor record applyable when the pick does not introduce a new validation error', () => {
    const { state, harness, shotId } = stateWithShot();
    const longSubject = 'Elena at the harbour '.repeat(40).trim();
    const drafted = briefOf(brief(harness, 'prompt.brief', { shot: shotId, vendor: 'runway-gen4' }).data);
    valueOf(apply(harness, 'prompt.apply', { ...drafted.applyWith, reply: JSON.stringify({ subject: longSubject, action: 'waits', context: 'night', style: 'quiet realism' }) }));
    const given = briefOf(brief(harness, 'prompt.brief', { shot: shotId, vendor: 'runway-gen4', variation: 'lighting' }).data);
    const reply = JSON.stringify({ alternatives: ['soft dawn light', 'blue night light', 'hard noon light'] });
    const done = valueOf(apply(harness, 'prompt.apply', { ...given.applyWith, reply, pick: 'soft dawn light' }));
    expect(done.data).toMatchObject({ vendor: 'runway-gen4', writes: 1 });
    expect(JSON.stringify(state.manifest.tree.find((node) => node.id === shotId)?.shot)).toContain('soft dawn light');
  });

  it('refuses malformed variant JSON before anything is written, and a brief used with another variation', () => {
    const { state, harness, shotId } = stateWithShot();
    const drafted = briefOf(brief(harness, 'prompt.brief', { shot: shotId, vendor: 'runway-gen4' }).data);
    valueOf(apply(harness, 'prompt.apply', { ...drafted.applyWith, reply: PROMPT_REPLY }));
    const afterDraft = snapshotOf(state);
    const given = briefOf(brief(harness, 'prompt.brief', { shot: shotId, vendor: 'runway-gen4', variation: 'style' }).data);
    const malformed = refusalOf(apply(harness, 'prompt.apply', { ...given.applyWith, reply: 'not json', pick: 'x' }));
    expect(malformed.message).toContain('prompt.variant reply is not usable: the reply is not JSON');
    const other = refusalOf(apply(harness, 'prompt.apply', { ...given.applyWith, variation: 'camera', reply: '{"alternatives":["a","b","c"]}', pick: 'a' }));
    expect(other.message).toContain('another shot, vendor, creative direction or variation');
    expect(snapshotOf(state)).toBe(afterDraft);
  });
});
