// @vitest-environment jsdom

/**
 * The hall chooser's code is a download of its own (halls.md §5.3). When it fails, Home shows the notice beside the form and releases the
 * project rows below it at once. The chooser is mocked to fail as a failed download does, so this is about Home's own boundary and nothing
 * else; the browser suite refuses the real request.
 */
import { act } from 'react';
import type { RuntimeStore } from '@caotang/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Home } from '../src/components/Home.js';
import { ChunkLoadError } from '../src/components/lazy-view.js';
import { DEFAULT_SETTINGS } from '../src/app/settings.js';
import type { AppServices } from '../src/app/services.js';
import { listProjects, type ProjectSummary } from '../src/app/lifecycle.js';
import { setupView } from './support/dom.js';

vi.mock('../src/app/lifecycle.js', () => ({
  answerFolderDiffers: vi.fn(), completeEncodingReview: vi.fn(), completeRecovery: vi.fn(), createProject: vi.fn(),
  exportStoredBundle: vi.fn(), imageDropNotice: () => [], hookNotice: () => [], importBundle: vi.fn(), listProjects: vi.fn(),
  openFolder: vi.fn(), openElsewhere: vi.fn(), openProject: vi.fn(), peekLeaveSuggestion: () => null,
  removeProject: vi.fn(), takeLeaveSuggestion: vi.fn(),
}));
vi.mock('../src/app/folder-memory.js', () => ({ rememberedFolder: vi.fn(), folderWithPermission: vi.fn() }));
vi.mock('../src/components/LazySettings.js', () => ({ Settings: () => null }));
vi.mock('../src/halls/hall-chooser-lazy.js', () => ({
  HallChooser: () => {
    throw new ChunkLoadError(new Error('Failed to fetch dynamically imported module'));
  },
}));

const services = {
  settings: { current: () => DEFAULT_SETTINGS, subscribe: () => () => undefined },
  providers: { resolveForRole: () => undefined },
} as unknown as AppServices;

const view = setupView({ stubs: ['matchMedia'] });

beforeEach(() => {
  vi.mocked(listProjects).mockResolvedValue([{ id: 'p', name: 'Harbour', documents: 1, words: 2 } as ProjectSummary]);
});
afterEach(() => { vi.useRealTimers(); });

describe('the hall chooser when its own code cannot be loaded', () => {
  it('shows the notice beside the form and releases the project rows at once', async () => {
    await view.render(<Home store={{} as RuntimeStore} services={services} onOpened={vi.fn()} onRunDemo={vi.fn()} demoOpening={false} notices={[]} />);
    await act(async () => { await Promise.resolve(); });
    expect(view.host.querySelector('.project-list')!.hasAttribute('data-held')).toBe(false);
    const notice = view.host.querySelector('.new-project [role="alert"]');
    expect(notice?.textContent).toContain('What are you writing? could not be loaded');
    expect(notice?.textContent).toContain('Try again');
  });
});
