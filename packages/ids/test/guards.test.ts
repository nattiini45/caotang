import { describe, expect, it } from 'vitest';

import {
  clamp,
  concatBytes,
  crc32,
  decodeBase64,
  encodeBase64,
  escapeXml,
  isRecord,
  messageOf,
  toHex,
  unknownKeys,
} from '../src/index.js';

const ascii = (text: string): Uint8Array => new TextEncoder().encode(text);

describe('isRecord', () => {
  it.each([
    [{}, true],
    [{ a: 1 }, true],
    [Object.create(null) as object, true],
    [new Date(0), true],
    [[], false],
    [[1, 2], false],
    [null, false],
    [undefined, false],
    ['text', false],
    [1, false],
    [true, false],
  ])('answers %o with %s', (value, expected) => {
    expect(isRecord(value)).toBe(expected);
  });
});

describe('unknownKeys', () => {
  it('lists the keys the allowed list does not name, in the object’s own order', () => {
    expect(unknownKeys({ b: 1, a: 2, c: 3, d: 4 }, ['a', 'c'])).toEqual(['b', 'd']);
  });

  it('is empty for an object that holds only allowed keys, and for an empty object', () => {
    expect(unknownKeys({ a: 1 }, ['a', 'b'])).toEqual([]);
    expect(unknownKeys({}, [])).toEqual([]);
  });

  it('reads a set of allowed keys the same as a list', () => {
    expect(unknownKeys({ name: 'x', extra: true }, new Set(['name']))).toEqual(['extra']);
  });

  it('counts a key whose value is undefined', () => {
    expect(unknownKeys({ a: undefined }, [])).toEqual(['a']);
  });
});

describe('messageOf', () => {
  it.each([
    [new Error('the disk is full'), 'the disk is full'],
    [new TypeError('not a function'), 'not a function'],
    ['a plain string', 'a plain string'],
    [42, '42'],
    [undefined, 'undefined'],
    [null, 'null'],
    [{ message: 'not an Error' }, '[object Object]'],
  ])('reads %o as %s', (error, expected) => {
    expect(messageOf(error)).toBe(expected);
  });
});

describe('clamp', () => {
  it.each([
    [5, 0, 10, 5],
    [-1, 0, 10, 0],
    [11, 0, 10, 10],
    [0, 0, 10, 0],
    [10, 0, 10, 10],
    [0.5, 0, 1, 0.5],
    // An inverted range answers its upper bound, as Math.min(max, Math.max(min, value)) does.
    [5, 10, 0, 0],
  ])('holds %s to [%s, %s] as %s', (value, min, max, expected) => {
    expect(clamp(value, min, max)).toBe(expected);
  });

  it('keeps NaN', () => {
    expect(clamp(Number.NaN, 0, 1)).toBeNaN();
  });
});

describe('escapeXml', () => {
  it('escapes the five predefined entities, the ampersand first', () => {
    expect(escapeXml(`<a href="x">Tom & Jerry's</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;Tom &amp; Jerry&apos;s&lt;/a&gt;');
    expect(escapeXml('&lt;')).toBe('&amp;lt;');
  });

  it('passes everything else through, control characters included', () => {
    expect(escapeXml('plain text, 日本語 \u{1F600}')).toBe('plain text, 日本語 \u{1F600}');
    expect(escapeXml('a\u0001b\rc')).toBe('a\u0001b\rc');
  });
});

describe('concatBytes', () => {
  it('joins the parts in order into a new array', () => {
    const a = Uint8Array.from([1, 2]);
    const b = Uint8Array.from([3]);
    const joined = concatBytes([a, new Uint8Array(0), b]);
    expect([...joined]).toEqual([1, 2, 3]);
    joined[0] = 9;
    expect(a[0]).toBe(1);
  });

  it('returns an empty array for no parts', () => {
    expect(concatBytes([])).toEqual(new Uint8Array(0));
  });

  it('copies only a subarray’s own window', () => {
    const backing = Uint8Array.from([0, 1, 2, 3, 4]);
    expect([...concatBytes([backing.subarray(1, 3), backing.subarray(4)])]).toEqual([1, 2, 4]);
  });
});

describe('crc32', () => {
  it.each([
    ['', 0x00000000],
    ['123456789', 0xcbf43926],
    ['The quick brown fox jumps over the lazy dog', 0x414fa339],
    ['IEND', 0xae426082],
  ])('checksums %j as %i', (text, expected) => {
    expect(crc32(ascii(text))).toBe(expected);
  });

  it('answers an unsigned number', () => {
    expect(crc32(Uint8Array.from([0xff, 0xff, 0xff, 0xff]))).toBeGreaterThanOrEqual(0);
  });
});

describe('toHex', () => {
  it('writes two lowercase digits a byte with no separator', () => {
    expect(toHex(Uint8Array.from([0x00, 0x0f, 0xa0, 0xff]))).toBe('000fa0ff');
    expect(toHex(new Uint8Array(0))).toBe('');
  });
});

describe('base64', () => {
  it.each([
    ['', ''],
    ['M', 'TQ=='],
    ['Ma', 'TWE='],
    ['Man', 'TWFu'],
    ['hello, world', 'aGVsbG8sIHdvcmxk'],
  ])('encodes %j as %j and decodes it back', (text, encoded) => {
    expect(encodeBase64(ascii(text))).toBe(encoded);
    expect(decodeBase64(encoded)).toEqual(ascii(text));
  });

  it('round-trips every byte value, and an array larger than one chunk', () => {
    const all = Uint8Array.from({ length: 256 }, (_, i) => i);
    expect(decodeBase64(encodeBase64(all))).toEqual(all);
    const large = Uint8Array.from({ length: 0x8000 * 2 + 7 }, (_, i) => (i * 31) & 0xff);
    const encoded = encodeBase64(large);
    expect(encoded).toBe(Buffer.from(large).toString('base64'));
    expect(decodeBase64(encoded)).toEqual(large);
  });

  it('decodes as leniently as atob: white space is skipped and padding may be left off', () => {
    expect(decodeBase64(' TW\nFu ')).toEqual(ascii('Man'));
    expect(decodeBase64('TWE')).toEqual(ascii('Ma'));
  });

  it('answers undefined for text atob refuses', () => {
    expect(decodeBase64('@@@@')).toBeUndefined();
    expect(decodeBase64('TWFuT')).toBeUndefined();
  });
});
