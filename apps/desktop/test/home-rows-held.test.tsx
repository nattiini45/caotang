// @vitest-environment jsdom

/**
 * The project rows wait for the hall chooser above them (halls.md §5.3), and never longer than a few seconds: a chooser that does not
 * answer must not keep a writer from their projects. The chooser is mocked, so this is about Home's hold alone.
 */
import { act } from 'react';
import type { RuntimeStore } from '@caotang/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Home } from '../src/components/Home.js';
import { DEFAULT_SETTINGS } from '../src/app/settings.js';
import type { AppServices } from '../src/app/services.js';
import { listProjects, type ProjectSummary } from '../src/app/lifecycle.js';
import { setupView } from './support/dom.js';

let settle: () => void = () => undefined;
let narrow = false;
let heard: (() => void)[] = [];

vi.mock('../src/app/lifecycle.js', () => ({
  answerFolderDiffers: vi.fn(), completeEncodingReview: vi.fn(), completeRecovery: vi.fn(), createProject: vi.fn(),
  exportStoredBundle: vi.fn(), imageDropNotice: () => [], hookNotice: () => [], importBundle: vi.fn(), listProjects: vi.fn(),
  openFolder: vi.fn(), openElsewhere: vi.fn(), openProject: vi.fn(), peekLeaveSuggestion: () => null,
  removeProject: vi.fn(), takeLeaveSuggestion: vi.fn(),
}));
vi.mock('../src/app/folder-memory.js', () => ({ rememberedFolder: vi.fn(), folderWithPermission: vi.fn() }));
vi.mock('../src/components/LazySettings.js', () => ({ Settings: () => null }));
vi.mock('../src/halls/hall-chooser-lazy.js', () => ({
  applyChosenHall: vi.fn(),
  HallChooser: ({ onSettled }: { readonly onSettled: () => void }) => {
    settle = onSettled;
    return null;
  },
}));

const services = {
  settings: { current: () => DEFAULT_SETTINGS, subscribe: () => () => undefined },
  providers: { resolveForRole: () => undefined },
} as unknown as AppServices;

const view = setupView({ stubs: ['matchMedia'] });

const held = (): boolean => view.host.querySelector('.project-list')!.hasAttribute('data-held');

async function home(): Promise<void> {
  await view.render(<Home store={{} as RuntimeStore} services={services} onOpened={vi.fn()} onRunDemo={vi.fn()} demoOpening={false} notices={[]} />);
  await act(async () => vi.advanceTimersByTimeAsync(0));
}

/** The screen's width as matchMedia reports it: a phone below 600 px, a wider screen above. */
function screen(phone: boolean): void {
  narrow = phone;
  heard = [];
  vi.stubGlobal('matchMedia', () => ({
    get matches() {
      return narrow;
    },
    addEventListener: (_type: string, listener: () => void) => { heard.push(listener); },
    removeEventListener: (_type: string, listener: () => void) => { heard = heard.filter((one) => one !== listener); },
  }));
}

/** Turns the screen to the other width, as a rotation or a resized window does. */
async function turn(phone: boolean): Promise<void> {
  narrow = phone;
  await act(async () => { for (const listener of heard) listener(); });
}

beforeEach(() => {
  vi.useFakeTimers();
  screen(false);
  vi.mocked(listProjects).mockResolvedValue([{ id: 'p', name: 'Harbour', documents: 1, words: 2 } as ProjectSummary]);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the project rows under the hall chooser', () => {
  it('show once the chooser has its height', async () => {
    await home();
    expect(held()).toBe(true);
    await act(async () => settle());
    expect(held()).toBe(false);
  });

  it('show without it when the chooser never answers', async () => {
    await home();
    await act(async () => vi.advanceTimersByTimeAsync(4_900));
    expect(held()).toBe(true);
    await act(async () => vi.advanceTimersByTimeAsync(200));
    expect(held()).toBe(false);
  });

  it('stay shown when a phone that showed them is turned wider', async () => {
    screen(true);
    await home();
    expect(held()).toBe(false);
    await turn(false);
    expect(held()).toBe(false);
  });
});
