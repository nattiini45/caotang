/**
 * A refused pick uses the reader's own words (extensions.md §3 step 2), translated for the interface: the English
 * sentence equals the bundle reader's `loadErrorText`, and the German catalogue translates every one of the reader's
 * refusals.
 */
import { describe, expect, it } from 'vitest';

import { loadErrorText, readClaudePlugin, type ExtensionLoadError } from '@caotang/extensions';

import { loadErrorSentence } from '../src/app/extensions-refusal.js';
import { activateCatalogue, activateEnglish } from '../src/i18n/runtime.js';
// The refusal messages belong to the lazy Settings chunk, which registers its own catalogue first (i18n.md §3.3).
import '../src/components/settings-catalogue.js';

const REFUSALS: readonly ExtensionLoadError[] = [
  { code: 'bad_manifest', message: 'the manifest is not JSON', problem: { id: 'not_json' } },
  { code: 'unsupported_permission', permission: 'hooks:check' },
  { code: 'undeclared', part: 'mcp', permission: 'skills' },
  { code: 'too_large', limit: '2 MB' },
  { code: 'not_text', path: 'skills/coverage/SKILL.md' },
  { code: 'bad_path', path: '../escape.md', why: 'it leaves the bundle' },
  { code: 'bad_skill', folder: 'coverage', message: 'the description is missing' },
  { code: 'bad_mcp', message: 'servers must be a list' },
  { code: 'needs_newer_caotang', minVersion: '0.9.0' },
  { code: 'known_bad', reason: 'the author withdrew it' },
];

/** The reader's sentence, punctuated the same way the refusal sentence finishes it. */
function sentenceOf(text: string): string {
  return /[.!?]$/u.test(text) ? text : `${text}.`;
}

/** The bidi isolate marks (FSI and PDI) a bundle-supplied value carries. */
const ISOLATES = /[\u2066-\u2069]/gu;

describe('a refused pick’s sentence', () => {
  it('uses the reader’s own wording for every refusal, with its full stop', () => {
    activateEnglish();
    for (const error of REFUSALS) {
      const sentence = loadErrorSentence(error);
      // Every bundle-supplied value is isolated, as the review card isolates bundle text (i18n.md §5.3).
      expect(sentence, error.code).toContain('\u2068');
      expect(sentence, error.code).toContain('\u2069');
      expect(sentence.replace(ISOLATES, ''), error.code).toBe(sentenceOf(loadErrorText(error)));
    }
  });

  it('is translated in German for every refusal', async () => {
    activateEnglish();
    const english = REFUSALS.map((error) => loadErrorSentence(error));
    await activateCatalogue('de');
    const german = REFUSALS.map((error) => loadErrorSentence(error));
    german.forEach((text, index) => expect(text, REFUSALS[index]?.code).not.toBe(english[index]));
    expect(german[0]).toBe('das Manifest ist kein Paketmanifest: \u2068das Manifest ist kein JSON\u2069.');
    expect(loadErrorSentence({ code: 'bad_manifest', message: 'manifestVersion is 2; this build reads 1', problem: { id: 'manifest_version', value: '2' } })).toBe('das Manifest ist kein Paketmanifest: \u2068manifestVersion ist \u20682\u2069; dieser Build liest 1\u2069.');
    const skill = german[REFUSALS.findIndex((error) => error.code === 'bad_skill')] ?? '';
    expect(skill.replace(ISOLATES, '')).toBe('der Skill „coverage“ ist kein lesbarer Skill: the description is missing.');
  });

  it('translates a refused Claude plugin manifest into German', async () => {
    await activateCatalogue('de');
    const read = readClaudePlugin(new Map([['.claude-plugin/plugin.json', new TextEncoder().encode('{ not json')]]));
    const error = read.errors[0]!;
    expect(error).toMatchObject({ code: 'bad_manifest', problem: { id: 'plugin_manifest_not_json' } });
    const sentence = loadErrorSentence(error);
    expect(sentence).toBe('das Manifest ist kein Paketmanifest: \u2068.claude-plugin/plugin.json ist kein JSON\u2069.');
    expect(sentence).not.toContain('is not JSON');
    activateEnglish();
  });
});
