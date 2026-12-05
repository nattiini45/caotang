/**
 * The landing page's halls section (landing.md §C.3, halls.md §8's Preview condition).
 *
 * The cards are page text, not a picture, so they can drift from the hall files the app reads: a hall renamed, a starter added, or a
 * Preview tag left behind after the label was meant to come off. This holds the page to `apps/desktop/public/halls/index.json` for the
 * names and starters, and to the one explicit list of halls that are in Preview — the tag comes off in the change that takes an id out
 * of that list, so the page and the app never disagree about how finished a hall is.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '..');
const read = (path: string): string => readFileSync(resolve(root, path), 'utf8').split('\r\n').join('\n');

/** Study and Professional ship marked Preview until H-11d, when citations and the sources shelf land (halls.md §8). */
const PREVIEW = new Set(['study', 'professional']);

interface Titles {
  en: { name: string; blurb: string };
  de: { name: string; blurb: string };
}
interface HallIndex {
  halls: { id: string; titles: Titles; starters: { titles: Titles }[] }[];
}

const page = read('site/index.html');
const { halls } = JSON.parse(read('apps/desktop/public/halls/index.json')) as HallIndex;

/** Text with its markup removed and its whitespace collapsed, as a reader sees it. */
function plain(html: string): string {
  let text = '';
  let inTag = false;
  for (const char of html) {
    if (char === '<') inTag = true;
    else if (char === '>' && inTag) inTag = false;
    else if (!inTag) text += char;
  }
  return text.replace(/\s+/g, ' ').trim();
}

const TAG = '<span class="tag">Preview</span>';

function band(): string {
  const at = page.indexOf('<section id="halls"');
  expect(at).toBeGreaterThan(-1);
  return page.slice(at, page.indexOf('</section>', at));
}

/** Each card's name, whether it carries the Preview tag, and the starters it lists. */
function cards(): { name: string; preview: boolean; starters: string }[] {
  return [...band().matchAll(/<article class="hall">([\s\S]*?)<\/article>/g)].map((match) => {
    const body = match[1] ?? '';
    const heading = /<h3>([\s\S]*?)<\/h3>/.exec(body)?.[1] ?? '';
    const starters = /<p class="fine">([\s\S]*?)<\/p>/.exec(body)?.[1] ?? '';
    return { name: plain(heading.replace(TAG, '')), preview: heading.includes(TAG), starters: plain(starters) };
  });
}

describe('the landing page halls section', () => {
  it('has one card per hall in the index, in the index order, named as the app names it', () => {
    expect(cards().map((card) => card.name)).toEqual(halls.map((hall) => hall.titles.en.name));
  });

  it('names every starter the hall offers, in the hall\'s own English words and no others', () => {
    const expected = halls.map((hall) => hall.starters.map((starter) => starter.titles.en.name).join(' · '));
    expect(cards().map((card) => card.starters)).toEqual(expected);
  });

  it('marks exactly the halls that are in Preview, and says what Preview means', () => {
    expect(cards().map((card) => [card.name, card.preview])).toEqual(
      halls.map((hall) => [hall.titles.en.name, PREVIEW.has(hall.id)]),
    );
    const note = /<p class="note">([\s\S]*?)<\/p>/.exec(band())?.[1] ?? '';
    expect(plain(note)).toContain('Study and Professional work today');
    expect(plain(note)).toContain('citations and the sources shelf');
  });

  it('says a hall is a starting point and not a mode, with Blank first and default', () => {
    const lede = plain(band());
    expect(lede).toContain('A hall is a starting point, not a mode');
    expect(lede).toContain('Blank stays first and default');
  });

  it('is one band the header links to, and the band holds no link, no script and no stage', () => {
    expect(page).toContain('<a href="#halls">Halls</a>');
    expect(band()).not.toContain('<a ');
    expect(band()).not.toContain('<script');
    expect(band()).not.toContain('<!-- stage:');
  });
});
