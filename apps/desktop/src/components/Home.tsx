/**
 * The projects screen — shown when no project is open. It creates a project, opens one
 * from the browser's store, brings a bundle or a folder in, and removes a project from
 * this browser. Nothing here is a project edit: each action is a lifecycle operation.
 */
/* lingui-set comment="Interpolated values: action, documents, error, file, folder, name, project, title, words" */

import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { Fragment, Suspense, useCallback, useEffect, useReducer, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from 'react';
import { isolate } from '@caotang/i18n';
import type { RuntimeStore } from '@caotang/store';

import { AccountProjectsSection } from './AccountProjects.js';
import { lazyNamed, LazyBoundary } from './lazy-view.js';

import { bundleNotSaved } from '../app/bundle-save.js';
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
import { saveDownloadedFile } from '../app/native-save.js';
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
import { ChoiceDialog, ConfirmDialog, useComposingEnter } from './shared.js';
import { EncodingDialog } from './EncodingDialog.js';
import { FirstRun } from './FirstRun.js';
import { RecoveryDialog } from './RecoveryDialog.js';
import { Settings, type SettingsSection } from './LazySettings.js';
import { errorText, failedText, type HomeAction } from './home/action-texts.js';
import { BringInSection } from './home/bring-in-section.js';
import { LeaveSuggestion } from './home/leave-suggestion.js';
import { homeNativeCommand } from './home/native-commands.js';
import { NativeFolderControls } from './home/native-folder-controls.js';
import { ProjectListSection } from './home/project-list.js';
import { HomeStatusLines } from './home/status-lines.js';
import { interfaceLocale } from '../i18n/locale.js';
import type { HallChoice } from '../halls/chooser-model.js';
import type { ProjectSession } from '../app/session.js';
import './project-rename.css';
import './home-opening.css';

const HallChooser = lazyNamed(() => import('../halls/hall-chooser-lazy.js'), 'HallChooser');
/** How long the project rows wait for the hall chooser above them before they show without it. */
const HALL_WAIT_MS = 5_000;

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
  // The project rows sit under the hall chooser, so they wait until it has its final height; a press never lands on a moving row.
  // A chooser that never gets there does not keep the writer from their projects.
  const [hallSettled, setHallSettled] = useState(false);
  const settleHall = useCallback(() => setHallSettled(true), []);
  useEffect(() => {
    const timer = window.setTimeout(settleHall, HALL_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [settleHall]);
  // On a phone with projects the list is above the form, so nothing under the chooser has to wait.
  // Once the phone layout has shown the rows they stay shown, so turning the screen wider cannot hide them again.
  const projectsFirst = phone && projects !== null && projects.length > 0;
  const [phoneRowsShown, setPhoneRowsShown] = useState(false);
  if (projectsFirst && !phoneRowsShown) setPhoneRowsShown(true);
  // The forms that submit on Enter (ui-modules §2.5) keep the mark from the keydown so a composing Enter does not create or rename: the new project form's here, the rename form's in home/project-list.tsx.
  const newProjectIme = useComposingEnter();
  const [pendingOpen, sendOpen] = useReducer(homeOpenMachine.step, { kind: 'idle' });
  const differs = pendingOpen.kind === 'differs' ? pendingOpen.differs : null;
  // A project left with changes the writer has no copy of: suggested once, here, as a bundle (project-format §8). The suggestion is
  // read in the render and taken once it is on screen, so the render itself has no side effect.
  const [suggestion, setSuggestion] = useState(peekLeaveSuggestion);
  useEffect(() => {
    takeLeaveSuggestion();
  }, []);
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
      const notSaved = bundleNotSaved(await saveDownloadedFile(bundle.bytes, bundle.filename));
      if (notSaved !== null) {
        if (notSaved.tone === 'error') setError(notSaved.text);
        else setNotice(notSaved.text);
        return;
      }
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

  /** The native command handler for this screen; the switch over the command kinds lives in home/native-commands.ts. */
  const nativeCommand = (command: NativeCommand): void => {
    homeNativeCommand(command, {
      focusName: () => nameInput.current?.focus(),
      openFolder: openFolderAction,
      openNativeById,
      openSettings: setSettings,
      notice: setNotice,
    });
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
          <LazyBoundary label={t`What are you writing?`} variant="notice" onFailed={settleHall}>
            <HallChooser value={hall} onChange={setHall} disabled={blocked} language={interfaceLocale().split('-')[0] ?? 'en'} onSettled={settleHall} />
          </LazyBoundary>
        </form>
      </section>

      {suggestion !== null ? (
        <LeaveSuggestion
          suggestion={suggestion}
          blocked={blocked}
          onExport={(projectId, name) => {
            setSuggestion(null);
            exportOne(projectId, name);
          }}
          onDismiss={() => setSuggestion(null)}
        />
      ) : null}
    </Fragment>
  );
  const projectSection = (
    <ProjectListSection
      key="projects"
      projects={projects}
      held={!projectsFirst && !phoneRowsShown && !hallSettled}
      renaming={renaming}
      onChangeRenaming={setRenaming}
      blocked={blocked}
      native={native}
      folders={folders}
      opening={opening}
      onOpen={open}
      onReopenFolder={reopenFolder}
      onCopyToFolder={copyToFolder}
      onRename={renameProject}
      onExport={exportOne}
      onAskRemove={askRemove}
    />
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

      {projectsFirst ? [projectSection, introduction] : [introduction, projectSection]}
      <AccountProjectsSection />

      {native && nativeFolders.length > 0 ? (
        <Suspense fallback={null}>
          <NativeFolderControls kind="recent" disabled={blocked} folders={nativeFolders} open={openRecent} forget={forgetRecent} />
        </Suspense>
      ) : null}
      <BringInSection
        blocked={blocked}
        native={native}
        folderSupported={folderSupported}
        opening={opening}
        importBlocked={() => inFlight.current || demoOpening}
        onImportFile={importFile}
        onOpenFolder={openFolderAction}
      />

      <HomeStatusLines
        busyAction={busyAction}
        openingAction={openingAction}
        error={error}
        notice={notice}
        blocked={blocked}
        notices={notices}
      />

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
        <EncodingDialog
          pending={pendingOpen.encoding}
          asker={encodingAskerFor(services.providers)}
          busy={blocked}
          onDone={answerEncoding}
          onCancel={cancelEncoding}
        />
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

