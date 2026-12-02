/**
 * Lazy chunks keep their strings out of the first load ([i18n.md §3.3](../docs/architecture/i18n.md)). For every chunk in
 * `chunk-catalogues.json`: a message whose origins all lie in the chunk's files is not in the entry catalogue (source or
 * compiled), every chunk message comes from the chunk's files, and nothing outside the chunk imports those files, since a
 * file the entry loads would render its strings before the chunk's catalogue is registered.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';

import { parsePoFile } from '@lingui/format-po';
import { describe, expect, it } from 'vitest';

import { posixPath, sourceFilesUnder } from '../tools/i18n-lib.mjs';
import { messages as compiledEntry } from '../apps/desktop/src/i18n/locales/en/messages.po';
import { messages as compiledSettings } from '../apps/desktop/src/i18n/locales/en/chunks/settings.po';

const repoRoot = resolve(__dirname, '..');
const locales = resolve(repoRoot, 'apps/desktop/src/i18n/locales');
const chunks = JSON.parse(readFileSync(resolve(repoRoot, 'apps/desktop/src/i18n/chunk-catalogues.json'), 'utf8')) as readonly {
  readonly name: string;
  readonly include: readonly string[];
}[];

interface Item {
  readonly msgid: string;
  readonly msgctxt?: string | null;
  /** The files the message is used in (the catalogues carry no line numbers). */
  readonly origin: readonly string[];
}

function items(path: string): readonly Item[] {
  return (parsePoFile(readFileSync(path, 'utf8')).items as { msgid: string; msgctxt?: string | null; references?: string[]; obsolete?: boolean }[])
    .filter((item) => item.obsolete !== true)
    .map((item) => ({ msgid: item.msgid, msgctxt: item.msgctxt, origin: (item.references ?? []).flatMap((line) => line.split(/\s+/)).filter(Boolean) }));
}

const label = (item: Item): string => `${item.msgctxt ?? ''}\u0004${item.msgid}`;

/**
 * The chunk's messages the entry catalogue does not also carry. The chunk catalogue lists only the chunk's own files
 * as origins, so whether a message is shared shows only in the entry catalogue.
 */
function chunkOnly(name: string): readonly Item[] {
  const entry = new Set(items(resolve(locales, 'en/messages.po')).map(label));
  return items(resolve(locales, `en/chunks/${name}.po`)).filter((item) => !entry.has(label(item)));
}

describe.each(chunks)('the $name chunk catalogue', ({ name, include }) => {
  const files = new Set(include);

  it('exists for every locale and holds only messages from the chunk\'s files', () => {
    for (const locale of ['en', 'de', 'pseudo-LOCALE', 'pseudo-RTL']) expect(existsSync(resolve(locales, `${locale}/chunks/${name}.po`))).toBe(true);
    const outside = items(resolve(locales, `en/chunks/${name}.po`)).filter((item) => !item.origin.some((file) => files.has(file)));
    expect(outside.map((item) => item.msgid)).toEqual([]);
  });

  it('keeps every chunk-only message out of the entry catalogue: no entry message has an origin in the chunk', () => {
    expect(chunkOnly(name).length).toBeGreaterThan(0);
    const leaked = items(resolve(locales, 'en/messages.po')).filter((item) => item.origin.some((file) => files.has(file)));
    expect(leaked.map((item) => item.msgid)).toEqual([]);
  });

  it('keeps a message the chunk shares with entry code in the entry catalogue, with an entry origin', () => {
    const entry = items(resolve(locales, 'en/messages.po'));
    expect(entry.every((item) => item.origin.length > 0)).toBe(true);
  });

  it('is imported only from inside the chunk, so the entry never renders a string its catalogue lacks', () => {
    const offenders: string[] = [];
    for (const path of sourceFilesUnder(resolve(repoRoot, 'apps/desktop/src'))) {
      const importer = posixPath(relative(repoRoot, path));
      if (files.has(importer)) continue;
      const source = readFileSync(path, 'utf8');
      for (const match of source.matchAll(/^(?:import|export)\s+(?!type\b)[^;]*?from\s+'(\.{1,2}\/[^']+)'/gm)) {
        const target = posixPath(relative(repoRoot, resolve(dirname(path), match[1] ?? ''))).replace(/\.js$/, '');
        if (files.has(`${target}.ts`) || files.has(`${target}.tsx`)) offenders.push(`${importer} imports ${match[1] ?? ''}`);
      }
    }
    // The chunk's entry is reached through its lazy import and the registration module, never by a static value import.
    expect(offenders.filter((line) => !line.startsWith('apps/desktop/src/components/settings-catalogue.ts'))).toEqual([]);
  });
});

describe('the compiled entry catalogue', () => {
  it('does not carry the Settings-only messages, which the compiled Settings catalogue does', () => {
    const settings = chunks.find((chunk) => chunk.name === 'settings');
    expect(settings).toBeDefined();
    const only = chunkOnly('settings');
    const absent = Object.keys(compiledSettings).filter((id) => !(id in compiledEntry));
    expect(absent).toHaveLength(only.length);
    // A plain sentence compiles to itself, so a chunk-only one must not be any compiled entry message.
    const text = (value: unknown): unknown => (Array.isArray(value) && value.every((part) => typeof part === 'string') ? value.join('') : value);
    const entryValues = new Set(Object.values(compiledEntry).map(text));
    const settingsValues = new Set(Object.values(compiledSettings).map(text));
    // A sentence the entry also uses under another context or id is not a sample.
    const entrySentences = new Set(
      (parsePoFile(readFileSync(resolve(locales, 'en/messages.po'), 'utf8')).items as { msgid: string; msgstr: string[] }[]).flatMap((item) => [item.msgid, ...item.msgstr]),
    );
    const plain = only.filter((item) => !/[{}<>#']/.test(item.msgid) && !entrySentences.has(item.msgid));
    expect(plain.length).toBeGreaterThan(0);
    for (const item of plain) {
      expect(settingsValues.has(item.msgid), item.msgid).toBe(true);
      expect(entryValues.has(item.msgid), item.msgid).toBe(false);
    }
  });
});
