// @vitest-environment jsdom

/**
 * The create applies the hall on both paths (halls.md §5.3, H-4): the browser project and the desktop's folder project. The chips show
 * in the form whichever path the app is on, so a create that skipped the apply would leave the writer with a hall they picked and a
 * Blank project, which is worse than no halls at all. The chooser's own chunk is mocked, so this is about Home's two paths only.
 */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nProvider } from '@lingui/react';
import { i18n } from '@lingui/core';
import { MemoryArtifactFs } from '@caotang/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Home } from '../src/components/Home.js';
import { DEFAULT_SETTINGS } from '../src/app/settings.js';
import type { AppServices } from '../src/app/services.js';
import { createNativeProject, createProject, listProjects, type Opened } from '../src/app/lifecycle.js';
import { nativeFoldersAvailable, pickNativeFolder } from '../src/app/native-folders.js';
import { applyChosenHall } from '../src/halls/hall-chooser-lazy.js';

const CHOSEN = { hallId: 'study', starterId: 'thesis' };

vi.mock('../src/app/lifecycle.js', () => ({
  answerFolderDiffers: vi.fn(), completeEncodingReview: vi.fn(), completeRecovery: vi.fn(), createNativeProject: vi.fn(),
  createProject: vi.fn(), exportStoredBundle: vi.fn(), imageDropNotice: () => [], hookNotice: () => [], importBundle: vi.fn(),
  listProjects: vi.fn(), openFolder: vi.fn(), openElsewhere: vi.fn(), openProject: vi.fn(), peekLeaveSuggestion: () => null,
  removeProject: vi.fn(), takeLeaveSuggestion: vi.fn(),
}));
vi.mock('../src/app/native-folders.js', () => ({
  nativeFoldersAvailable: vi.fn(() => true), pickNativeFolder: vi.fn(), listNativeFolders: vi.fn(async () => []),
  forgetNativeFolder: vi.fn(), nativeFolderId: () => 'native-1', pickDirectory: vi.fn(),
}));
vi.mock('../src/app/fs-access.js', () => ({ folderAccessSupported: () => true, pickDirectory: vi.fn() }));
vi.mock('../src/app/folder-memory.js', () => ({ rememberedFolder: vi.fn(), folderWithPermission: vi.fn() }));
vi.mock('../src/components/LazySettings.js', () => ({ Settings: () => null }));
vi.mock('../src/halls/hall-chooser-lazy.js', () => ({
  applyChosenHall: vi.fn(async () => ['The hall was applied.']),
  HallChooser: ({ onChange }: { readonly onChange: (choice: typeof CHOSEN | null) => void }) => (
    <button type="button" onClick={() => onChange(CHOSEN)}>Pick Study</button>
  ),
}));

const opened: Opened = { session: {} as Opened['session'], notices: ['from the open'], droppedFields: [], copiedFrom: null };
const services = {
  settings: { current: () => DEFAULT_SETTINGS, subscribe: () => () => undefined },
  providers: { resolveForRole: () => undefined },
} as unknown as AppServices;

let root: Root;
let host: HTMLDivElement;
let onOpened: ReturnType<typeof vi.fn>;

function render(): void {
  root.render(<I18nProvider i18n={i18n}><Home store={{}} as never services={services} onOpened={onOpened} onRunDemo={vi.fn()} notices={[]} /></I18nProvider>);
}

function button(text: string): HTMLButtonElement {
  const found = [...host.querySelectorAll('button')].find((candidate) => candidate.textContent?.trim() === text);
  if (!found) throw new Error(`Missing button: ${text}`);
  return found;
}

async function pickAndCreate(name: string): Promise<void> {
  await act(async () => button('Pick Study').click());
  const field = host.querySelector<HTMLInputElement>('form.new-project input[type="text"]');
  if (field === null) throw new Error('no name field');
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(field, name);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    host.querySelector('form.new-project')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.mocked(listProjects).mockResolvedValue([]);
  vi.mocked(createProject).mockResolvedValue(opened.session);
  vi.mocked(createNativeProject).mockResolvedValue({ kind: 'opened', opened });
  vi.mocked(nativeFoldersAvailable).mockReturnValue(true);
  vi.mocked(pickNativeFolder).mockResolvedValue({ name: 'Thesis folder', kind: 'directory' } as never);
  vi.mocked(applyChosenHall).mockResolvedValue(['The hall was applied.']);
  onOpened = vi.fn();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  return act(async () => render());
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('the create applies the hall', () => {
  it('applies the chosen hall to a project made in a desktop folder, and says so', async () => {
    await pickAndCreate('Thesis Folder');
    expect(applyChosenHall).toHaveBeenCalledWith(opened.session, CHOSEN);
    const settled = onOpened.mock.calls[0]?.[0] as { readonly notices: readonly string[] } | undefined;
    expect(settled?.notices).toEqual(['from the open', 'The hall was applied.']);
  });

  it('applies it to a browser project too', async () => {
    vi.mocked(nativeFoldersAvailable).mockReturnValue(false);
    await pickAndCreate('Thesis Browser');
    expect(applyChosenHall).toHaveBeenCalledWith(opened.session, CHOSEN);
    expect(onOpened.mock.calls[0]?.[0]).toMatchObject({ notices: ['The hall was applied.'] });
  });

  it('applies nothing when the writer left Blank selected', async () => {
    const field = host.querySelector<HTMLInputElement>('form.new-project input[type="text"]');
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(field, 'Blank Folder');
      field?.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      host.querySelector('form.new-project')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(applyChosenHall).not.toHaveBeenCalled();
    expect((onOpened.mock.calls[0]?.[0] as { readonly notices: readonly string[] }).notices).toEqual(['from the open']);
  });
});

// The folder a native create picks is the bridge's own handle; nothing here reads the filesystem.
void MemoryArtifactFs;
