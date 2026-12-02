import { describe, expect, it } from 'vitest';
import { readYw7, sceneMarkup } from '../src/index.js';

const FIXTURE = `<?xml version="1.0" encoding="utf-8"?>
<YWRITER7>
<PROJECT><Title>Demo</Title><AuthorName>A. Writer</AuthorName><WordTarget>50000</WordTarget><WordTargetEndDate>2020-04-30</WordTargetEndDate></PROJECT>
<CHARACTERS>
<CHARACTER><ID>1</ID><Title>Mara</Title><AKA>The Rider</AKA><Desc>A courier.</Desc><Bio>Born at sea.</Bio></CHARACTER>
<CHARACTER><ID>2</ID><Title>Jonas</Title></CHARACTER>
</CHARACTERS>
<LOCATIONS>
<LOCATION><ID>1</ID><Title>The Harbour</Title><Desc>Where ships land.</Desc></LOCATION>
</LOCATIONS>
<ITEMS>
<ITEM><ID>1</ID><Title>Compass</Title><Desc>Always north.</Desc></ITEM>
</ITEMS>
<SCENES>
<SCENE><ID>10</ID><Title>The Landing</Title><Desc>A boat arrives.</Desc>
<SceneContent>She stepped [i]ashore[/i].\n\n[b]Later[/b] the bell rang. [h1]Part one[/h1]</SceneContent>
<Status>2</Status><Day>4</Day><Hour>9</Hour><Minute>30</Minute><LastsDays>2</LastsDays><LastsHours>3</LastsHours>
<Characters><CharID>1</CharID><CharID>2</CharID></Characters>
<Locations><LocID>1</LocID></Locations><Items><ItmID>1</ItmID></Items>
<Tags>arrival; storm</Tags><Goal>Reach the inn</Goal><Conflict>The gate is shut</Conflict><Outcome>She climbs the wall</Outcome>
</SCENE>
<SCENE><ID>11</ID><Title>The Inn</Title><Desc>Rest.</Desc><SceneContent>Quiet.</SceneContent><Unused>1</Unused><SpecificDateTime>2020-03-01 20:00</SpecificDateTime></SCENE>
<SCENE><ID>12</ID><Title>Unlisted</Title><Desc>Not in a chapter.</Desc><SceneContent>Orphan.</SceneContent></SCENE>
</SCENES>
<CHAPTERS>
<CHAPTER><ID>1</ID><Title>Part one</Title><SectionStart>1</SectionStart><Type>0</Type><Scenes></Scenes></CHAPTER>
<CHAPTER><ID>2</ID><Title>Chapter one</Title><Type>0</Type><Scenes><ScID>10</ScID><ScID>11</ScID></Scenes></CHAPTER>
<CHAPTER><ID>3</ID><Title>Scratch notes</Title><Type>1</Type><Desc>Internal.</Desc><Scenes></Scenes></CHAPTER>
</CHAPTERS>
<PROJECTNOTES><PROJECTNOTE><ID>1</ID><Title>Ideas</Title><Desc>A bigger boat.</Desc></PROJECTNOTE></PROJECTNOTES>
</YWRITER7>`;

const utf16 = (text: string): Uint8Array => {
  const buf = new Uint8Array(text.length * 2 + 2);
  buf[0] = 0xff;
  buf[1] = 0xfe;
  for (let i = 0; i < text.length; i += 1) {
    buf[2 + i * 2] = text.charCodeAt(i) & 0xff;
    buf[3 + i * 2] = text.charCodeAt(i) >> 8;
  }
  return buf;
};

describe('sceneMarkup', () => {
  it('converts [i], [b] and [hN], and counts other tags', () => {
    const out = sceneMarkup('[i]it[/i] [b]bd[/b] [h2]Head[/h2] [u]u[/u]');
    expect(out.body).toBe('_it_ **bd** ## Head u');
    expect(out.dropped).toBe(1);
  });

  it('keeps literal prose from becoming Markdown, while yWriter markup still does', () => {
    const out = sceneMarkup('*not emphasis* [i]yes[/i]\n# not a heading\n1. not a list [broken');
    expect(out.body).toBe('\\*not emphasis\\* _yes_\n\\# not a heading\n1\\. not a list \\[broken');
    expect(out.dropped).toBe(0);
  });
});

describe('readYw7', () => {
  const read = readYw7(new TextEncoder().encode(FIXTURE));
  it('reads the fixture', () => {
    expect(read.ok).toBe(true);
  });
  const value = read.ok ? read.value : undefined;
  it('builds the part with its chapter and scenes', () => {
    expect(value?.parts.length).toBe(2); // Part one + Unsorted
    const part = value?.parts[0];
    expect(part?.title).toBe('Part one');
    expect(part?.chapters[0]?.title).toBe('Chapter one');
    expect(part?.chapters[0]?.scenes.map((scene) => scene.title)).toEqual(['The Landing', 'The Inn']);
  });
  it('carries the declarations: pov, cast, day, duration', () => {
    const scene = value?.parts[0]?.chapters[0]?.scenes[0];
    expect(scene?.pov).toBe('Mara');
    expect(scene?.expectedPresent).toEqual(['Mara', 'Jonas', 'Compass']);
    expect(scene?.locations).toEqual(['The Harbour']);
    expect(scene?.dayOffset).toBe(4);
    expect(scene?.durationDays).toBe(2);
    expect(scene?.absoluteDay).toBeUndefined();
    expect(scene?.status).toBe('Draft');
    expect(scene?.keywords).toEqual(['arrival', 'storm']);
  });
  it('keeps clocks, dates and sub-day lengths as notes and losses', () => {
    const scene = value?.parts[0]?.chapters[0]?.scenes[0];
    expect(scene?.notes.some((line) => line.startsWith('Goal:'))).toBe(true);
    expect(scene?.notes.some((line) => line.includes('Time of day'))).toBe(true);
    expect(scene?.notes.some((line) => line.includes('Lasts:'))).toBe(true);
    const inn = value?.parts[0]?.chapters[0]?.scenes[1];
    expect(inn?.keywords).toContain('unused');
    expect(inn?.notes.some((line) => line.startsWith('When:'))).toBe(true);
    expect(inn?.absoluteDay).toBeTypeOf('number');
    expect(inn?.dayOffset).toBeUndefined();
    expect(value?.losses.map((loss) => loss.code)).toEqual(expect.arrayContaining(['clock-time', 'calendar-date', 'sub-day-duration']));
  });
  it('converts the markup', () => {
    const scene = value?.parts[0]?.chapters[0]?.scenes[0];
    expect(scene?.body).toContain('_ashore_');
    expect(scene?.body).toContain('**Later**');
    expect(scene?.body).toContain('# Part one');
  });
  it('keeps a synopsis as plain text while dropping yWriter formatting marks', () => {
    const xml = `<?xml version="1.0"?><YWRITER7><CHAPTERS><CHAPTER><ID>1</ID><Title>Chapter</Title><Scenes><ScID>1</ScID></Scenes></CHAPTER></CHAPTERS><SCENES><SCENE><ID>1</ID><Title>Scene</Title><Desc>[i]summary[/i] *literal*\n# not a heading</Desc><SceneContent>Body.</SceneContent></SCENE></SCENES></YWRITER7>`;
    const result = readYw7(new TextEncoder().encode(xml));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.parts[0]?.chapters[0]?.scenes[0]?.synopsis).toBe('summary *literal*\n# not a heading');
  });

  it('keeps notes and to-do scenes distinct from unused scenes', () => {
    const xml = `<?xml version="1.0"?><YWRITER7><CHAPTERS><CHAPTER><ID>1</ID><Title>Chapter</Title><Scenes><ScID>1</ScID><ScID>2</ScID></Scenes></CHAPTER></CHAPTERS><SCENES><SCENE><ID>1</ID><Title>Note</Title><Unused>-1</Unused><Fields><Field_SceneType>1</Field_SceneType></Fields><SceneContent>Note.</SceneContent></SCENE><SCENE><ID>2</ID><Title>Todo</Title><Unused>-1</Unused><Fields><Field_SceneType>2</Field_SceneType></Fields><SceneContent>Todo.</SceneContent></SCENE></SCENES></YWRITER7>`;
    const result = readYw7(new TextEncoder().encode(xml));
    expect(result.ok).toBe(true);
    if (result.ok) {
      const scenes = result.value.parts.flatMap((part) => part.chapters.flatMap((chapter) => chapter.scenes));
      expect(scenes[0]?.keywords).toContain('notes');
      expect(scenes[1]?.keywords).toContain('to-do');
      expect(result.value.losses.filter((loss) => loss.subject === 'unused-scene').map((loss) => loss.detail)).toEqual(['notes', 'to-do']);
    }
  });

  it('reports a long note or codex field it cannot keep whole', () => {
    const long = 'x'.repeat(50_001);
    const xml = `<?xml version="1.0"?><YWRITER7><CHARACTERS><CHARACTER><ID>1</ID><Title>Mara</Title><Bio>${long}</Bio></CHARACTER></CHARACTERS><CHAPTERS><CHAPTER><ID>1</ID><Title>Chapter</Title><Scenes><ScID>1</ScID></Scenes></CHAPTER></CHAPTERS><SCENES><SCENE><ID>1</ID><Title>Scene</Title><SceneContent>Body.</SceneContent><Notes>${long}</Notes></SCENE></SCENES></YWRITER7>`;
    const result = readYw7(new TextEncoder().encode(xml));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const truncated = result.value.losses.filter((loss) => loss.subject === 'truncated-notes');
    expect(truncated.map((loss) => loss.detail)).toEqual(expect.arrayContaining(['biography', 'notes']));
    expect(truncated).toHaveLength(2);
  });


  it('normalizes over-limit chapter and scene titles and reports the loss', () => {
    const longScene = `${'s'.repeat(201)}`;
    const longChapter = `${'c'.repeat(205)}`;
    const xml = `<?xml version="1.0"?><YWRITER7><SCENES><SCENE><ID>1</ID><Title>${longScene}</Title><SceneContent>Body.</SceneContent></SCENE></SCENES><CHAPTERS><CHAPTER><ID>1</ID><Title>${longChapter}</Title><Scenes><ScID>1</ScID></Scenes></CHAPTER></CHAPTERS></YWRITER7>`;
    const result = readYw7(new TextEncoder().encode(xml));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const chapter = result.value.parts[0]?.chapters[0];
    expect([...chapter?.title ?? '']).toHaveLength(200);
    expect([...chapter?.scenes[0]?.title ?? '']).toHaveLength(200);
    expect(result.value.losses.filter((loss) => loss.subject === 'truncated-title')).toHaveLength(2);
  });

  it('reads UTF-16', () => {
    const utf16Read = readYw7(utf16(FIXTURE));
    expect(utf16Read.ok).toBe(true);
    if (utf16Read.ok) expect(utf16Read.value.parts[0]?.title).toBe('Part one');
  });
  it('reads the codex and the research', () => {
    expect(value?.codex.map((row) => row.name)).toEqual(['Mara', 'Jonas', 'The Harbour', 'Compass']);
    const mara = value?.codex[0];
    expect(mara?.aliases).toEqual(['The Rider']);
    expect(mara?.page.body).toContain('# Mara');
    expect(value?.research.map((doc) => doc.title)).toEqual(['Scratch notes', 'Ideas', 'yWriter project']);
    expect(value?.research[2]?.body).toContain('Title: Demo');
    expect(value?.research[2]?.body).toContain('Word target deadline: 2020-04-30');
    expect(value?.project).toEqual({ title: 'Demo', author: 'A. Writer', wordTarget: 50000, wordTargetDeadline: '2020-04-30' });
  });
  it('counts dropped markup in every marked-up field', () => {
    const marked = `<?xml version="1.0"?><YWRITER7>
<CHARACTERS><CHARACTER><ID>1</ID><Title>Mara</Title><Bio>[u]bio[/u]</Bio><Goals>[x]goal[/x]</Goals><Notes>[u]notes[/u]</Notes></CHARACTER></CHARACTERS>
<LOCATIONS><LOCATION><ID>1</ID><Title>Harbour</Title><Notes>[u]place[/u]</Notes></LOCATION></LOCATIONS>
<ITEMS><ITEM><ID>1</ID><Title>Compass</Title><Bio>[x]item[/x]</Bio></ITEM></ITEMS>
<SCENES><SCENE><ID>1</ID><Title>Scene</Title><Desc>[u]summary[/u]</Desc><SceneContent>[u]body[/u]</SceneContent><Goal>[x]goal[/x]</Goal><Conflict>[u]conflict[/u]</Conflict><Outcome>[x]outcome[/x]</Outcome></SCENE></SCENES>
<CHAPTERS><CHAPTER><ID>1</ID><Title>Chapter</Title><Scenes><ScID>1</ScID></Scenes></CHAPTER></CHAPTERS>
<PROJECTNOTES><PROJECTNOTE><ID>1</ID><Title>Note</Title><Desc>[u]project[/u]</Desc></PROJECTNOTE></PROJECTNOTES>
</YWRITER7>`;
    const out = readYw7(new TextEncoder().encode(marked));
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const underline = out.value.losses.find((loss) => loss.code === 'markup-underline');
    const unknown = out.value.losses.find((loss) => loss.code === 'markup-tag');
    expect(underline?.count).toBe(7);
    expect(unknown?.count).toBe(4);
    const scene = out.value.parts[0]?.chapters[0]?.scenes[0];
    expect(scene?.synopsis).toBe('summary');
    expect(scene?.body).toBe('body');
    expect(scene?.notes.join('\n')).toContain('goal');
    expect(out.value.codex[0]?.page.body).toContain('bio');
    expect(out.value.research[0]?.body).toContain('project');
  });

  it('reads a calendar date in year 0049 as year 49', () => {
    const xml = `<?xml version="1.0"?><YWRITER7><CHAPTERS><CHAPTER><ID>1</ID><Title>Chapter</Title><Scenes><ScID>1</ScID></Scenes></CHAPTER></CHAPTERS><SCENES><SCENE><ID>1</ID><Title>Scene</Title><SpecificDateTime>0049-03-02 10:00</SpecificDateTime><SceneContent>Body.</SceneContent></SCENE></SCENES></YWRITER7>`;
    const result = readYw7(new TextEncoder().encode(xml));
    expect(result.ok).toBe(true);
    if (result.ok) {
      const year49 = new Date(0);
      year49.setUTCFullYear(49, 2, 2);
      expect(result.value.parts[0]?.chapters[0]?.scenes[0]?.absoluteDay).toBe(Math.floor(year49.getTime() / 86_400_000));
    }
  });

  it('reports a scene body too long for one scene instead of dropping it silently', () => {
    const longBody = `${'a'.repeat(1_000_000)} gone`;
    const xml = `<?xml version="1.0"?><YWRITER7><CHAPTERS><CHAPTER><ID>1</ID><Title>Chapter</Title><Scenes><ScID>1</ScID></Scenes></CHAPTER></CHAPTERS><SCENES><SCENE><ID>1</ID><Title>Scene</Title><SceneContent>${longBody}</SceneContent></SCENE></SCENES></YWRITER7>`;
    const result = readYw7(new TextEncoder().encode(xml));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.parts[0]?.chapters[0]?.scenes[0]?.body).toHaveLength(1_000_000);
    expect(result.value.losses.some((loss) => loss.subject === 'truncated-body' && loss.title === 'Scene')).toBe(true);
  });

  it('keeps scene notes when a notes chapter becomes Research', () => {
    const xml = `<?xml version="1.0"?><YWRITER7><CHAPTERS><CHAPTER><ID>1</ID><Title>Notes</Title><ChapterType>1</ChapterType><Scenes><ScID>1</ScID></Scenes></CHAPTER></CHAPTERS><SCENES><SCENE><ID>1</ID><Title>Scene</Title><SceneContent>Body.</SceneContent><Notes>Keep this note.</Notes></SCENE></SCENES></YWRITER7>`;
    const result = readYw7(new TextEncoder().encode(xml));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.research[0]?.body).toContain('Keep this note.');
  });

  it('refuses a non-yw7 file and an empty one', () => {
    expect(readYw7(new TextEncoder().encode('<root/>'))).toEqual({ ok: false, error: { kind: 'not-yw7' } });
    const empty = readYw7(new TextEncoder().encode('<YWRITER7/>'));
    expect(empty).toEqual({ ok: false, error: { kind: 'empty' } });
  });
});
