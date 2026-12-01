import { describe, expect, it, vi } from 'vitest';

import { openNovelCrafterZip } from '../src/components/novelcrafter-picker.js';

describe('the NovelCrafter picker (#292)', () => {
  it('reports a manuscript read failure against the manuscript, not the codex zip', async () => {
    const zip = new File([new Uint8Array([1, 2, 3])], 'codex.zip', { type: 'application/zip' });
    const manuscript = new File(['# Chapter One'], 'novel.md', { type: 'text/markdown' });
    const failure = new Error('the file went away');
    vi.spyOn(manuscript, 'arrayBuffer').mockRejectedValue(failure);
    const report = vi.fn();
    const failed = vi.fn();

    await openNovelCrafterZip([zip, manuscript], report, failed);

    expect(report).not.toHaveBeenCalled();
    expect(failed).toHaveBeenCalledWith(manuscript, failure);
  });
});
