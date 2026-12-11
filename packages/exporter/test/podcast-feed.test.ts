/**
 * The podcast feed (`podcast-rss`, av-script.md §5): RSS 2.0 with the itunes and podcastindex namespaces, one
 * file per compile, an item per published episode that carries all three enclosure fields. The six
 * Apple-required channel tags are the checklist — a missing one is named in the compile log — and the draft
 * rule applies: no `publishedAt`, no item.
 */

import { describe, expect, it } from 'vitest';
import { addDocument, addFolder, nodeById, type ProjectState, type TreeNode } from '@caotang/store';

import { COMPILED_AT, OPENED, makeProject } from './fixture.js';
import { exporterRig, logRows, type ExporterRig } from './rig.js';

const SHOW = 'n_SHOW00001';
const EP1 = 'n_EPISODE01';
const EP2 = 'n_EPISODE02';
const EP3 = 'n_EPISODE03';

/** A timed episode body: two segments of declared durations. */
const EP1_BODY = '## Cold open\n\nELENA: The ferry is late. [1:00]\n\n## The count\n\nNARRATOR: He counted the ships. [1:30]';
const EP2_BODY = '## Only outro\n\nELENA: Goodnight. [0:30]';
const EP3_BODY = 'NARRATOR: Not ready.';

/** A node the test project holds, by id. */
function node(state: ProjectState, id: string): TreeNode {
  const found = nodeById(state, id);
  if (found === undefined) throw new Error(`no node ${id}`);
  return found;
}

/** The prose fixture (`rig.ts`) with a show of three episodes: one published with a full enclosure, one without audioBytes, one a draft. */
function showRig(): ExporterRig {
  const state = makeProject();
  addFolder(state, { parentId: 'manuscript', title: 'The Rock Hour', now: OPENED, id: SHOW });
  addDocument(state, { parentId: SHOW, title: 'The Ferry', body: EP1_BODY, now: OPENED, id: EP1, kind: 'av-script' });
  addDocument(state, { parentId: SHOW, title: 'The Outro', body: EP2_BODY, now: OPENED, id: EP2, kind: 'av-script' });
  addDocument(state, { parentId: SHOW, title: 'A Draft', body: EP3_BODY, now: OPENED, id: EP3, kind: 'av-script' });
  Object.assign(node(state, SHOW), {
    kind: 'show',
    synopsis: 'Nine years on the rock.',
    showMeta: {
      description: 'A keeper alone on the rock.',
      language: 'en',
      explicit: false,
      category: 'Arts',
      link: 'https://example.com/show',
      fundingUrl: 'https://example.com/fund',
    },
  });
  Object.assign(node(state, EP1), {
    publish: { publishedAt: '2026-11-15T12:00:00Z' },
    episodeMeta: {
      audioUrl: 'https://cdn.example.com/ep1.mp3',
      audioBytes: 3200000,
      audioMime: 'audio/mpeg',
      episode: 4,
      season: 2,
      episodeType: 'full',
      transcriptUrl: 'https://example.com/ep1.md',
      chaptersUrl: 'https://example.com/ep1.json',
    },
  });
  // Missing audioBytes: the enclosure checklist leaves it out.
  Object.assign(node(state, EP2), {
    publish: { publishedAt: '2026-11-10T09:00:00Z' },
    episodeMeta: { audioUrl: 'https://cdn.example.com/ep2.mp3', audioMime: 'audio/mpeg' },
  });
  node(state, EP3).episodeMeta = { audioUrl: 'https://cdn.example.com/ep3.mp3', audioBytes: 1000, audioMime: 'audio/mpeg' };
  return exporterRig({ state });
}

/** Dispatches the feed through the bus port under a recipe the manifest holds, for the nodes it names. */
function compileFeed(r: ExporterRig, includeRootIds: readonly string[] = [SHOW], recipeName = 'Podcast') {
  r.state.manifest.recipes = [{ name: recipeName, includeRootIds: [...includeRootIds], format: 'podcast-rss' }];
  return r.exporter.commandPort().compile(r.state, {
    selection: { kind: 'nodes', includeRootIds },
    format: 'podcast-rss',
    recipeName,
    at: COMPILED_AT,
  });
}

/** The feed the queue wrote, and the notes of the compile log's last row. */
async function writtenFeed(r: ExporterRig): Promise<{ readonly xml: string; readonly notes: readonly string[] }> {
  await r.exporter.idle();
  const xml = r.fs.snapshot()['exports/The Rock Hour.rss.xml'];
  if (xml === undefined) throw new Error('no feed written');
  return { xml, notes: (logRows(r.fs).at(-1)?.['notes'] ?? []) as string[] };
}

describe('the podcast feed', () => {
  it('writes one RSS file with the channel tags, an item per published episode with a full enclosure', async () => {
    const r = showRig();
    await r.exporter.ready();
    const outcome = compileFeed(r);
    const { xml, notes } = await writtenFeed(r);
    expect(outcome.digest.output).toBe('exports/The Rock Hour.rss.xml');
    expect(xml).toContain('xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"');
    expect(xml).toContain('xmlns:podcast="https://podcastindex.org/namespace/1.0"');
    // Channel: the six required tags.
    expect(xml).toContain('<title>The Rock Hour</title>');
    expect(xml).toContain('<link>https://example.com/show</link>');
    expect(xml).toContain('<description>A keeper alone on the rock.</description>');
    expect(xml).toContain('<language>en</language>');
    expect(xml).toContain('<itunes:category text="Arts"/>');
    expect(xml).toContain('<itunes:explicit>false</itunes:explicit>');
    expect(xml).toContain('<podcast:funding url="https://example.com/fund">Support the show</podcast:funding>');
    // One item: EP2 has no audioBytes, EP3 is a draft.
    expect((xml.match(/<item>/g) ?? []).length).toBe(1);
    expect(xml).toContain('<title>The Ferry</title>');
    expect(xml).toContain('<enclosure url="https://cdn.example.com/ep1.mp3" length="3200000" type="audio/mpeg"/>');
    expect(xml).toContain('<guid isPermaLink="false">n_EPISODE01</guid>');
    expect(xml).toContain('<pubDate>Sun, 15 Nov 2026 12:00:00 GMT</pubDate>');
    expect(xml).toContain('<itunes:duration>150</itunes:duration>');
    expect(xml).toContain('<itunes:episode>4</itunes:episode>');
    expect(xml).toContain('<itunes:season>2</itunes:season>');
    expect(xml).toContain('<itunes:episodeType>full</itunes:episodeType>');
    expect(xml).toContain('<podcast:transcript url="https://example.com/ep1.md" language="en" type="text/markdown"/>');
    expect(xml).toContain('<podcast:chapters url="https://example.com/ep1.json" type="application/json+chapters"/>');
    expect(xml).toContain('<podcast:guid>n_SHOW00001</podcast:guid>');
    expect(notes.some((n) => n.includes('itunes:image'))).toBe(true);
    expect(notes.some((n) => n.includes('The Outro') && n.includes('audioBytes'))).toBe(true);
    expect(notes.some((n) => n.includes('A Draft') && n.includes('draft'))).toBe(true);
  });

  it('names every missing channel-required tag in the log', async () => {
    const r = showRig();
    await r.exporter.ready();
    Object.assign(node(r.state, SHOW), { showMeta: { link: 'https://example.com/show' }, synopsis: '' });
    compileFeed(r);
    const { xml, notes } = await writtenFeed(r);
    // RSS 2.0 requires <description>; the channel title stands in.
    expect(xml).toContain('<description>The Rock Hour</description>');
    expect(notes.some((n) => n.includes('description'))).toBe(true);
    expect(notes.some((n) => n.includes('language'))).toBe(true);
    expect(notes.some((n) => n.includes('itunes:image'))).toBe(true);
    expect(notes.some((n) => n.includes('itunes:category'))).toBe(true);
    expect(notes.some((n) => n.includes('itunes:explicit'))).toBe(true);
  });

  it('falls back to the project language when the show language is not a well-formed tag', async () => {
    const r = showRig();
    await r.exporter.ready();
    const show = node(r.state, SHOW);
    show.showMeta = { ...show.showMeta, language: 'english please' };
    compileFeed(r);
    const { xml, notes } = await writtenFeed(r);
    expect(xml).not.toContain('english please');
    expect(notes.some((n) => n.includes('not a well-formed tag'))).toBe(true);
  });

  it('refuses a compile when the show names no home link', async () => {
    const r = showRig();
    await r.exporter.ready();
    node(r.state, SHOW).showMeta = { description: 'No link here.' };
    expect(() => compileFeed(r)).toThrow('no home link');
  });

  it('refuses a selection whose episodes sit in more than one show', async () => {
    const r = showRig();
    await r.exporter.ready();
    addFolder(r.state, { parentId: 'manuscript', title: 'Second Show', now: OPENED, id: 'n_SHOW00002' });
    Object.assign(node(r.state, 'n_SHOW00002'), { kind: 'show', showMeta: { link: 'https://example.com/two' } });
    addDocument(r.state, { parentId: 'n_SHOW00002', title: 'Elsewhere', body: EP2_BODY, now: OPENED, id: 'n_EPISODE99', kind: 'av-script' });
    expect(() => compileFeed(r, ['manuscript'])).toThrow('more than one show');
  });

  it('keeps a leap-second publish date and skips a transcript whose address names no type', async () => {
    const r = showRig();
    await r.exporter.ready();
    const ep1 = node(r.state, EP1);
    ep1.publish = { publishedAt: '2016-12-31T23:59:60Z' };
    ep1.episodeMeta = { ...ep1.episodeMeta, transcriptUrl: 'https://example.com/transcript' };
    compileFeed(r);
    const { xml, notes } = await writtenFeed(r);
    expect(xml).toContain('<pubDate>Sun, 01 Jan 2017 00:00:00 GMT</pubDate>');
    expect(xml).not.toContain('podcast:transcript');
    expect(notes.some((n) => n.includes('podcast:transcript') && n.includes('The Ferry'))).toBe(true);
  });

  it('refuses a selection with no episode', async () => {
    const r = showRig();
    await r.exporter.ready();
    expect(() => compileFeed(r, ['research'], 'No eps')).toThrow('the selection holds no episode');
  });
});
