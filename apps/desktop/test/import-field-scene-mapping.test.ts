/**
 * Field mappings into coherence scene metadata (issue #392): a source field the writer sends to POV or day becomes the document's
 * scene declaration, and values the target cannot hold are named in the preview's losses instead of disappearing.
 */
import { describe, expect, it } from 'vitest';

import { NO_EDITS, sceneMappingLosses, type CommitInput, type PreviewNode, type PreviewPlan } from '../src/import-preview/model.js';
import { commitOf, setupImportPreview } from './support/import-preview.js';

setupImportPreview();

const scene = (fields: PreviewNode['fields']): PreviewNode => ({ id: 'scene', role: 'scene', title: 'Arrival', startBlock: 0, endBlock: 0, words: 1, body: 'Text.', fields });

function plan(node: PreviewNode): PreviewPlan {
  return { blocks: [], markers: [], tree: [node], counts: { words: 1, parts: 0, chapters: 0, scenes: 1, images: 0, comments: 0, footnotes: 0 }, losses: [], flags: [] };
}

/** The scene declaration a commit of this node under this field mapping writes on its document. */
const sceneMetaOf = (node: PreviewNode, mapping: CommitInput['mapping']): unknown => commitOf(plan(node), { mapping }).params.nodes.find((written) => written.type === 'document')?.sceneMeta;

describe('POV and day field mapping', () => {
  it.each([
    { name: 'writes mapped POV and day values into the document scene declarations', node: scene({ 'POV character': 'Mara', 'Story day': '3' }), mapping: { 'POV character': 'pov', 'Story day': 'day' }, expected: { pov: 'Mara', dayOffset: 3 } },
    { name: 'lets an explicit field mapping replace reader-supplied scene declarations', node: { ...scene({ 'POV character': 'Mara' }), sceneMeta: { pov: 'Ilena', dayOffset: 8 } }, mapping: { 'POV character': 'pov' }, expected: { pov: 'Mara', dayOffset: 8 } },
    { name: 'does not keep a reader-supplied day when the writer maps an invalid day field over it', node: { ...scene({ 'Story day': 'tomorrow' }), sceneMeta: { dayOffset: 8 } }, mapping: { 'Story day': 'day' }, expected: undefined },
    { name: 'leaves an invalid day out of the commit instead of making the import fail', node: scene({ 'Story day': 'tomorrow' }), mapping: { 'Story day': 'day' }, expected: undefined },
  ] satisfies { name: string; node: PreviewNode; mapping: CommitInput['mapping']; expected: unknown }[])('$name', ({ node, mapping, expected }) => {
    // toEqual(undefined) passes only for undefined, as toBeUndefined does.
    expect(sceneMetaOf(node, mapping)).toEqual(expected);
  });

  it('names an unknown POV and an invalid day in the losses report', () => {
    const node = scene({ 'POV character': 'Mara', 'Story day': 'tomorrow' });
    const losses = sceneMappingLosses([node], NO_EDITS, { 'POV character': 'pov', 'Story day': 'day' }, [], [], {});
    expect(losses).toEqual([
      { message: 'POV “Mara” is not in the codex, so it stays out of the import.' },
      { message: 'Day “tomorrow” is not a whole number of days, so it stays out of the import.' },
    ]);
  });

  it('accepts a POV by an existing entry alias or by a codex row this import adds', () => {
    const existing = scene({ 'POV character': 'Mar' });
    expect(sceneMappingLosses([existing], NO_EDITS, { 'POV character': 'pov' }, [{ id: 'c1', name: 'Mara', aliases: ['Mar'] }], [], {})).toEqual([]);
    const imported = scene({ 'POV character': 'Mara' });
    expect(sceneMappingLosses([imported], NO_EDITS, { 'POV character': 'pov' }, [], [{ id: 'row', name: 'Mara', type: 'character' }], {})).toEqual([]);
  });

  it('matches an existing entry id exactly while matching names case-insensitively', () => {
    const exact = scene({ 'POV character': 'c1' });
    expect(sceneMappingLosses([exact], NO_EDITS, { 'POV character': 'pov' }, [{ id: 'c1', name: 'Mara' }], [], {})).toEqual([]);
    const wrongCase = scene({ 'POV character': 'C1' });
    expect(sceneMappingLosses([wrongCase], NO_EDITS, { 'POV character': 'pov' }, [{ id: 'c1', name: 'Mara' }], [], {})).toEqual([
      { message: 'POV “C1” is not in the codex, so it stays out of the import.' },
    ]);
  });

  it('does not treat a skipped codex row as validation for a POV', () => {
    const node = scene({ 'POV character': 'Mara' });
    const losses = sceneMappingLosses([node], NO_EDITS, { 'POV character': 'pov' }, [], [{ id: 'row', name: 'Mara', type: 'character', initialAction: 'skip' }], {});
    expect(losses).toEqual([{ message: 'POV “Mara” is not in the codex, so it stays out of the import.' }]);
  });

  it('does not treat a row renamed to an empty name as validation for a POV', () => {
    const node = scene({ 'POV character': 'Mara' });
    const losses = sceneMappingLosses([node], NO_EDITS, { 'POV character': 'pov' }, [], [{ id: 'row', name: 'Mara', type: 'character' }], { row: { action: 'rename', name: '' } });
    expect(losses).toEqual([{ message: 'POV “Mara” is not in the codex, so it stays out of the import.' }]);
  });

  it('names a reader-supplied POV the codex cannot validate, unless a field mapping replaces it', () => {
    const node = { ...scene({ 'POV character': 'Mara' }), sceneMeta: { pov: 'Nobody' } };
    expect(sceneMappingLosses([node], NO_EDITS, {}, [{ id: 'c1', name: 'Mara' }], [], {})).toEqual([
      { message: 'POV “Nobody” is not in the codex, so it stays out of the import.' },
    ]);
    expect(sceneMappingLosses([node], NO_EDITS, { 'POV character': 'pov' }, [{ id: 'c1', name: 'Mara' }], [], {})).toEqual([]);
  });

  it('names further POV and day values a singular scene field cannot keep', () => {
    const node = scene({ 'POV character': ['Mara', 'Ilena'], 'Story day': '3, 4' });
    const losses = sceneMappingLosses([node], NO_EDITS, { 'POV character': 'pov', 'Story day': 'day' }, [{ id: 'c1', name: 'Mara' }], [], {});
    expect(losses).toEqual([
      { message: 'POV “Ilena” stays out because a scene keeps one point of view.' },
      { message: 'Day “4” stays out because a scene keeps one day.' },
    ]);
  });

  it('does not report values on a document the writer excluded', () => {
    const node = scene({ 'POV character': 'Nobody' });
    const edits = { ...NO_EDITS, excluded: ['scene'] };
    expect(sceneMappingLosses([node], edits, { 'POV character': 'pov' }, [], [], {})).toEqual([]);
  });

  it('counts repeated unmapped values once each in the losses report', () => {
    const nodes = [scene({ 'POV character': 'Mara' }), { ...scene({ 'POV character': 'Mara' }), id: 'scene-2' }];
    expect(sceneMappingLosses(nodes, NO_EDITS, { 'POV character': 'pov' }, [], [], {})).toEqual([
      { message: 'POV “Mara” is not in the codex, so it stays out of the import.', count: 2 },
    ]);
  });
});
