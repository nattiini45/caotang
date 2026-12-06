// @vitest-environment node

import { beforeEach, describe, expect, it } from 'vitest';

import { activateEnglish } from '../src/i18n/runtime.js';
import { manuscriptImportHandlers } from '../src/components/ManuscriptImport.js';

describe('manuscript import handlers when their module cannot load', () => {
  beforeEach(() => activateEnglish());

  const setup = () => {
    const reports: { text: string; tone?: string }[] = [];
    const handlers = manuscriptImportHandlers(
      { report: (entry) => reports.push(entry), scriptBridge: null },
      () => Promise.reject(new Error('Failed to fetch dynamically imported module')),
    );
    return { reports, handlers };
  };

  it('shows the file error the reader would have shown', async () => {
    const { reports, handlers } = setup();
    await handlers.openText(new File(['text'], 'draft.txt'));
    expect(reports).toHaveLength(1);
    expect(reports[0]?.tone).toBe('error');
    expect(reports[0]?.text).toContain('draft.txt');
    expect(reports[0]?.text).toContain('could not be read: Failed to fetch dynamically imported module');
  });

  it('shows the folder error for a folder pick', async () => {
    const { reports, handlers } = setup();
    await handlers.pickScrivenerFolder();
    expect(reports).toEqual([{ text: 'The Scrivener project folder could not be read: Failed to fetch dynamically imported module', tone: 'error' }]);
  });
});
