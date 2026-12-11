/** The synopsis host-model pair (agent-harness §3, "External-only rows"); its golden is in briefs.test.ts. */

import { describe, expect, it } from 'vitest';
import { setBody } from '@caotang/store';
import { parseSynopsisReply, synopsisBriefRefusal } from '../src/tools/synopsis-external.js';
import { FRIEND, LANDING, LANDING_BODY, refusalOf, snapshotOf, STORM, valueOf } from './fixtures.js';
import { project, hostOf, brief, apply, synopsisBriefOf, external } from './brief-host.js';

describe('synopsis.brief and synopsis.apply', () => {

  it('accepts a synopsis within 2,000 code points even when emoji take more UTF-16 units', () => {
    const state = project();
    const { harness } = hostOf(state);
    const given = synopsisBriefOf(brief(harness, 'synopsis.brief', { docs: [LANDING] }).data);
    const emoji = Array.from({ length: 50 }, () => '😀'.repeat(21)).join(' ');
    expect([...emoji]).toHaveLength(1099);
    expect(emoji.length).toBeGreaterThan(2000);
    const done = valueOf(apply(harness, 'synopsis.apply', { ...given.applyWith, reply: JSON.stringify({ items: [{ docId: LANDING, synopsis: emoji }] }) }));
    expect(done.data).toMatchObject({ count: 1 });
    expect(state.manifest.tree.find((node) => node.id === LANDING)?.synopsis).toBe(emoji);
  });

  it('refuses a batch that names the same document twice, even under another reference', () => {
    const { harness } = hostOf(project());
    const duplicate = refusalOf(external(harness, 'synopsis.brief', { docs: [LANDING, 'The Landing'] }, 'duplicate-docs'));
    expect(duplicate.code).toBe('invalid-params');
    expect(duplicate.message).toContain('"The Landing" is named twice');

    const given = synopsisBriefOf(brief(harness, 'synopsis.brief', { docs: [LANDING] }).data);
    const duplicateApply = refusalOf(apply(harness, 'synopsis.apply', { ...given.applyWith, docs: [LANDING, 'The Landing'], reply: JSON.stringify({ items: [{ docId: LANDING, synopsis: 'One.' }] }) }));
    expect(duplicateApply.message).toContain('"The Landing" is named twice');
  });

  it('applies the word limit before the synopsis character limit, as the in-app generation does', () => {
    const long = Array.from({ length: 60 }, () => 'x'.repeat(35)).join(' ');
    expect(long.length).toBeGreaterThan(2000);
    const parsed = parseSynopsisReply(JSON.stringify({ items: [{ docId: LANDING, synopsis: long }] }), 50);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.items[0]?.synopsis.split(' ')).toHaveLength(50);
      expect(parsed.value.items[0]?.synopsis.length).toBeLessThanOrEqual(2000);
    }
  });

  it('returns one document at the full default synopsis assembly size with its notes instead of hitting the read cap', () => {
    const state = project();
    setBody(state, LANDING, `${'harbour rain lamp ferry '.repeat(6500)}end`);
    state.manifest.tree.find((node) => node.id === LANDING)!.notes = 'x'.repeat(50_000);
    const { harness } = hostOf(state);
    const outcome = external(harness, 'synopsis.brief', { docs: [LANDING] }, 'large-brief');
    expect(outcome.ok, !outcome.ok ? outcome.error.message : undefined).toBe(true);
    if (outcome.ok) expect(JSON.stringify(outcome.value.data).length).toBeGreaterThan(80_000);
  });

  it('keeps the document text out of a notes-only brief, and refuses notes-only for a document without notes', () => {
    const { harness } = hostOf(project());
    const data = synopsisBriefOf(brief(harness, 'synopsis.brief', { docs: [LANDING], source: 'notes' }).data);
    const sent = data.calls[0]?.messages.map((message) => message.content).join('\n') ?? '';
    expect(sent).toContain('Fix pacing in the last three paragraphs.');
    expect(sent).toContain('The text of this document is not sent');
    expect(sent).not.toContain(LANDING_BODY);
    const bare = refusalOf(external(harness, 'synopsis.brief', { docs: [STORM], source: 'notes' }, 'notes-bare'));
    expect(bare.message).toContain('The Storm has no notes');
    expect(bare.message).toContain('source "notes"');
  });

  it('writes a valid batch through synopsis.fill behind confirmation, and undo restores every synopsis', () => {
    const state = project();
    const before = snapshotOf(state);
    const { harness } = hostOf(state);
    const given = synopsisBriefOf(brief(harness, 'synopsis.brief', { docs: [LANDING, STORM], max_words: 20 }).data);
    const reply = JSON.stringify({ items: [
      { docId: LANDING, synopsis: 'Elena returns home.' },
      { docId: STORM, synopsis: 'The lamp fails in rain.' },
    ] });
    const done = valueOf(apply(harness, 'synopsis.apply', { ...given.applyWith, reply }));
    expect(done.data).toMatchObject({ count: 2 });
    expect(state.manifest.tree.find((node) => node.id === LANDING)?.synopsis).toBe('Elena returns home.');
    expect(state.manifest.tree.find((node) => node.id === STORM)?.synopsis).toBe('The lamp fails in rain.');
    expect(harness.undo.undo(done.undoGroupId ?? '').ok).toBe(true);
    expect(snapshotOf(state)).toBe(before);
  });

  it('refuses malformed, missing and extra rows with nothing written', () => {
    const state = project();
    const before = snapshotOf(state);
    const { harness } = hostOf(state);
    const given = synopsisBriefOf(brief(harness, 'synopsis.brief', { docs: [LANDING, STORM] }).data);
    const malformed = refusalOf(apply(harness, 'synopsis.apply', { ...given.applyWith, reply: 'not json' }));
    expect(malformed.message).toContain('not valid JSON');
    const missing = refusalOf(apply(harness, 'synopsis.apply', { ...given.applyWith, reply: JSON.stringify({ items: [{ docId: LANDING, synopsis: 'Only one.' }] }) }));
    expect(missing.message).toContain('no synopsis was drafted for "The Storm"');
    const extra = refusalOf(apply(harness, 'synopsis.apply', { ...given.applyWith, reply: JSON.stringify({ items: [
      { docId: LANDING, synopsis: 'One.' },
      { docId: STORM, synopsis: 'Two.' },
      { docId: FRIEND, synopsis: 'Three.' },
    ] }) }));
    expect(extra.message).toContain('outside the brief');
    const duplicate = refusalOf(apply(harness, 'synopsis.apply', { ...given.applyWith, reply: JSON.stringify({ items: [
      { docId: LANDING, synopsis: 'One.' },
      { docId: LANDING, synopsis: 'Again.' },
    ] }) }));
    expect(duplicate.message).toContain('names a document twice');
    const blank = refusalOf(apply(harness, 'synopsis.apply', { ...given.applyWith, reply: JSON.stringify({ items: [
      { docId: LANDING, synopsis: 'One.' },
      { docId: STORM, synopsis: '   ' },
    ] }) }));
    expect(blank.message).toContain('the synopsis reply was refused');
    const missingReply = refusalOf(apply(harness, 'synopsis.apply', { ...given.applyWith }));
    expect(missingReply.message).toContain('params.reply is required');
    const extraKey = refusalOf(apply(harness, 'synopsis.apply', { ...given.applyWith, reply: JSON.stringify({ items: [
      { docId: LANDING, synopsis: 'One.' },
      { docId: STORM, synopsis: 'Two.' },
    ], extra: true }) }));
    expect(extraKey.message).toContain('the synopsis reply takes no param');
    const stillTooLong = refusalOf(apply(harness, 'synopsis.apply', { ...given.applyWith, reply: JSON.stringify({ items: [
      { docId: LANDING, synopsis: Array.from({ length: 50 }, () => 'x'.repeat(45)).join(' ') },
      { docId: STORM, synopsis: 'Two.' },
    ] }) }));
    expect(stillTooLong.code).toBe('limit-exceeded');
    expect(stillTooLong.message).toContain('over 2000 characters');
    expect(snapshotOf(state)).toBe(before);
  });

  it('leaves a schema-invalid docs list to schema validation in the pre-ask brief check', () => {
    const state = project();
    const { ledger } = hostOf(state);
    expect(synopsisBriefRefusal(ledger, { docs: [LANDING, 4], briefId: 'brief', reply: '{}' }, state)).toBeUndefined();
  });

  it('refuses a synopsis or notes edit since the brief before anything is written', () => {
    const state = project();
    const { harness } = hostOf(state);
    const given = synopsisBriefOf(brief(harness, 'synopsis.brief', { docs: [LANDING] }).data);
    const reply = JSON.stringify({ items: [{ docId: LANDING, synopsis: 'One.' }] });
    const node = state.manifest.tree.find((candidate) => candidate.id === LANDING);
    expect(node).toBeDefined();

    node!.notes = 'A later note.';
    const notesStale = refusalOf(apply(harness, 'synopsis.apply', { ...given.applyWith, reply }));
    expect(notesStale.code).toBe('revision-conflict');
    expect(notesStale.message).toContain('"The Landing" has changed since the brief');

    node!.notes = '';
    node!.synopsis = 'A newer synopsis.';
    const synopsisStale = refusalOf(apply(harness, 'synopsis.apply', { ...given.applyWith, reply }));
    expect(synopsisStale.code).toBe('revision-conflict');
    expect(synopsisStale.message).toContain('"The Landing" has changed since the brief');
    expect(state.manifest.tree.find((candidate) => candidate.id === LANDING)?.synopsis).toBe('A newer synopsis.');
  });

  it('refuses a reply when the shared assembly context changed since the brief', () => {
    const state = project();
    const { harness } = hostOf(state);
    const given = synopsisBriefOf(brief(harness, 'synopsis.brief', { docs: [STORM] }).data);
    const reply = JSON.stringify({ items: [{ docId: STORM, synopsis: 'Two.' }] });
    setBody(state, LANDING, 'The earlier crossing changed.');
    const stale = refusalOf(apply(harness, 'synopsis.apply', { ...given.applyWith, reply }));
    expect(stale.code).toBe('revision-conflict');
    expect(stale.message).toContain('context the synopsis brief assembled has changed');
    expect(state.manifest.tree.find((node) => node.id === STORM)?.synopsis).toBe('');
  });

  it('refuses a changed batch shape and a stale document by title before anything is written', () => {
    const state = project();
    const { harness } = hostOf(state);
    const given = synopsisBriefOf(brief(harness, 'synopsis.brief', { docs: [LANDING, STORM] }).data);
    const reply = JSON.stringify({ items: [
      { docId: LANDING, synopsis: 'One.' },
      { docId: STORM, synopsis: 'Two.' },
    ] });
    const changed = refusalOf(apply(harness, 'synopsis.apply', { ...given.applyWith, source: 'text', reply }));
    expect(changed.message).toContain('another synopsis batch or another source');
    setBody(state, STORM, 'Rain, harder now.');
    const stale = refusalOf(apply(harness, 'synopsis.apply', { ...given.applyWith, reply }));
    expect(stale.code).toBe('revision-conflict');
    expect(stale.message).toContain('"The Storm" has changed since the brief');
    expect(state.manifest.tree.find((node) => node.id === LANDING)?.synopsis).toBe('Elena returns to the island.');
    expect(state.manifest.tree.find((node) => node.id === STORM)?.synopsis).toBe('');
  });
});
