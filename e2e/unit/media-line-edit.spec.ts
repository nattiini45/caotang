import { expect, test } from '@playwright/test';

import { avLineEditRows, inkLineEditRows, inkLineEditSections, replaceAvLineText, replaceInkLineText } from '../../apps/desktop/src/media/line-edit-model.js';
import { textOnSave } from '../../apps/desktop/src/media/ink-model.js';

test.describe('the shared line editor model', () => {
  test('an AV row edits only its words and keeps its label, timing brackets and minted id byte-for-byte', () => {
    const body = '## Main\nHOST: Hello there. (over) [0:04] <!-- lineId: sl_0000000001 -->\nSFX: Door [at 0:01] [2s] <!-- lineId: sc_0000000002 -->\nA note.\n';
    expect(avLineEditRows(body).map((row) => [row.line, row.role, row.text])).toEqual([
      [2, 'speech', 'Hello there. (over)'],
      [3, 'cue', 'Door'],
      [4, 'text', 'A note.'],
    ]);
    expect(replaceAvLineText(body, 2, 'Welcome back. (over)')).toBe('## Main\nHOST: Welcome back. (over) [0:04] <!-- lineId: sl_0000000001 -->\nSFX: Door [at 0:01] [2s] <!-- lineId: sc_0000000002 -->\nA note.\n');
    expect(replaceAvLineText(body, 3, 'Door slam')).toContain('SFX: Door slam [at 0:01] [2s] <!-- lineId: sc_0000000002 -->');
    expect(replaceAvLineText(body, 4, 'A different note.')).toContain('\nA different note.\n');
  });

  test('an AV text row holds its whole physical line, including indentation and trailing whitespace', () => {
    const body = '  A note.  \n';
    expect(avLineEditRows(body)[0]?.text).toBe('  A note.  ');
    expect(replaceAvLineText(body, 1, '  A note!  ')).toBe('  A note!  \n');
  });

  test('typing an AV row one character at a time keeps one separator before its id', () => {
    let body = 'Maya: Hello there. <!-- lineId: sl_0000000001 -->\n';
    let value = '';
    for (const char of 'Welcome back.') {
      value += char;
      body = replaceAvLineText(body, 1, value) ?? body;
    }
    expect(body).toBe('Maya: Welcome back. <!-- lineId: sl_0000000001 -->\n');
  });

  test('an AV edit preserves CRLF around the edited physical line', () => {
    const body = '## Main\r\nHOST: Hello. [0:04]\r\nNext.\r\n';
    expect(replaceAvLineText(body, 2, 'Hi.')).toBe('## Main\r\nHOST: Hi. [0:04]\r\nNext.\r\n');
  });

  test('an Ink row edits only its speakable span and keeps its speaker, id, choice brackets and divert', () => {
    const body = '=== start ===\nAlice: Hello. # lineId: l_0000000001\n* [Wave # lineId: l_0000000002_c] -> wave\n\n=== wave ===\nAlice: Bye. # lineId: l_0000000003\n-> END\n';
    expect(inkLineEditRows(body).map((row) => [row.line, row.role, row.text])).toEqual([
      [2, 'line', 'Hello.'],
      [3, 'choice', 'Wave'],
      [6, 'line', 'Bye.'],
    ]);
    expect(replaceInkLineText(body, 2, 'Hi.')).toBe(body.replace('Alice: Hello.', 'Alice: Hi.'));
    expect(replaceInkLineText(body, 3, 'Wave back')).toBe(body.replace('[Wave # lineId:', '[Wave back # lineId:'));
  });

  test('typing an Ink row one character at a time keeps one separator before its id', () => {
    let body = 'Alice: Hello. # lineId: l_0000000001\n-> END\n';
    let value = '';
    for (const char of 'Hi there.') {
      value += char;
      body = replaceInkLineText(body, 1, value, 'line') ?? body;
    }
    expect(body).toBe('Alice: Hi there. # lineId: l_0000000001\n-> END\n');
  });

  test('an Ink choice label and its spoken tail on one physical line edit separate spans', () => {
    const body = '=== start ===\n* [Yes] Oh yes. -> end\n=== end ===\nBye.\n-> END\n';
    expect(replaceInkLineText(body, 2, 'Aye', 'choice')).toBe('=== start ===\n* [Aye] Oh yes. -> end\n=== end ===\nBye.\n-> END\n');
    expect(replaceInkLineText(body, 2, 'Certainly', 'line')).toBe('=== start ===\n* [Yes] Certainly -> end\n=== end ===\nBye.\n-> END\n');
  });

  test('Ink row keys survive an idle mint that inserts a tag-only line', () => {
    const body = '=== start ===\nAlice: Hello. -> END\n';
    const before = inkLineEditRows(body).map((row) => row.key);
    const minted = textOnSave(body, true).text;
    expect(minted).toContain('# lineId: l_');
    expect(inkLineEditRows(minted).map((row) => row.key)).toEqual(before);
  });

  test('Ink rows group under their knots without losing body order', () => {
    const body = 'Alice: Opening. # lineId: l_0000000001\n\n=== start ===\nAlice: Hello. # lineId: l_0000000002\n';
    expect(inkLineEditSections(body).map((section) => [section.id, section.title, section.rows.map((row) => row.text)])).toEqual([
      ['(root)', '', ['Opening.']],
      ['start', 'start', ['Hello.']],
    ]);
  });
});
