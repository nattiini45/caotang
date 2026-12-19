import { describe, expect, it } from 'vitest';
import { baseOf, dirOf, isSafeLinkTarget } from '../src/index.js';

describe('the shared reader rules', () => {
  it.each([
    ['https://example.com', true],
    ['MAILTO:a@b.c', true],
    ['chapter-2.md#top', true],
    [' java\tscript:alert(1)', false],
    ['data:text/html,x', false],
  ])('a link to %j is kept: %s', (href, safe) => {
    expect(isSafeLinkTarget(href)).toBe(safe);
  });

  it.each([
    ['a/b/c.md', 'a/b', 'c.md'],
    ['c.md', '', 'c.md'],
    ['/c.md', '', 'c.md'],
    ['a/', 'a', ''],
    ['', '', ''],
    ['..', '', '..'],
    ['a/b/', 'a/b', ''],
  ])('%j sits in %j and is named %j', (path, dir, base) => {
    expect(dirOf(path)).toBe(dir);
    expect(baseOf(path)).toBe(base);
  });
});
