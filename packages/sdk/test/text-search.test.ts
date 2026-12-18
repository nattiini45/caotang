import { expect, it } from 'vitest';
import { openProject } from '../src/index.js';
import { folderBytes, LANDING, LANDING_BODY, setupFolder } from './fixture.js';

const folder = setupFolder('text-search');

it('finds passages through the Node folder harness without changing any file', async () => {
  await using project = await openProject({ root: folder.root, provider: 'mock' });
  const before = folderBytes(folder.root);
  const result = await project.call('text.search', { query: 'ferry', fields: ['body'] });
  expect(result.ok).toBe(true);
  if (result.ok) expect(result.value.data).toMatchObject({ total: 1, truncated: false, hits: [{ nodeId: LANDING, snippet: { text: LANDING_BODY } }] });
  expect(folderBytes(folder.root)).toEqual(before);
});
