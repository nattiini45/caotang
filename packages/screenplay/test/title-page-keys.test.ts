import { afterEach, describe, expect, it } from 'vitest';
import { parseFdxTitlePage, parseFountain } from '../src/index.js';
import { readXml, type XmlElement } from '../src/fdx-xml.js';

const page = (lines: readonly string[]): string =>
  `<TitlePage><Content>${lines.map((line) => `<Paragraph><Text>${line}</Text></Paragraph>`).join('')}</Content></TitlePage>`;

describe('title-page and attribute keys are plain names, never inherited members', () => {
  afterEach(() => {
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    expect(Object.prototype.toString).toBe(Object.prototype.toString);
  });

  it('keeps a Fountain key named after an Object member as an ordinary entry', () => {
    const { titlePage } = parseFountain('Title: Keys\nconstructor: first\n   second\ntoString: plain\nhasOwnProperty: own\n\nINT. ROOM - DAY\n');
    expect(titlePage).not.toBeNull();
    expect(titlePage!['constructor']).toBe('first\nsecond');
    expect(titlePage!['toString']).toBe('plain');
    expect(titlePage!['hasOwnProperty']).toBe('own');
    expect(Object.keys(titlePage!)).toEqual(['Title', 'constructor', 'toString', 'hasOwnProperty']);
  });

  it('starts a continuation from nothing, not from an inherited member', () => {
    const { titlePage } = parseFountain('Title: Keys\nconstructor:\n   only line\n\nINT. ROOM - DAY\n');
    expect(titlePage!['constructor']).toBe('only line');
  });

  it('keeps an FDX title-page key named after an Object member, joining repeats', () => {
    const entries = parseFdxTitlePage(page(['Written by', 'A. Writer', 'constructor: one', 'constructor: two', 'valueOf: three']));
    expect(entries!['constructor']).toBe('one\ntwo');
    expect(entries!['valueOf']).toBe('three');
    expect(Object.getPrototypeOf(entries)).toBeNull();
  });

  it('reads __proto__ and constructor attributes as own values without touching any prototype', () => {
    const root = readXml('<FinalDraft __proto__="polluted" constructor="c" polluted="yes"><Content/></FinalDraft>').children[0] as XmlElement;
    expect(Object.getPrototypeOf(root.attrs)).toBeNull();
    expect(Object.getOwnPropertyDescriptor(root.attrs, '__proto__')?.value).toBe('polluted');
    expect(root.attrs['constructor']).toBe('c');
    expect(root.attrs['polluted']).toBe('yes');
  });
});
