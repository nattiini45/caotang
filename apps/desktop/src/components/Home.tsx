/**
 * The projects screen — shown when no project is open. It creates a project, opens one
 * from the browser's store, brings a bundle or a folder in, and removes a project from
 * this browser. Nothing here is a project edit: each action is a lifecycle operation.
 */
/* lingui-set comment="Interpolated values: action, documents, error, file, folder, name, project, title, words" */

import { select, t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { Fragment, lazy, Suspense, useCallback, useEffect, useReducer, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from 'react';
import { isolate } from '@caotang/i18n';
import type { RuntimeStore } from '@caotang/store';

import { accessibleText } from '../i18n/accessible-text.js';
import { AccountProjectsSection } from './AccountProjects.js';

import { downloadBytes } from '../app/download.js';
import { folderAccessSupported, pickDirectory, type DirectoryHandleLike } from '../app/fs-access.js';
import { folderWithPermission, rememberedFolder } from '../app/folder-memory.js';
import type { FolderDiffersAnswer } from '../app/integrity-model.js';
import { dropHistoryOf } from '../app/history-store.js';
import { clearPending } from '../app/pending-journal.js';
import { browserStorage, clearUnsentCopy } from '../app/unsent-copy.js';
import { encodingAskerFor, type EncodingDecision } from '../app/encoding-review.js';
import { homeOpenMachine } from '../app/home-open-flow.js';
import { forgetNativeFolder, listNativeFolders, nativeFolderId, nativeFoldersAvailable, pickNativeFolder } from '../app/native-folders.js';
import { nativeRefusalSentence, onNativeCommand, takeNativeCommands } from '../app/native-os.js';
import type { NativeCommand } from '../../../desktop-shell/src/os-contract.cjs';
import {
  answerFolderDiffers,
  completeEncodingReview,
  completeRecovery,
  createProject,
  createNativeProject,
  exportStoredBundle,
  imageDropNotice,
  hookNotice,
  importBundle,
  listProjects,
  openFolder,
  openElsewhere,
  openProject,
  peekLeaveSuggestion,
  removeProject,
  takeLeaveSuggestion,
  type OpenOutcome,
  type Opened,
  type ProjectSummary,
  type RecoveryAnswers,
  type RecoveryOutcome,
} from '../app/lifecycle.js';
import { openInTurn } from '../app/open-queue.js';
import type { AppServices } from '../app/services.js';
import { ChoiceDialog, ConfirmDialog, EmptyState, documentsLabel, useComposingEnter, wordsLabel } from './shared.js';
import { FirstRun } from './FirstRun.js';
import { RecoveryDialog } from './RecoveryDialog.js';
import { Settings, type SettingsSection } from './LazySettings.js';
import { interfaceLocale } from '../i18n/locale.js';
import type { HallChoice } from '../halls/chooser-model.js';
import type { ProjectSession } from '../app/session.js';
import './project-rename.css';
import './home-opening.css';

const NativeFolderControls = lazy(() => import('./NativeFolderControls.js'));
const EncodingDialog = lazy(() => import('./EncodingDialog.js').then((module) => ({ default: module.EncodingDialog })));
const HallChooser = lazy(() => import('../halls/hall-chooser-lazy.js').then((module) => ({ default: module.HallChooser })));

/** One lifecycle action, as a token: its busy line and its failure sentence are each one catalogue message. */
type HomeAction =
  | 'creating'
  | 'openingProject'
  | 'openingDemo'
  | 'makingBundle'
  | 'renamingProject'
  | 'openingFolder'
  | 'importingBundle'
  | 'recovering'
  | 'removing';

/** What the writer reads while an action runs. */
function busyText(action: HomeAction): string {
  switch (action) {
    case 'creating':
      return t`Creating the project`;
    case 'openingProject':
    case 'openingDemo':
      return t`Opening the project`;
    case 'makingBundle':
      return t`Making the bundle`;
    case 'renamingProject':
      return t`Renaming the project`;
    case 'openingFolder':
      return t`Opening the folder`;
    case 'importingBundle':
      return t`Importing the bundle`;
    case 'recovering':
      return t`Recovering the project`;
    case 'removing':
      return t`Removing the project`;
  }
}

/** What the writer reads when an action fails: the action's own name is inside the sentence, not glued to it. */
function failedText(action: Exclude<HomeAction, 'openingDemo'>, error: string): string {
  return t`${select(action, {
    creating: 'Creating the project',
    openingProject: 'Opening the project',
    makingBundle: 'Making the bundle',
    renamingProject: 'Renaming the project',
    openingFolder: 'Opening the folder',
    importingBundle: 'Importing the bundle',
    recovering: 'Recovering the project',
    removing: 'Removing the project',
    other: 'That action',
  })} did not finish: ${{ error }}`;
}

export interface HomeProps {
  readonly store: RuntimeStore;
  readonly services: AppServices;
  readonly onOpened: (opened: Opened) => void;
  /** Starts a demo run: a sample project, with the intent submitted in its agent panel. */
  readonly onRunDemo: (intent: string) => Promise<void>;
  readonly demoOpening?: boolean;
  /** What the start-up or the last action could not do, for the writer to read. */
  readonly notices: readonly string[];
}

export function Home({ store, services, onOpened, onRunDemo, demoOpening = false, notices }: HomeProps): ReactNode {
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [name, setName] = useState('');
  /** The hall the writer picked; `null` is Blank, the default and what Enter makes (halls.md §5.3). */
  const [hall, setHall] = useState<HallChoice | null>(null);
  const [busy, setBusy] = useState<{ readonly action: HomeAction; readonly control: string | null } | null>(null);
  const inFlight = useRef(false);
  /** The new project's name field, which the File menu's New project puts the cursor in. */
  const nameInput = useRef<HTMLInputElement>(null);
  const blocked = busy !== null || demoOpening;
  const busyAction = busy?.action ?? (demoOpening ? 'openingProject' : null);
  const opening = (action: HomeAction, control: string): boolean => busy?.action === action && busy.control === control;
  const openingAction = busy !== null && busy.control !== null;
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [removing, setRemoving] = useState<ProjectSummary | null>(null);
  // The project whose name is being changed from this list, and the name as typed so far. Nothing is written until Save.
  const [renaming, setRenaming] = useState<{ readonly id: string; readonly text: string } | null>(null);
  const [settings, setSettings] = useState<SettingsSection | null>(null);
  const [dismissing, setDismissing] = useState(false);
  const [dismissError, setDismissError] = useState<string | null>(null);
  const [phone, setPhone] = useState(() => window.matchMedia('(max-width: 599px)').matches);
  useEffect(() => {
    const query = window.matchMedia('(max-width: 599px)');
    const changed = (): void => setPhone(query.matches);
    query.addEventListener('change', changed);
    return () => query.removeEventListener('change', changed);
  }, []);
  // Both forms here submit on Enter (ui-modules §2.5): the mark from the keydown keeps a composing Enter from creating or renaming.
  const newProjectIme = useComposingEnter();
  const renameIme = useComposingEnter();
  const [pendingOpen, sendOpen] = useReducer(homeOpenMachine.step, { kind: 'idle' });
  const differs = pendingOpen.kind === 'differs' ? pendingOpen.differs : null;
  // A project left with changes the writer has no copy of: suggested once, here, as a bundle (project-format §8). The suggestion is
  // read in the render and taken once it is on screen, so the render itself has no side effect.
  const [suggestion, setSuggestion] = useState(peekLeaveSuggestion);
  useEffect(() => {
    takeLeaveSuggestion();
  }, []);
  const importInput = useRef<HTMLInputElement>(null);
  const folderSupported = folderAccessSupported();
  const native = nativeFoldersAvailable();
  const [nativeFolders, setNativeFolders] = useState<readonly DirectoryHandleLike[]>([]);
  useEffect(() => {
    if (!native) return;
    let stale = false;
    void listNativeFolders().then((items) => { if (!stale) setNativeFolders(items); }).catch((failure: unknown) => {
      if (!stale) setError(failedText('openingFolder', errorText(failure)));
    });
    return () => { stale = true; };
  }, [native]);
  // The folder each project remembers (folder-memory.ts), read with the list, so a reopen asks for permission straight from its click.
  const [folders, setFolders] = useState<ReadonlyMap<string, DirectoryHandleLike>>(new Map());
  useEffect(() => {
    if (native || !folderSupported || projects === null) return;
    let alive = true;
    void Promise.all(projects.map(async (project) => [project.id, await rememberedFolder(project.id)] as const)).then((pairs) => {
      if (!alive) return;
      const found = new Map<string, DirectoryHandleLike>();
      for (const [id, folder] of pairs) if (folder !== null) found.set(id, folder);
      setFolders(found);
    });
    return () => {
      alive = false;
    };
  }, [folderSupported, native, projects]);
  const current = useSyncExternalStore(services.settings.subscribe, services.settings.current);
  const showFirstRun = !current.firstRun.dismissed;

  // Reload after a change, from an event handler.
  const refresh = useCallback(async (): Promise<void> => {
    try {
      setProjects(await listProjects(store));
    } catch (failure) {
      setError(t`Your projects could not be listed: ${{ error: errorText(failure) }}`);
      setProjects([]);
    }
  }, [store]);

  // The first load is a subscription: it reports back only when the store answers, and a
  // store that unmounts first is ignored.
  useEffect(() => {
    let alive = true;
    listProjects(store).then(
      (list) => {
        if (alive) setProjects(list);
      },
      (failure: unknown) => {
        if (!alive) return;
        setError(t`Your projects could not be listed: ${{ error: errorText(failure) }}`);
        setProjects([]);
      },
    );
    return () => {
      alive = false;
    };
  }, [store]);

  /** Run one lifecycle action with the busy and error state every button shares. */
  const run = async (action: HomeAction, work: () => Promise<void>, control: string | null = null): Promise<void> => {
    if (inFlight.current || demoOpening) return;
    inFlight.current = true;
    setBusy({ action, control });
    setError(null);
    setNotice(null);
    try {
      // An opening asked for here takes its turn from the same queue the change offer's reopen uses (open-queue.ts), so the two never
      // clear or replace each other's session in flight (#774).
      await openInTurn(work);
    } catch (failure) {
      setError(failedText(action === 'openingDemo' ? 'openingProject' : action, errorText(failure)));
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  };

  const create = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (newProjectIme.takesSubmit()) return;
    void run('creating', async () => {
      // A hall that only set the manifest key and did nothing else would be worse than none, so the create applies it here — on the
      // browser path and the folder path alike, since the chips show in both forms.
      const chosen = hall;
      const apply = async (session: ProjectSession): Promise<readonly string[]> =>
        chosen === null ? [] : await (await import('../halls/hall-chooser-lazy.js')).applyChosenHall(session, chosen);
      if (native) {
        const folder = await pickNativeFolder('empty');
        if (folder === null) return;
        const outcome = await createNativeProject(store, folder, name);
        if (outcome.kind === 'opened') {
          const notices = await apply(outcome.opened.session);
          setName('');
          setHall(null);
          settleOpen({ ...outcome, opened: { ...outcome.opened, notices: [...outcome.opened.notices, ...notices] } });
          return;
        }
        settleOpen(outcome);
        return;
      }
      const session = await createProject(store, name);
      setName('');
      const noticed = await apply(session);
      setHall(null);
      onOpened({ session, notices: noticed, droppedFields: [], copiedFrom: null });
    }, 'create');
  };

  const open = (projectId: string): void => {
    void run('openingProject', async () => {
      const session = await openProject(store, projectId);
      onOpened({ session, notices: [...imageDropNotice(session), ...hookNotice(session)], droppedFields: [], copiedFrom: null });
    }, projectId);
  };

  const exportOne = (projectId: string, title: string): void => {
    void run('makingBundle', async () => {
      const bundle = await exportStoredBundle(store, projectId);
      downloadBytes(bundle.bytes, bundle.filename);
      setNotice([t`Exported “${{ title: isolate(title) }}” as ${{ file: bundle.filename }}.`, ...bundle.notices].join(' '));
    });
  };

  /**
   * Renames a project from this list. The project is opened for the one command, so the rename is the bus's own `project.rename`
   * (validated, logged and saved as the toolbar's rename is), and the project is closed again before the list is read. The
   * session's undo history goes with it, so the list offers no Undo; renaming again does the same job.
   */
  const renameProject = (projectId: string, title: string): void => {
    void run('renamingProject', async () => {
      const session = await openProject(store, projectId);
      try {
        const result = session.dispatch('project.rename', { title });
        if (!result.ok) throw new Error(result.error.message);
        await session.settle();
      } finally {
        await session.close();
      }
      setRenaming(null);
      setNotice(t`Renamed the project to “${{ title: isolate(title.trim()) }}”.`);
      await refresh();
    });
  };

  /** A folder or bundle either opens, is offered its recovery first, asks which version to keep, or pauses on non-UTF-8 files (`OpenOutcome`). */
  const settleOpen = (outcome: OpenOutcome): void => {
    sendOpen({ type: 'open-result', outcome });
    if (outcome.kind === 'opened') onOpened(outcome.opened);
  };

  /**
   * The writer answered for each non-UTF-8 file: the answers are applied and the open continues (`completeEncodingReview`
   * can itself come back with a recovery to offer, or a version question to ask, so it settles the same way).
   */
  const answerEncoding = (decisions: readonly EncodingDecision[]): void => {
    if (pendingOpen.kind !== 'encoding') return;
    const target = pendingOpen.encoding;
    void run('openingProject', async () => {
      sendOpen({ type: 'resume' });
      settleOpen(await completeEncodingReview(store, target, decisions));
    });
  };

  const cancelEncoding = (): void => {
    if (pendingOpen.kind !== 'encoding' || inFlight.current || demoOpening) return;
    // An accepted recovery has already written by the time it pauses; its own note says so. Anything else changed nothing.
    const note = pendingOpen.encoding.cancelNote;
    sendOpen({ type: 'cancel' });
    setNotice(note === '' ? t`Nothing was opened or changed.` : note);
  };

  /**
   * "Reopen folder": one click opens the folder the project remembers. The browser is asked for permission from the click itself, which is
   * the gesture it needs. When the writer says no, or the folder is gone, the folder picker opens instead, so the writer can find it.
   */
  const reopenFolder = (projectId: string, remembered: DirectoryHandleLike): void => {
    void run('openingFolder', async () => {
      let folder = await folderWithPermission(remembered);
      if (folder === null) {
        try {
          folder = await pickDirectory('readwrite');
        } catch {
          // The browser opens its picker only straight from a click, and the permission prompt may have used that click up.
          setNotice(t`Caotang could not reach the folder it remembers. Choose Open a folder… to find it.`);
          return;
        }
      }
      if (folder === null) return;
      settleOpen(await openFolder(store, folder));
    }, projectId);
  };

  /** The writer's answer to the question a differing folder asks. */
  const answerDiffers = (answer: FolderDiffersAnswer): void => {
    if (differs === null) return;
    const target = differs;
    void run('openingFolder', async () => {
      sendOpen({ type: 'resume' });
      onOpened(await answerFolderDiffers(store, target, answer));
    });
  };

  const importFile = (file: File): void => {
    void run('importingBundle', async () => {
      const bytes = new Uint8Array(await file.arrayBuffer());
      settleOpen(await importBundle(store, bytes, file.name));
    }, 'import');
  };

  const openFolderAction = (): void => {
    void run('openingFolder', async () => {
      const folder = await (native ? pickNativeFolder('open') : pickDirectory('readwrite'));
      if (folder === null) return;
      settleOpen(await openFolder(store, folder));
    }, 'folder-picker');
  };

  const copyToFolder = (projectId: string): void => {
    void run('openingFolder', async () => {
      const folder = await pickNativeFolder('empty');
      if (folder !== null) settleOpen(await createNativeProject(store, folder, '', projectId));
    }, projectId);
  };

  const openRecent = (folder: DirectoryHandleLike): void => {
    void run('openingFolder', async () => settleOpen(await openFolder(store, folder)), nativeFolderId(folder) ?? null);
  };

  const forgetRecent = (id: string): void => {
    void run('removing', async () => {
      await forgetNativeFolder(id);
      setNativeFolders(await listNativeFolders());
    });
  };

  /**
   * A folder a link or the operating system named, opened by the id the shell granted it (desktop.md §Deep links and folder
   * handoff). The grant is in the recent list the shell keeps, so the handle is found there.
   */
  const openNativeById = (id: string): void => {
    void listNativeFolders().then((items) => {
      const folder = items.find((item) => nativeFolderId(item) === id);
      if (folder === undefined) {
        setNotice(nativeRefusalSentence('link-unknown'));
        return;
      }
      void run('openingFolder', async () => settleOpen(await openFolder(store, folder)));
    }, (failure: unknown) => setError(failedText('openingFolder', errorText(failure))));
  };

  /**
   * What the native menu, a `caotang://` link or the operating system asked for while the projects list is showing (desktop.md
   * §Native menus, §Deep links and folder handoff). The workspace answers the actions that need a project; this answers the
   * ones that need none, and the two sentences an answer starts with.
   */
  const nativeCommand = (command: NativeCommand): void => {
    switch (command.kind) {
      case 'new-project':
        nameInput.current?.focus();
        return;
      case 'open-folder':
        openFolderAction();
        return;
      case 'open-project':
        openNativeById(command.folder.id);
        return;
      case 'settings':
        // Settings is open here too, so the menu's item means something on this screen as well.
        setSettings('providers');
        return;
      case 'refused':
        setNotice(nativeRefusalSentence(command.reason));
        return;
      default:
        return;
    }
  };
  // One subscription for the life of the screen, and the commands that arrived before it: a link that launched the app is in that
  // queue. The handler is read through a ref, updated after each render, so the subscription does not have to be remade.
  const nativeHandler = useRef<(command: NativeCommand) => void>(() => undefined);
  useEffect(() => {
    nativeHandler.current = nativeCommand;
  });
  useEffect(() => {
    void takeNativeCommands().then((commands) => {
      for (const command of commands) nativeHandler.current(command);
    });
    return onNativeCommand((command) => nativeHandler.current(command));
  }, []);

  /**
   * The writer accepted the recovery: the recovered project is written as the new manifest, then opened. A folder the check refuses
   * writes nothing, and the dialog stays open with the reason; a lock the writer has now answered is passed on as answered.
   */
  const acceptRecovery = (): void => {
    if (pendingOpen.kind !== 'recovery') return;
    const target = pendingOpen.recovery;
    const answers: RecoveryAnswers = pendingOpen.refusal?.reason === 'locked' ? { lockConfirmed: true } : {};
    void run('recovering', async () => {
      let outcome: RecoveryOutcome;
      try {
        outcome = await completeRecovery(store, target, answers);
      } catch (failure) {
        sendOpen({ type: 'recovery-failed' });
        throw failure;
      }
      sendOpen({ type: 'recovery-result', outcome });
      if (outcome.kind === 'opened') onOpened(outcome.opened);
    });
  };

  const cancelRecovery = (): void => {
    if (inFlight.current || demoOpening) return;
    sendOpen({ type: 'cancel' });
    setNotice(t`Nothing was opened or changed.`);
  };

  /**
   * Asks the writer to confirm a removal. A project another tab has open is not offered for removal: the list says where it is, and the
   * removal would be refused anyway (`removeProject` takes the project's lease).
   */
  const askRemove = (project: ProjectSummary): void => {
    void openElsewhere(project.id).then((elsewhere) => {
      if (elsewhere) {
        setNotice(t`“${{ name: isolate(project.name) }}” is open in another tab. Close it there, then remove it here.`);
        return;
      }
      setRemoving(project);
    });
  };

  const confirmRemove = (): void => {
    if (removing === null) return;
    const target = removing;
    setRemoving(null);
    void run('removing', async () => {
      await removeProject(store, target.id);
      // The words a stopped tab kept for this project go with it: nothing can open the project again to offer them back (unsent-copy.ts).
      clearUnsentCopy(browserStorage(), target.id);
      clearPending(browserStorage(), target.id);
      await dropHistoryOf(target.id, null);
      setNotice(t`Removed “${{ name: isolate(target.name) }}” from this browser. A bundle you exported still opens anywhere.`);
      await refresh();
    });
  };

  const introduction = (
    <Fragment key="introduction">
      {showFirstRun ? (
        <FirstRun
          busy={blocked || dismissing}
          openingIntent={busy?.action === 'openingDemo' ? busy.control : null}
          dismissing={dismissing}
          error={dismissError}
          onRun={(intent) => {
            void run('openingDemo', () => onRunDemo(intent), intent);
          }}
          onDismiss={() => {
            setDismissing(true);
            setDismissError(null);
            void services.settings.update({ firstRun: { dismissed: true } }, { publishAfterSave: true }).then((refusal) => {
              setDismissError(refusal);
              setDismissing(false);
            });
          }}
          onAddKey={() => setSettings('providers')}
        />
      ) : null}

      <section className="home-section" aria-labelledby="home-new">
        <h2 id="home-new"><Trans>New project</Trans></h2>
        <form className="new-project" onKeyDown={newProjectIme.noteKey} onSubmit={create}>
          <label>
            <span><Trans>Project name</Trans></span>
            <input
              ref={nameInput}
              type="text"
              value={name}
              maxLength={120}
              placeholder={t`Untitled project`}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <button type="submit" className={`button is-primary${opening('creating', 'create') ? ' is-opening' : ''}`} disabled={blocked} aria-busy={opening('creating', 'create') || undefined}>
            <Trans>Create project</Trans>
          </button>
          {/* After the button in the document as well as on screen, so a keyboard's Tab goes the way the page reads: the name, Create,
              then the hall. The name row keeps its own line, which is what leaves it at the top of a phone's form (§5.3). */}
          <Suspense fallback={null}>
            <HallChooser value={hall} onChange={setHall} disabled={blocked} language={interfaceLocale().split('-')[0] ?? 'en'} />
          </Suspense>
        </form>
      </section>

      {suggestion !== null ? (
        <aside className="storage-banner" role="status" aria-label={t`Changes that are not in a bundle yet`} data-testid="leave-suggestion">
          <p>{t`“${{ name: isolate(suggestion.name) }}” has changes that are not in a bundle yet. A bundle is the copy that does not depend on this browser.`}</p>
          <div className="storage-banner-actions">
            <button
              type="button"
              className="button"
              disabled={blocked}
              onClick={() => {
                const target = suggestion;
                setSuggestion(null);
                exportOne(target.projectId, target.name);
              }}
            >
              <Trans>Export a bundle</Trans>
            </button>
            <button type="button" className="button is-quiet" onClick={() => setSuggestion(null)}>
              <Trans>Dismiss</Trans>
            </button>
          </div>
        </aside>
      ) : null}
    </Fragment>
  );
  const projectSection = (
    <section key="projects" className="home-section" aria-labelledby="home-projects">
      <h2 id="home-projects"><Trans>Projects in this browser</Trans></h2>
      {projects === null ? (
        <p className="muted"><Trans>Looking for your projects…</Trans></p>
      ) : projects.length === 0 ? (
        <EmptyState title={t`No projects here yet`}>
          <Trans>Create one above, or bring in a bundle you exported before. Projects stay in this browser until you remove them.</Trans>
        </EmptyState>
      ) : (
        <ul className="project-list">
          {projects.map((project) =>
            renaming !== null && renaming.id === project.id ? (
              <li key={project.id} className="project-row is-renaming">
                <form
                  className="project-rename"
                  aria-label={t`New name for ${{ name: accessibleText(project.name) }}`}
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (renameIme.takesSubmit()) return;
                    renameProject(project.id, renaming.text);
                  }}
                  onKeyDown={(event) => {
                    renameIme.noteKey(event);
                    if (event.key === 'Escape') setRenaming(null);
                  }}
                >
                  <label>
                    <span><Trans>New name</Trans></span>
                    <input
                      type="text"
                      value={renaming.text}
                      maxLength={200}
                      autoFocus
                      onChange={(event) => setRenaming({ id: project.id, text: event.target.value })}
                    />
                  </label>
                  <div className="project-actions">
                    <button type="submit" className="button is-primary" disabled={blocked || renaming.text.trim() === ''}>
                      <Trans>Save the name</Trans>
                    </button>
                    <button type="button" className="button is-quiet" onClick={() => setRenaming(null)}>
                      <Trans>Cancel</Trans>
                    </button>
                  </div>
                </form>
              </li>
            ) : (
              <li key={project.id} className="project-row">
                <div className="project-meta">
                  <span className="project-name" id={native ? `native-copy-${project.id}` : undefined}>{project.name}</span>
                  <span className="muted">
                    {t`${{ documents: documentsLabel(project.documents) }} · ${{ words: wordsLabel(project.words) }}`}
                  </span>
                </div>
                <div className="project-actions">
                  <button type="button" className={`button is-primary k-tonal${opening('openingProject', project.id) ? ' is-opening' : ''}`} disabled={blocked} aria-busy={opening('openingProject', project.id) || undefined} onClick={() => open(project.id)}>
                    <Trans context="project action">Open</Trans>
                  </button>
                  {folders.get(project.id) !== undefined ? (
                    <button
                      type="button"
                      className={`button k-quiet${opening('openingFolder', project.id) ? ' is-opening' : ''}`}
                      disabled={blocked}
                      aria-busy={opening('openingFolder', project.id) || undefined}
                      aria-label={t`Reopen folder of ${{ name: accessibleText(project.name) }}`}
                      onClick={() => {
                        const remembered = folders.get(project.id);
                        if (remembered !== undefined) reopenFolder(project.id, remembered);
                      }}
                    >
                      <Trans>Reopen folder</Trans>
                    </button>
                  ) : null}
                  {native ? (
                    <Suspense fallback={null}>
                      <NativeFolderControls kind="copy" disabled={blocked} nameId={`native-copy-${project.id}`} copy={() => copyToFolder(project.id)} />
                    </Suspense>
                  ) : null}
                  <button
                    type="button"
                    className="button k-quiet"
                    disabled={blocked}
                    aria-label={t`Rename ${{ name: accessibleText(project.name) }}`}
                    onClick={() => setRenaming({ id: project.id, text: project.name })}
                  >
                    <Trans>Rename</Trans>
                  </button>
                  <button
                    type="button"
                    className="button k-quiet"
                    disabled={blocked}
                    aria-label={t`Export ${{ name: accessibleText(project.name) }} as a bundle`}
                    onClick={() => exportOne(project.id, project.name)}
                  >
                    <Trans>Export</Trans>
                  </button>
                  <button
                    type="button"
                    className="button is-quiet is-danger"
                    disabled={blocked}
                    aria-label={t`Remove ${{ name: accessibleText(project.name) }} from this browser`}
                    onClick={() => askRemove(project)}
                  >
                    <Trans>Remove</Trans>
                  </button>
                </div>
              </li>
            ),
          )}
        </ul>
      )}
    </section>
  );

  return (
    <div className="home" data-state={pendingOpen.kind} data-demo-state={demoOpening || busy?.action === 'openingDemo' ? 'opening' : 'idle'}>
      <header className="home-head">
        <div className="home-title">
          <h1><Trans>Caotang</Trans></h1>
          <button type="button" className="button" onClick={() => setSettings('providers')} data-testid="open-settings">
            <Trans>Settings</Trans>
          </button>
        </div>
        <p className="lede"><Trans>A writing studio that keeps your work on this device.</Trans></p>
      </header>

      {phone && projects !== null && projects.length > 0 ? [projectSection, introduction] : [introduction, projectSection]}
      <AccountProjectsSection />

      {native && nativeFolders.length > 0 ? (
        <Suspense fallback={null}>
          <NativeFolderControls kind="recent" disabled={blocked} folders={nativeFolders} open={openRecent} forget={forgetRecent} />
        </Suspense>
      ) : null}
      <section className="home-section" aria-labelledby="home-bring">
        <h2 id="home-bring"><Trans>Bring a project in</Trans></h2>
        <div className="bring-row">
          <button
            type="button"
            className={`button${opening('importingBundle', 'import') ? ' is-opening' : ''}`}
            disabled={blocked}
            aria-busy={opening('importingBundle', 'import') || undefined}
            onClick={() => {
              if (inFlight.current || demoOpening) return;
              importInput.current?.click();
            }}
          >
            <Trans>Import bundle (.caotang)</Trans>
          </button>
          <input
            ref={importInput}
            type="file"
            disabled={blocked}
            accept=".caotang,.zip,application/zip"
            className="visually-hidden"
            aria-label={t`Bundle file`}
            data-testid="bundle-input"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) importFile(file);
            }}
          />
          {native || folderSupported ? (
            <button type="button" data-testid="open-folder-button" className={`button${opening('openingFolder', 'folder-picker') ? ' is-opening' : ''}`} disabled={blocked} aria-busy={opening('openingFolder', 'folder-picker') || undefined} onClick={openFolderAction}>
              <Trans>Open a folder…</Trans>
            </button>
          ) : (
            <p className="muted">
              <Trans>Opening and saving a project folder needs a Chromium-based browser. Bundles work everywhere.</Trans>
            </p>
          )}
        </div>
      </section>

      {busyAction ? (
        <p className={openingAction ? 'visually-hidden' : 'status-line is-info'} role="status" aria-live="polite">
          {busyText(busyAction)}…
        </p>
      ) : null}
      {error ? (
        <p className="status-line is-error" role="alert">
          {error}
        </p>
      ) : null}
      {notice && !blocked ? (
        <p className="status-line is-info" role="status">
          {notice}
        </p>
      ) : null}
      {notices.map((text) => (
        <p key={text} className="status-line is-info" role="status">
          {text}
        </p>
      ))}

      {settings !== null ? (
        <Settings services={services} session={null} store={store} initialSection={settings} onClose={() => setSettings(null)} />
      ) : null}

      {pendingOpen.kind === 'recovery' ? (
        <RecoveryDialog
          recovery={pendingOpen.recovery}
          busy={blocked}
          refusal={pendingOpen.refusal?.reason ?? null}
          files={pendingOpen.refusal?.files ?? []}
          onConfirm={acceptRecovery}
          onCancel={cancelRecovery}
        />
      ) : null}

      {pendingOpen.kind === 'encoding' ? (
        <Suspense fallback={null}>
          <EncodingDialog
            pending={pendingOpen.encoding}
            asker={encodingAskerFor(services.providers)}
            busy={blocked}
            onDone={answerEncoding}
            onCancel={cancelEncoding}
          />
        </Suspense>
      ) : null}

      <ChoiceDialog
        open={differs !== null}
        title={
          differs
            ? t`The folder holds a different version of “${{ name: isolate(differs.projectName) }}”`
            : t`The folder holds a different version`
        }
        choices={[
          { label: t`Use the folder’s version`, onChoose: () => answerDiffers('use-folder'), danger: true },
          { label: t`Keep this browser’s version and save it to the folder`, onChoose: () => answerDiffers('keep-browser') },
          { label: t`Open as a separate copy`, onChoose: () => answerDiffers('separate-copy') },
        ]}
        onCancel={() => {
          if (inFlight.current || demoOpening) return;
          sendOpen({ type: 'cancel' });
          setNotice(t`Nothing was opened or changed.`);
        }}
      >
        <p>
          {t`This browser keeps “${{ project: isolate(differs?.projectName ?? '') }}”, and the folder “${{ folder: isolate(differs?.folderName ?? '') }}” holds a version of it that is not the same. Another program may have changed the folder, or the project changed here after it was last saved there.`}
        </p>
        <p>
          <Trans>
            Using the folder’s version replaces this browser’s copy with it. This browser’s copy is not kept, so export it first if you may
            want it. Keeping this browser’s version saves it to the folder, and asks first about any document it would write over. A
            separate copy leaves both as they are, and cannot be saved into that folder.
          </Trans>
        </p>
      </ChoiceDialog>

      <ConfirmDialog
        open={removing !== null}
        title={removing ? t`Remove “${{ name: isolate(removing.name) }}” from this browser?` : t`Remove?`}
        confirmLabel={t`Remove`}
        onCancel={() => setRemoving(null)}
        onConfirm={confirmRemove}
      >
        <p>
          <Trans>
            The project and its history are deleted from this browser. Export a bundle first if you may want it again. This does not touch
            any folder you saved it to.
          </Trans>
        </p>
      </ConfirmDialog>
    </div>
  );
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
