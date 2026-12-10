/**
 * The Highland preview source (issue #284): the shared preview over the Worker's Highland read. The Fountain structure becomes
 * screenplay documents under their sections, the assets ride along (placed ones in their scene, unplaced ones in a Pictures
 * chapter), and the commit is one binder.importTree with the document kind. The reader itself is covered in
 * packages/import-highland and the Worker dispatch in import-highland-session.test.ts.
 */
import { describe, expect, it } from 'vitest';

import { COMMAND_REGISTRY } from '@caotang/bus';

import { NO_EDITS, initialSettings, type ImportPreviewSource, type PreviewPlan } from '../src/import-preview/model.js';
import { HIGHLAND_OPTIONS, highlandPreviewSource } from '../src/import-preview/highland-source.js';
import { textZip } from '../../../packages/import-read/test/zip-fixtures.js';
import { chosenPictures, commitOf, importProject, setupImportPreview } from './support/import-preview.js';

setupImportPreview();

const SCRIPT = [
  'Title: The Landing',
  '',
  '# Act One',
  '',
  'INT. HARBOUR - DAY',
  '',
  'Mara watches the ferry. ![map](assets/referenced.png)',
  '',
  'EXT. ROCKS - NIGHT',
  '',
  'The lamp turns.',
].join('\n');

function package_(extra: Record<string, string> = {}): Uint8Array {
  return textZip({
    'text.fountain': SCRIPT,
    'info.json': JSON.stringify({ title: 'The Landing' }),
    'assets/referenced.png': 'placed-picture-bytes',
    'assets/unplaced.png': 'unplaced-picture-bytes',
    'bin/trashed.fountain': 'INT. DELETED - DAY',
    ...extra,
  });
}

async function loaded(bytes: Uint8Array, fileName = 'story.highland'): Promise<ImportPreviewSource> {
  const source = highlandPreviewSource(fileName, bytes);
  await source.load?.(() => undefined, new AbortController().signal);
  return source;
}

function planOf(source: ImportPreviewSource): PreviewPlan {
  return source.plan(initialSettings(source.chips(), source.options()), NO_EDITS.overrides);
}

describe('the Highland preview source', () => {
  it('makes screenplay documents under their sections, and reports the bin as a loss', async () => {
    const source = await loaded(package_());
    const plan = planOf(source);
    expect(plan.counts.scenes).toBeGreaterThanOrEqual(2);
    expect(plan.losses.some((loss) => loss.message.startsWith('bin/'))).toBe(true);
    // Every scene node carries the screenplay kind; the sections are folders.
    const kinds: string[] = [];
    const walk = (nodes: readonly { role: string; kind?: string; children?: readonly unknown[] }[]): void => {
      for (const node of nodes) {
        if (node.role === 'scene') kinds.push(node.kind ?? 'prose');
        walk((node.children ?? []) as typeof nodes);
      }
    };
    walk(plan.tree);
    expect(kinds.length).toBeGreaterThan(0);
    expect(kinds.every((kind) => kind === 'screenplay')).toBe(true);
    expect(source.metadata?.().title).toBe('The Landing');
  });

  it('commits one binder.importTree whose documents carry the screenplay kind and whose pictures ride along', async () => {
    const source = await loaded(package_());
    const plan = planOf(source);
    const commit = commitOf(plan, { pictures: chosenPictures(source) });
    const documents = commit.params.nodes.filter((node) => node.type === 'document');
    expect(documents.length).toBeGreaterThan(0);
    expect(documents.every((node) => node.kind === 'screenplay')).toBe(true);
    // Both the placed and the unplaced picture are imported, under the source's own tokens rather than their archive paths.
    expect(commit.pictures.map((picture) => picture.ref).sort()).toEqual(['import:highland-image-0', 'import:highland-image-1']);
    // The placed picture's ref was rewritten into its scene's body; the unplaced one sits in a Pictures chapter.
    const bodies = commit.params.nodes.map((node) => node.body ?? '').join('\n');
    expect(bodies).toContain('](import:highland-image-0)');
    expect(bodies).toContain('](import:highland-image-1)');
    expect(bodies).not.toContain('](assets/');
  });

  it('gives a picture whose path holds spaces a token the command accepts, and keeps the path as its name', async () => {
    const script = ['INT. ROOM - DAY', '', 'Mara looks. ![the map](assets/harbour map, final.png)'].join('\n');
    const source = await loaded(textZip({ 'text.fountain': script, 'assets/harbour map, final.png': 'picture-bytes' }));
    const plan = planOf(source);
    const commit = commitOf(plan, { pictures: chosenPictures(source) });
    expect(commit.pictures.map((picture) => picture.ref)).toEqual(['import:highland-image-0']);
    expect(source.pictures?.()[0]?.name).toBe('harbour map, final.png');
    const bodies = commit.params.nodes.map((node) => node.body ?? '').join('\n');
    expect(bodies).toContain('![the map](import:highland-image-0)');
    // The command's own validation takes the whole batch: a path-shaped ref with a space would refuse it.
    expect(COMMAND_REGISTRY['binder.importTree'].descriptor.validate(commit.params, importProject() as never).ok).toBe(true);
  });

  it('keeps the words of a picture the package does not carry, names it, and leaves no import token behind', async () => {
    const script = ['INT. ROOM - DAY', '', 'Mara looks. ![the map](assets/missing.png)', '', 'She waits. ![the lamp](../assets/referenced.png)'].join('\n');
    const source = await loaded(textZip({ 'text.fountain': script, 'assets/referenced.png': 'placed-picture-bytes' }));
    const plan = planOf(source);
    const commit = commitOf(plan, { pictures: chosenPictures(source) });
    const bodies = commit.params.nodes.map((node) => node.body ?? '').join('\n');
    // The missing picture's alt text stays; no ref that resolves to nothing is written into the screenplay.
    expect(bodies).toContain('Mara looks. the map');
    expect(bodies).not.toContain('import:assets/missing.png');
    expect(plan.losses.some((loss) => loss.message.includes('assets/missing.png'))).toBe(true);
    // `../assets/` reaches the same folder, so that picture is placed in its scene rather than treated as unplaced.
    expect(bodies).toContain('She waits. ![the lamp](import:highland-image-0)');
    expect(bodies).not.toContain('../assets/');
    expect(commit.params.nodes.some((node) => node.title === 'Pictures')).toBe(false);
  });

  it('takes the picture references out of the bodies when the pictures option is off, and says so', async () => {
    const source = await loaded(package_());
    const base = initialSettings(source.chips(), source.options());
    const off = { ...base, options: { ...base.options, [HIGHLAND_OPTIONS.pictures]: false } };
    const plan = source.plan(off, NO_EDITS.overrides);
    const bodies = plan.tree.map((node) => JSON.stringify(node)).join('\n');
    // No reference survives, the Pictures chapter is not made, and the count says none are coming in.
    expect(bodies).not.toContain('import:highland-image-');
    expect(bodies).toContain('Mara watches the ferry. map');
    expect(plan.tree.some((node) => node.title === 'Pictures')).toBe(false);
    expect(plan.counts.images).toBe(0);
    expect(plan.losses.some((loss) => loss.message.includes('left out, as you chose'))).toBe(true);
    const commit = commitOf(plan, { pictures: chosenPictures(source) });
    expect(commit.pictures).toEqual([]);
    expect(COMMAND_REGISTRY['binder.importTree'].descriptor.validate(commit.params, importProject() as never).ok).toBe(true);
  });

  it('leaves the pictures out when the pictures option is off', async () => {
    const source = await loaded(package_());
    const plan = planOf(source);
    const settings = initialSettings(source.chips(), source.options());
    const commit = commitOf(plan);
    expect(commit.pictures).toEqual([]);
    expect(settings.options[source.picturesOption ?? '']).toBe(true);
  });

  it('refuses a package with no script, without throwing', async () => {
    const source = highlandPreviewSource('empty.highland', textZip({ 'info.json': '{}' }));
    await expect(source.load?.(() => undefined, new AbortController().signal)).rejects.toThrow();
  });
});
