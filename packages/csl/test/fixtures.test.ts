import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { lookupTerm, parseFixture, readItems, readLocale, readStyle, renderDocument, resolveLocaleTag, type CitationRequest, type Fixture } from '../src/index.js';
import { outlineDocument, outlineItems, outlineRefusals, outlineStyle } from './outline.js';

const dir = join(import.meta.dirname, 'fixtures');
const files = readdirSync(dir).filter((f) => f.endsWith('.txt')).sort();

function section(fixture: Fixture, name: string): string {
  const value = fixture.sections[name];
  if (value === undefined) throw new Error(`The fixture has no ${name}`);
  return value;
}

function run(fixture: Fixture): string {
  switch (fixture.mode) {
    case 'style': {
      const read = readStyle(section(fixture, 'CSL'));
      return read.ok ? outlineStyle(read.style) : outlineRefusals(read.refusals);
    }
    case 'items': return outlineItems(readItems(JSON.parse(section(fixture, 'INPUT'))));
    case 'locale': {
      const read = readLocale(section(fixture, 'LOCALE'));
      if (!read.ok) return outlineRefusals(read.refusals);
      return section(fixture, 'INPUT').trim().split('\n').map((line) => {
        const [name = '', form = 'long'] = line.trim().split(/\s+/);
        const term = lookupTerm([read.locale], name, form);
        return `${name} ${form}: ${term === undefined ? '(none)' : `${term.single} | ${term.multiple}`}`;
      }).join('\n');
    }
    case 'cite': {
      const read = readStyle(section(fixture, 'CSL'));
      if (!read.ok) return outlineRefusals(read.refusals);
      const items = readItems(JSON.parse(section(fixture, 'INPUT')));
      if (items.refusals.length > 0) return outlineRefusals(items.refusals);
      const byId = new Map(items.items.map((item) => [item.id, item]));
      const requests = (JSON.parse(section(fixture, 'CITATIONS')) as { id: string; locator?: string; label?: string; note?: number; cluster?: number }[]).map((request) => {
        const item = byId.get(request.id);
        if (item === undefined) throw new Error(`The fixture cites ${request.id}, which its INPUT does not define`);
        const citation: CitationRequest = {
          item,
          ...(request.locator !== undefined ? { locator: request.locator } : {}),
          ...(request.label !== undefined ? { locatorLabel: request.label } : {}),
          ...(request.note !== undefined ? { note: request.note } : {}),
          ...(request.cluster !== undefined ? { cluster: request.cluster } : {}),
        };
        return citation;
      });
      // A fixture's locale renders in its own language: the tag comes from the file's `xml:lang`, so a German fixture
      // reads German terms without also needing `default-locale` in its style.
      const localeText = fixture.sections['LOCALE'];
      if (localeText === undefined) return outlineDocument(renderDocument(read.style, requests));
      const tag = /xml:lang="([^"]+)"/.exec(localeText)?.[1] ?? 'en-US';
      // The style's own `default-locale` still wins; the file's language is what a style without one renders in.
      const chosen = read.style.defaultLocale ?? tag;
      return outlineDocument(renderDocument(read.style, requests, { locales: { [tag]: localeText }, locale: chosen }));
    }
    case 'locale-tag':
      return section(fixture, 'INPUT').trim().split('\n').map((tag) => {
        const r = resolveLocaleTag(tag.trim());
        return `${tag.trim()} -> ${r.tag}${r.fellBack ? ' (fell back)' : ''}`;
      }).join('\n');
    default: throw new Error(`Unknown fixture mode ${fixture.mode}`);
  }
}

describe('the CSL fixture corpus', () => {
  it('has fixtures', () => {
    expect(files.length).toBeGreaterThanOrEqual(40);
  });
  for (const file of files) {
    it(file, () => {
      const fixture = parseFixture(readFileSync(join(dir, file), 'utf8'));
      expect(run(fixture)).toBe(fixture.result.trim());
    });
  }
});
