/**
 * The agent controller's test wiring: a mock provider service on the 'Mock' profile, a controller over a memory session, the
 * wait for a snapshot, and the teardown that stops and closes what a case opened.
 */
import { afterEach, beforeEach, vi } from 'vitest';
import { createGateway, createManualClock, type KeyStore, type ManualClock, type ProfileStore, type ProfileView } from '@caotang/gateway';
import { createMockProvider, type MockScript } from '@caotang/gateway/mock';
import type { ProjectState, RuntimeStore } from '@caotang/store';

import { AgentController, type AgentSnapshot } from '../../src/app/agent.js';
import type { AppDb } from '../../src/app/app-db.js';
import { sampleProjectState } from '../../src/app/demo.js';
import type { ProviderService } from '../../src/app/providers.js';
import type { ProjectSession } from '../../src/app/session.js';
import { TaskStore } from '../../src/app/task-store.js';
import { deferred, type Deferred } from './async.js';
import { stubNodeDom } from './env.js';
import { memoryDb, mockProfile, openSession, type OpenSessionOptions } from './session.js';

/** Resolves once `ready` holds for the controller's snapshot, checking now and at every change. */
export function when(controller: AgentController, ready: (snapshot: AgentSnapshot) => boolean): Promise<void> {
  return new Promise((resolve) => {
    const check = () => {
      if (!ready(controller.snapshot())) return;
      unsubscribe();
      resolve();
    };
    const unsubscribe = controller.subscribe(check);
    check();
  });
}

export interface MockProvidersOptions {
  readonly scripts?: readonly MockScript[];
  /** The gateway's clock. Default: a fresh manual clock at 0 for each gateway. */
  readonly clock?: ManualClock;
  /** Adds `get` and `resolveForRole`, which a coherence review and a recurring task read. */
  readonly roles?: boolean;
  /** More members for the service, such as a `now`. */
  readonly extend?: Readonly<Record<string, unknown>>;
}

export interface MockProviders {
  readonly providers: ProviderService;
  readonly profile: ProfileView;
  readonly profiles: ProfileStore;
  readonly keys: KeyStore;
  /** Another gateway on the same profile and scripts, with a ledger of its own. */
  gateway(): ProviderService['gateway'];
}

/** A provider service on the 'Mock' profile whose gateway answers from `scripts` and nothing else. */
export async function mockProviders(options: MockProvidersOptions = {}): Promise<MockProviders> {
  const { keys, profiles, profile } = await mockProfile();
  const gateway = () => createGateway({ profiles, keys, clock: options.clock ?? createManualClock(0), mock: createMockProvider({ scripts: [...options.scripts ?? []] }) });
  const providers = {
    gateway: gateway(),
    active: () => profile,
    ...(options.roles === true ? { get: (id: string) => profiles.get(id), resolveForRole: () => ({ profile, model: profile.defaultModel }) } : {}),
    persist: async () => undefined,
    ...options.extend,
  } as unknown as ProviderService;
  return { providers, profile, profiles, keys, gateway };
}

/** A session and the controller on it, as the teardown holds them; a case that reloads the controller replaces it here. */
export interface Tracked {
  readonly session: ProjectSession;
  controller: AgentController;
}

const tracked: Tracked[] = [];
const held: Deferred<void>[] = [];

/** Hands a session and its controller to the teardown. */
export function track(session: ProjectSession, controller: AgentController): Tracked {
  const entry = { session, controller };
  tracked.push(entry);
  return entry;
}

/** A deferred the teardown resolves if the case left it pending, so a held provider reply cannot outlive its case. */
export function heldDeferred(): Deferred<void> {
  const one = deferred();
  held.push(one);
  return one;
}

/**
 * Before each case, stubs `document` and `window`; after it, resolves what `heldDeferred()` made, restores mocks, settles every
 * tracked controller and closes its session, and unstubs the globals. `settle: 'stop'` stops each controller and waits for its
 * background tasks; `'detach'` only detaches it.
 */
export function setupAgentTeardown(settle: 'stop' | 'detach' = 'stop'): void {
  beforeEach(() => stubNodeDom());
  afterEach(async () => {
    for (const one of held.splice(0)) one.resolve();
    vi.restoreAllMocks();
    for (const { session, controller } of tracked.splice(0)) {
      if (settle === 'stop') controller.stop();
      controller.detach();
      if (settle === 'stop') await controller.tasksIdle();
      await session.close();
    }
    vi.unstubAllGlobals();
  });
}

export interface ControllerFixtureOptions extends MockProvidersOptions {
  /** The project. Default: the sample project. */
  readonly state?: ProjectState;
  /** More for the session, such as `written` or `coherence`; a function is given the provider service. */
  readonly session?: OpenSessionOptions | ((providers: ProviderService) => OpenSessionOptions);
  /**
   * Gives the controller its background-task options: a task store over `db` (default: a fresh `memoryDb()`), whether the
   * locks are available, and `sleep` that waits until the controller is not busy. Absent, the controller takes its defaults.
   */
  readonly background?: { readonly db?: AppDb; readonly locks?: boolean; readonly sleep?: boolean };
}

export interface ControllerFixture extends MockProviders {
  readonly state: ProjectState;
  readonly store: RuntimeStore;
  readonly session: ProjectSession;
  readonly controller: AgentController;
  readonly tracked: Tracked;
}

/** A controller over a memory session of `state`, on the mock provider service, tracked for `setupAgentTeardown()`. */
export async function controllerFixture(options: ControllerFixtureOptions = {}): Promise<ControllerFixture> {
  const state = options.state ?? sampleProjectState();
  const mock = await mockProviders(options);
  const sessionOptions = typeof options.session === 'function' ? options.session(mock.providers) : options.session;
  const { session, store } = await openSession(state, sessionOptions);
  const background = options.background;
  const controller: AgentController = background === undefined
    ? new AgentController(session, mock.providers)
    : new AgentController(session, mock.providers, () => ({}), () => false, {
      store: new TaskStore(background.db ?? memoryDb()),
      ...(background.locks === undefined ? {} : { locksAvailable: () => background.locks === true }),
      ...(background.sleep === true ? { sleep: () => when(controller, (snapshot) => !snapshot.busy) } : {}),
    });
  return { ...mock, state, store, session, controller, tracked: track(session, controller) };
}
