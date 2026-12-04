import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { lookupTerm, parseFixture, readItems, readLocale, readStyle, resolveLocaleTag, type Fixture } from '../src/index.js';
import { outlineItems, outlineRefusals, outlineStyle } from './outline.js';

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
