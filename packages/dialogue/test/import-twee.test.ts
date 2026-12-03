import { Story } from 'inkjs';
import { describe, expect, it } from 'vitest';

import { TWEE_HARLOWE, TWEE_SUGARCUBE } from './fixtures.js';
import { printedOnAnyPath } from './play.js';
import { compileInk, describeTweeReport, parseInk, planTweeImport, readTwineImport } from '../src/index.js';

function bodyOf(source: string): string {
  const { container } = planTweeImport(source);
  if (container === null) throw new Error('no container');
  return container.body;
}

function expectCompiles(body: string): void {
  const result = compileInk(body);
  expect(result.errors, body).toEqual([]);
  expect(result.ok).toBe(true);
}

const sugarcube = (...passages: string[]): string => [':: StoryData', '{"format":"SugarCube","format-version":"2.36.1"}', '', ...passages].join('\n');

describe('a SugarCube 2 story', () => {
  const plan = planTweeImport(TWEE_SUGARCUBE);

  it('is one container named by StoryTitle, with one knot per ordinary passage, and its body compiles', () => {
    expect(plan.container?.title).toBe('The Lantern');
    expect(plan.container?.knots).toEqual(['Start', 'Gate', 'The_Hall', 'Road']);
    expectCompiles(plan.container?.body ?? '');
    expect(plan.report.passages).toBe(4);
  });

  it('reads the links as choices, leaves a link-only line out of the prose, and ends a passage with no link', () => {
    const body = plan.container?.body ?? '';
    expect(body).toContain('+ [Enter the hall] -> The_Hall');
    expect(body).toContain('+ [Walk away] -> Road');
    expect(body).toContain('The story opens here. Gate\n+ [Gate] -> Gate');
    expect(body).not.toContain('[[');
    expect(body).toMatch(/=== The_Hall ===\n\/\/ Twee passage: The Hall\nA cold hall\.\n-> END/);
    expect(plan.report.choices).toBe(3);
  });

  it('counts the macros it strips, the setter on a link included, and the script passage it skips', () => {
    expect(plan.report.strippedMacros).toBe(2);
    expect(plan.report.skippedSpecial).toEqual(['Story JavaScript']);
    expect(plan.report.reading).toBe('sugarcube-2');
    expect(describeTweeReport(plan.report)).toContain('2 logic blocks stripped — Twine story formats are programming environments.');
  });

  it('starts at the passage StoryData names, not the first in the file', () => {
    expect(plan.container?.body.startsWith('-> Gate\n')).toBe(true);
  });

  it('writes nothing and gives the same plan twice', () => {
    expect(planTweeImport(TWEE_SUGARCUBE)).toEqual(plan);
  });

  it('keeps the passage name and tags in a comment when the knot name differs or the passage has tags', () => {
    const body = plan.container?.body ?? '';
    expect(body).toContain('=== Gate ===\n// Twee passage: Gate [outdoor]');
    expect(body).not.toContain('// Twee passage: Road');
  });

  it('keeps prose that Ink would read as syntax, escaped, and parses as the same four knots', () => {
    const road = (plan.container?.body ?? '').split('=== Road ===')[1] ?? '';
    expect(road).toContain('You walk on. /{""}/ not a comment * not a choice');
    const knots = parseInk(plan.container?.body ?? '').graph.nodes.filter((node) => node.kind === 'knot');
    expect(knots.map((node) => node.id)).toEqual(['Start', 'Gate', 'The_Hall', 'Road']);
  });
});

describe('macro count honesty', () => {
  it('is 0 for a story with no macros', () => {
    const plan = planTweeImport(sugarcube(':: A', 'Plain. [[B]]', '', ':: B', 'Plain.'));
    expect(plan.report.strippedMacros).toBe(0);
    expect(describeTweeReport(plan.report).join(' ')).toContain('0 logic blocks stripped');
  });

  it('counts every opening or standalone tag once and no closing tag', () => {
    const plan = planTweeImport(sugarcube(':: A', '<<if $a>>one<<elseif $b>>two<<else>>three<</if>> <<set $c to 1>><<print $c>>'));
    expect(plan.report.strippedMacros).toBe(5);
    expect(plan.container?.body).toContain('onetwothree');
    expect(plan.report.warnings.join('\n')).toContain('3 conditional tags');
  });

  it('drops the body of a script macro and counts the macros in a silent body', () => {
    const plan = planTweeImport(sugarcube(':: A', 'Hi', '<<script>>var a = "<<b>>";<</script>>', '<<silently>><<set $x to 1>><<set $y to 2>><</silently>>'));
    expect(plan.container?.body).not.toContain('var a');
    expect(plan.container?.body).not.toContain('set');
    expect(plan.report.strippedMacros).toBe(4);
  });

  it('drops a line that held only macros and keeps the text around a macro', () => {
    const body = bodyOf(sugarcube(':: A', '<<set $a to 1>>', 'Before <<print $a>> after.'));
    expect(body).toContain('Before  after.');
    expect(body).not.toMatch(/\n\n\n/);
    expectCompiles(body);
  });
});

describe('the Twee 3 headers', () => {
  it('decodes escaped brackets to one passage, not three', () => {
    const plan = planTweeImport(':: Hall \\[East\\] \\{x\\}\nText.\n');
    expect(plan.report.passages).toBe(1);
    expect(plan.container?.body).toContain('// Twee passage: Hall [East] {x}');
    expect(plan.report.warnings.join('\n')).not.toContain('not escaped');
    expectCompiles(plan.container?.body ?? '');
  });

  it('reads tags and metadata when the header is well formed', () => {
    const plan = planTweeImport(':: Cave [dark cold] {"position":"1,1"}\nText.\n');
    expect(plan.container?.body).toContain('// Twee passage: Cave [dark cold]');
    expect(plan.report.warnings.join('\n')).toContain('metadata were not kept');
  });

  it('warns on an unescaped bracket that is not a tag block, and does not split the name', () => {
    for (const header of [':: Hall [East', ':: Hall [East] Wing', ':: Hall East]']) {
      const plan = planTweeImport(`${header}\nText.\n`);
      expect(plan.report.warnings.join('\n'), header).toContain('has a bracket that is not escaped');
      expect(plan.report.passages).toBe(1);
      expect(plan.container?.body).toContain(`// Twee passage: ${header.slice(3)}`);
      expectCompiles(plan.container?.body ?? '');
    }
  });

  it('tolerates CRLF, a byte order mark and trailing blank lines, and warns about text above the first header', () => {
    const plan = planTweeImport('﻿stray\r\n:: A\r\nOne.\r\n\r\n\r\n:: B\r\nTwo.\r\n');
    expect(plan.report.passages).toBe(2);
    expect(plan.container?.body).toContain('One.\n-> END\n\n=== B');
    expect(plan.report.warnings.join('\n')).toContain('Text above the first passage header was not imported.');
  });

  it('warns about StoryData that is not JSON, and falls back to the first passage as the entry', () => {
    const plan = planTweeImport(':: StoryData\nnot json\n\n:: First\nHi\n\n:: Second\nYo\n');
    expect(plan.report.warnings[0]).toContain('not valid JSON');
    expect(plan.container?.body.startsWith('-> First\n')).toBe(true);
  });

  it('starts at Start when StoryData names no start, and warns when the named start does not exist', () => {
    expect(bodyOf(':: A\nx\n\n:: Start\ny\n').startsWith('-> Start\n')).toBe(true);
    const plan = planTweeImport(':: StoryData\n{"start":"Nowhere"}\n\n:: A\nx\n\n:: Start\ny\n');
    expect(plan.report.warnings.join('\n')).toContain('"Nowhere"');
    expect(plan.container?.body.startsWith('-> Start\n')).toBe(true);
  });

  it('has no container when there is no passage to import', () => {
    expect(planTweeImport('').container).toBeNull();
    expect(planTweeImport(':: StoryTitle\nOnly a title\n').container).toBeNull();
  });
});

describe('a Harlowe story', () => {
  const plan = planTweeImport(TWEE_HARLOWE);

  it('imports structure, prose and choices, strips its own logic, and says so', () => {
    expect(plan.report.reading).toBe('harlowe');
    expect(plan.report.format).toBe('Harlowe');
    expect(plan.report.formatVersion).toBe('3.3.8');
    expect(plan.report.choices).toBe(2);
    expect(plan.report.strippedMacros).toBe(1);
    expect(plan.container?.body).toContain('Go to the cellar or Attic.');
    expect(plan.container?.body).toContain('+ [the cellar] -> Cellar');
    expect(plan.container?.body).toContain('Damp. <<set $y to 2>>');
    expectCompiles(plan.container?.body ?? '');
    const lines = describeTweeReport(plan.report);
    expect(lines[0]).toBe('Story format: Harlowe 3.3.8.');
    expect(lines.join('\n')).toContain('1 logic block stripped');
  });

  it('keeps the text of a link that stands alone on its line', () => {
    const plan = planTweeImport(':: StoryData\n{"format":"Harlowe"}\n\n:: A\nYou stand at a fork.\n[[Go north->B]]\n[[Go south->B]]\n\n:: B\nx\n');
    expect(plan.container?.body).toContain('+ [Go north] -> B\n+ [Go south] -> B');
    expect(plan.report.choices).toBe(2);
    expectCompiles(plan.container?.body ?? '');
  });

  it('treats a story that names no format, or SugarCube 1, the same way', () => {
    expect(planTweeImport(':: A\n[[B]]\n\n:: B\nx\n').report.choices).toBe(1);
    expect(planTweeImport(':: A\nx\n').report.warnings.join('\n')).toContain('names no story format');
    expect(planTweeImport(':: StoryData\n{"format":"SugarCube","format-version":"1.0.35"}\n\n:: A\n[[B]]\n').report.choices).toBe(1);
  });
});

describe('published Twine HTML', () => {
  const html = `<!doctype html><html><body><tw-storydata name="Library" startnode="7" creator="Twine" creator-version="2.6.2" ifid="ABC" tags="shelf archive" format="Harlowe" format-version="3.3.8" hidden><tw-tag name="mystery" color="red"></tw-tag><script title="User script" type="text/twine-script">alert(1)</script><style id="twine-user-stylesheet" type="text/twine-css">a{color:red}</style><tw-passagedata pid="7" name="Start" tags="first" position="1,2">Go to [[the cellar-&gt;Cellar]].</tw-passagedata><tw-passagedata pid="8" name="Cellar" tags="" position="3,4">Damp &amp; cold.</tw-passagedata></tw-storydata></body></html>`;

  it('reads one published story without executing its script or style', () => {
    const result = readTwineImport(html, 'library.html');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.input).toBe('html');
    expect(result.value.stories).toHaveLength(1);
    const story = result.value.stories[0];
    expect(story?.title).toBe('Library');
    expect(story?.ifid).toBe('ABC');
    expect(story?.tags).toEqual(['shelf', 'archive']);
    expect(story?.tagColors).toEqual({ mystery: '#ff0000' });
    expect(story?.scripts).toEqual(['User script']);
    expect(story?.styles).toEqual(['twine-user-stylesheet']);
    expect(story?.plan.report.format).toBe('Harlowe');
    expect(story?.plan.report.choices).toBe(1);
    expect(story?.plan.container?.body).toContain('Damp & cold.');
  });

  it('preserves unknown named entities instead of resolving inherited object properties', () => {
    const tricky = html.replace('Damp &amp; cold.', 'A &constructor; B');
    const result = readTwineImport(tricky, 'library.html');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.stories[0]?.plan.container?.body).toContain('A &constructor; B');
  });

  it('gives colliding duplicate archive keys unique suffixes', () => {
    const one = html.replace('ifid="ABC"', 'ifid="A-2"').replace('First story', 'First');
    const two = html.replace('ifid="ABC"', 'ifid="A"').replace('First story', 'Second');
    const three = html.replace('ifid="ABC"', 'ifid="A"').replace('First story', 'Third');
    const result = readTwineImport(one + two + three, 'library.html');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.stories.map((story) => story.key)).toEqual(['A-2', 'A', 'A-3']);
  });

  it('does not let a story closing-tag string inside a script truncate the story', () => {
    const tricky = html.replace('alert(1)', 'const s = "</tw-storydata><tw-passagedata name=\'Phantom\'>bad</tw-passagedata>";');
    const result = readTwineImport(tricky, 'library.html');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const story = result.value.stories[0];
    expect(story?.plan.report.passages).toBe(2);
    expect(story?.plan.container?.body).not.toContain('Phantom');
    expect(story?.plan.container?.body).toContain('Damp & cold.');
  });

  it('reads every story in an archive for the preview to choose between', () => {
    const one = html.replace('name="Library"', 'name="One"');
    const two = html.replace('name="Library"', 'name="Two"').replace('ifid="ABC"', 'ifid="DEF"');
    const result = readTwineImport(`${one}${two}`, 'archive.html');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.archive).toBe(true);
    expect(result.value.stories.map((story) => story.title)).toEqual(['One', 'Two']);
  });

  it('gives duplicate archive IFIDs distinct selection keys', () => {
    const one = html.replace('name="Library"', 'name="One"');
    const two = html.replace('name="Library"', 'name="Two"');
    const result = readTwineImport(`${one}${two}`, 'archive.html');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(new Set(result.value.stories.map((story) => story.key)).size).toBe(2);
  });

  it('keeps hostile tag names inert and caps story tags at the command limit', () => {
    const hostile = html.replace('<tw-tag name="mystery" color="red"></tw-tag>', '<tw-tag name="__proto__" color="red"></tw-tag>');
    const first = readTwineImport(hostile, 'library.html');
    expect(first.ok).toBe(true);
    if (first.ok) {
      const colors = first.value.stories[0]?.tagColors ?? {};
      expect(Object.hasOwn(colors, '__proto__')).toBe(true);
      expect(colors['__proto__']).toBe('#ff0000');
    }
    const manyTags = Array.from({ length: 33 }, (_, i) => `tag${i}`).join(' ');
    const many = html.replace('tags="shelf archive"', `tags="${manyTags}"`);
    const result = readTwineImport(many, 'library.html');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.stories[0]?.tags).toHaveLength(32);
    expect(result.value.stories[0]?.plan.report.warnings.filter((warning) => warning.includes('more than 32 tags'))).toHaveLength(1);
  });

  it('refuses HTML with no story data and caps unreasonable archives', () => {
    expect(readTwineImport('<html></html>', 'plain.html')).toMatchObject({ ok: false, error: { code: 'not-twine-html' } });
    const many = Array.from({ length: 51 }, (_, i) => `<tw-storydata name="S${i}"><tw-passagedata pid="1" name="A">x</tw-passagedata></tw-storydata>`).join('');
    expect(readTwineImport(many, 'many.html')).toMatchObject({ ok: false, error: { code: 'too-many-stories' } });
  });
});

describe('Harlowe, Chapbook and Snowman logic', () => {
  it('keeps nested ordinary parentheses as prose', () => {
    const nested = `(outside ${'(middle '.repeat(80)}x${')'.repeat(80)})`;
    const plan = planTweeImport(`:: StoryData\n{"format":"Harlowe"}\n\n:: A\n${nested}\n`);
    expect(plan.container?.body).toContain(nested);
  });

  it('does not turn a dynamic Harlowe destination into a literal choice', () => {
    const plan = planTweeImport(':: StoryData\n{"format":"Harlowe"}\n\n:: A\n(link-goto: "Open", $destination)[Open the door]\n\n:: B\nDone.\n');
    expect(plan.report.choices).toBe(0);
    expect(plan.report.strippedMacros).toBe(1);
    expect(plan.container?.body).toContain('Open the door');
    expect(plan.container?.body).not.toContain('+ [');
  });

  it('uses hook prose with an apostrophe as the choice label', () => {
    const plan = planTweeImport(`:: StoryData\n{"format":"Harlowe"}\n\n:: A\n(click-goto: "B")[Don't go]\n\n:: B\nDone.\n`);
    expect(plan.container?.body).toContain("+ [Don't go] -> B");
    expect(plan.report.choices).toBe(1);
  });

  it('does not mistake a shared link after a macro for a Harlowe hook', () => {
    const plan = planTweeImport(':: StoryData\n{"format":"Harlowe"}\n\n:: A\n(set: $x to 1) [[Choose the next passage->B]]\n\n:: B\nDone.\n');
    expect(plan.container?.body).toContain('+ [Choose the next passage] -> B');
    expect(plan.report.choices).toBe(1);
    expect(plan.report.strippedMacros).toBe(1);
  });

  it('keeps the visible hook text of a click-goto choice', () => {
    const plan = planTweeImport(':: StoryData\n{"format":"Harlowe"}\n\n:: A\n(click-goto: "B")[Open the door]\n\n:: B\nDone.\n');
    expect(plan.container?.body).toContain('Open the door');
    expect(plan.container?.body).toContain('+ [Open the door] -> B');
    expect((plan.container?.body.match(/Open the door/g) ?? [])).toHaveLength(1);
    expect(plan.report.choices).toBe(1);
  });

  it('keeps ordinary parenthetical prose that only looks like a macro', () => {
    const plan = planTweeImport(':: StoryData\n{"format":"Harlowe"}\n\n:: A\nThe ratio (1:2) is useful.\n');
    expect(plan.container?.body).toContain('The ratio (1:2) is useful.');
    expect(planTweeImport(':: StoryData\n{"format":"Harlowe"}\n\n:: A\nThe weather (today: rain) stays.\n').container?.body).toContain('(today: rain)');
    expect(plan.report.strippedMacros).toBe(0);
  });

  it('reads Harlowe hooks and literal link macros as choices while stripping logic', () => {
    const plan = planTweeImport(':: StoryData\n{"format":"Harlowe","format-version":"3.3.8"}\n\n:: A\n(set: $x to 1)(if: $x)[You see (link-goto: "the door", "B").]\n(click-goto: "Open", "B")\n(goto: "B")\n\n:: B\nDone.\n');
    expect(plan.container?.body).toContain('You see the door.');
    expect(plan.container?.body).toContain('+ [the door] -> B');
    expect(plan.container?.body).toContain('+ [Open] -> B');
    expect(plan.container?.body).toContain('+ [B] -> B');
    expect(plan.report.choices).toBe(3);
    expect(plan.report.strippedMacros).toBe(4);
    expect(plan.container?.body).not.toContain('(set:');
    expectCompiles(plan.container?.body ?? '');
  });

  it('strips Chapbook vars, inserts and modifier lines but keeps standard links', () => {
    const plan = planTweeImport(':: StoryData\n{"format":"Chapbook","format-version":"2.0.0"}\n\n:: A\nscore: 0\nflag: true\n--\n[dark]\nYou carry {score} points. [[Forward->B]]\n\n:: B\nDone.\n');
    expect(plan.container?.body).toContain('You carry  points.');
    expect(plan.container?.body).toContain('+ [Forward] -> B');
    expect(plan.container?.body).not.toContain('score: 0');
    expect(plan.container?.body).not.toContain('[dark]');
    expect(plan.report.choices).toBe(1);
    expect(plan.report.strippedMacros).toBe(4);
  });

  it('keeps a non-SugarCube link setter as text rather than hiding its logic', () => {
    const plan = planTweeImport(':: StoryData\n{"format":"Harlowe"}\n\n:: A\nBefore [[Walk away|B][$left to true]] after\n\n:: B\nDone.\n');
    expect(plan.container?.body).toContain('Before [[Walk away\\|B][$left to true]] after');
    expect((plan.container?.body.match(/Before/g) ?? [])).toHaveLength(1);
    expect(plan.report.choices).toBe(0);
  });

  it('strips Snowman template blocks but keeps standard links', () => {
    const plan = planTweeImport(':: StoryData\n{"format":"Snowman","format-version":"2.0.2"}\n\n:: A\n<% window.x = 1; %>You go on. [[Next->B]]\n<% if (x) { %>optional<% } %>\n\n:: B\nDone.\n');
    expect(plan.container?.body).toContain('You go on.');
    expect(plan.container?.body).toContain('optional');
    expect(plan.container?.body).toContain('+ [Next] -> B');
    expect(plan.container?.body).not.toContain('<%');
    expect(plan.report.choices).toBe(1);
    expect(plan.report.strippedMacros).toBe(3);
  });
});

describe('knot names and links that need care', () => {
  it('mints a valid unique knot name from any passage name', () => {
    const names = ['END', '7th Gate', 'Hall of Mirrors!', 'hall of mirrors?', '???', 'Café', '広間', 'function', 'RANDOM', 'TURNS'];
    const plan = planTweeImport(sugarcube(...names.flatMap((name) => [`:: ${name}`, 'x', ''])));
    const knots = plan.container?.knots ?? [];
    expect(knots).toEqual(['p_END', 'p_7th_Gate', 'Hall_of_Mirrors', 'hall_of_mirrors', 'passage', 'Cafe', '広間', 'p_function', 'p_RANDOM', 'p_TURNS']);
    expect(new Set(knots).size).toBe(names.length);
    expectCompiles(plan.container?.body ?? '');
  });

  it('de-duplicates two passages with one name and sends links to the first', () => {
    const plan = planTweeImport(sugarcube(':: A', '[[Next]]', '', ':: Next', 'one', '', ':: Next', 'two'));
    expect(plan.container?.knots).toEqual(['A', 'Next', 'Next_2']);
    expect(plan.container?.body).toContain('+ [Next] -> Next\n');
    expect(plan.report.warnings.join('\n')).toContain('Two passages are named "Next"');
    expectCompiles(plan.container?.body ?? '');
  });

  it('warns about a link to a passage that is not there and sends the choice to END', () => {
    const plan = planTweeImport(sugarcube(':: A', '[[Ghost]] [[Back<-Home]]'));
    expect(plan.container?.body).toContain('+ [Ghost] -> END');
    expect(plan.report.warnings.filter((warning) => warning.includes('which is not a passage'))).toHaveLength(2);
    expectCompiles(plan.container?.body ?? '');
  });

  it('reads the four link forms', () => {
    const plan = planTweeImport(sugarcube(':: A', '[[one|B]] [[two->B]] [[B<-three]] [[B]]', '', ':: B', 'x'));
    expect(plan.container?.body).toContain('+ [one] -> B\n+ [two] -> B\n+ [three] -> B\n+ [B] -> B');
    expect(plan.report.choices).toBe(4);
  });

  it('escapes what Ink would read as syntax, in prose and in a choice label', () => {
    const plan = planTweeImport(
      sugarcube(
        ':: A',
        '* a bullet',
        '- a dash',
        '=== not a knot ===',
        '~ not logic',
        'VAR x = 1',
        'TODO: later',
        '{braces} and #tags and -> arrows <- and <> glue',
        '[[Say {hi} [loudly]|B]]',
        '',
        ':: B',
        'x',
      ),
    );
    expectCompiles(plan.container?.body ?? '');
    const graph = parseInk(plan.container?.body ?? '').graph;
    expect(graph.nodes.filter((node) => node.kind === 'knot')).toHaveLength(2);
    expect(graph.variables).toEqual([]);
    const printed = printedOnAnyPath(plan.container?.body ?? '');
    for (const line of ['* a bullet', '- a dash', '=== not a knot ===', '~ not logic', 'VAR x = 1', 'TODO: later', '{braces} and #tags and -> arrows <- and <> glue']) {
      expect(printed.has(line), line).toBe(true);
    }
  });

  it('escapes the pipe in prose and in a choice label', () => {
    const body = bodyOf(sugarcube(':: A', 'Choose A | B', '|!Name|!Age|', '[[Go|B]] || other', '[[x | y->B]]', '', ':: B', 'x'));
    expectCompiles(body);
    const printed = printedOnAnyPath(body);
    for (const line of ['Choose A | B', '|!Name|!Age|']) expect(printed.has(line), line).toBe(true);
  });

  it('keeps a URL, `//` and `/*` in prose and in a choice label, and every passage after them', () => {
    const body = bodyOf(
      sugarcube(':: A', 'go to http://x.com now', 'a//b c', 'path /*.js is here', '[[see http://y.org/*|B]]', '', ':: B', 'after the comment opener', '[[back->A]]'),
    );
    expectCompiles(body);
    const plan = planTweeImport(sugarcube(':: A', 'path /*.js is here', '', ':: Next', 'x'));
    expect(plan.container?.knots).toEqual(['A', 'Next']);
    expect(compileInk(plan.container?.body ?? '').json).toContain('Next');
    const printed = printedOnAnyPath(body);
    for (const line of ['go to http://x.com now', 'a//b c', 'path /*.js is here', 'after the comment opener']) expect(printed.has(line), line).toBe(true);
    const story = new Story(compileInk(body).json ?? '');
    while (story.canContinue) story.Continue();
    expect(story.currentChoices.map((choice) => choice.text)).toEqual(['see http://y.org/*']);
  });

  it('survives hostile input', () => {
    const hostile = ':: A\n' + '<<'.repeat(5000) + '[['.repeat(5000) + '\\'.repeat(5000) + '\n';
    expect(planTweeImport(hostile).report.passages).toBe(1);
  });
});
