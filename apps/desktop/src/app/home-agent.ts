// i18n: model-facing

/**
 * The no-project home agent's session (agent-harness.md, "Home session"). It is a real session over an empty in-memory
 * project so the existing panel and controller run unchanged, but its harness is restricted to help retrieval and the
 * setup actions. The empty project is never saved and no project tool exists in it.
 */

import type { SkillState } from '@caotang/skills';
import { err, ok, refusal, type ToolValue } from '@caotang/bus';
import { createEmptyManifest, createProjectState, HOME_AGENT_SESSION_PROJECT_ID, type RuntimeStore } from '@caotang/store';
import { HOME_SURFACE, homeToolEntries, type HomeToolName } from '@caotang/harness/home';
import type { HarnessOptions } from '@caotang/harness';

import { createProject, createNativeProject, type Opened } from './lifecycle.js';
import { pickNativeFolder } from './native-folders.js';
import { shadowOf } from './persistence-plan.js';
import { searchHomeHelp } from './home-help.js';
import { ProjectSession } from './session.js';
import type { HallChoice } from '../halls/hall-chooser-lazy.js';
import type { AppServices } from './services.js';
import { displayText } from './providers.js';

/** The reserved key the home conversation's rows use. It is shorter than a generated project id, so no project can collide with it. */
export const HOME_AGENT_PROJECT_ID = HOME_AGENT_SESSION_PROJECT_ID;

export interface HomeAgentActions {
  readonly openProviderSettings: () => void | Promise<void>;
  readonly openImport: (kind: 'bundle' | 'folder') => void | Promise<void>;
  readonly onOpened: (opened: Opened) => void;
}

const text = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const failed = (tool: HomeToolName, error: unknown) => err(refusal('io-error', `The action did not finish: ${text(error)}. Nothing was written.`, { target: tool }));

function value(data: ToolValue['data'], summary: string, recordEffect?: () => void): ToolValue {
  recordEffect?.();
  return { data, summary, affected: [] };
}

/** The async ports the restricted home harness wires. Every setup action has already been confirmed by its card before it reaches here. */
function homeAsyncPorts(store: RuntimeStore, services: AppServices, actions: () => HomeAgentActions): HarnessOptions['asyncPorts'] {
  return {
    'help.search': async (params) => {
      const query = typeof params['query'] === 'string' ? params['query'] : '';
      const limit = typeof params['limit'] === 'number' ? params['limit'] : 3;
      try {
        return ok(value({ query, answers: [...await searchHomeHelp(query, limit)] }, `searched the guide for “${query}”`));
      } catch (error) {
        return failed('help.search', error);
      }
    },
    'setup.openProviderSettings': async (_params, context) => {
      try {
        await actions().openProviderSettings();
        return ok(value({ opened: true }, 'opened Settings at Providers', context.recordEffect));
      } catch (error) {
        return failed('setup.openProviderSettings', error);
      }
    },
    'setup.testProvider': async (params, context) => {
      const wanted = typeof params['profile'] === 'string' ? params['profile'] : undefined;
      const profile = wanted === undefined
        ? services.providers.active()
        : services.providers.list().find((candidate) => candidate.id === wanted || candidate.name === wanted);
      if (profile === undefined) {
        return err(refusal('not-found', wanted === undefined ? 'No provider is active.' : `There is no provider profile “${wanted}”.`, { target: 'profile', correctiveHint: 'use setup.openProviderSettings to add or choose a provider' }));
      }
      try {
        const models = await services.providers.listModels(profile.id);
        const data = { profile: profile.name, ok: true, message: `The provider answered with ${models.length} ${models.length === 1 ? 'model' : 'models'}.` };
        return ok(value(data, `tested ${profile.name}`, context.recordEffect));
      } catch (error) {
        const data = { profile: profile.name, ok: false, message: displayText(error) };
        return ok(value(data, 'provider test failed', context.recordEffect));
      }
    },
    'setup.createProject': async (params, context) => {
      const title = typeof params['title'] === 'string' ? params['title'].trim() : '';
      const location = params['location'] === 'folder' ? 'folder' : 'browser';
      try {
        if (location === 'folder') {
          const folder = await pickNativeFolder('empty');
          if (folder === null) return err(refusal('invalid-params', 'No folder was chosen, so no project was created.', { target: 'location', correctiveHint: 'choose a folder, or use location browser' }));
          const outcome = await createNativeProject(store, folder, title);
          if (outcome.kind !== 'opened') return err(refusal('io-error', 'The folder project needs an answer in the Projects window before it can open.', { target: 'location' }));
          actions().onOpened(outcome.opened);
          return ok(value({ title, location, opened: true }, `created “${title}” in a folder`, context.recordEffect));
        }
        const template = typeof params['template'] === 'string' ? params['template'] : undefined;
        let hallId: string | undefined;
        let applyChosenHall: ((session: ProjectSession, choice: HallChoice) => Promise<readonly string[]>) | undefined;
        if (template !== undefined) {
          applyChosenHall = (await import('../halls/hall-chooser-lazy.js')).applyChosenHall;
          const { hallIndex } = await import('../halls/chooser-model.js');
          hallId = (await hallIndex()).find((entry) => entry.id === template)?.id;
          if (hallId === undefined) {
            return err(refusal('not-found', `There is no template “${template}”, so no project was created.`, { target: 'template', correctiveHint: 'use a hall id from the New project choices, or leave template out' }));
          }
        }
        const session = await createProject(store, title);
        const notices = hallId === undefined || applyChosenHall === undefined ? [] : await applyChosenHall(session, { hallId });
        actions().onOpened({ session, notices, droppedFields: [], copiedFrom: null });
        return ok(value({ title, location, opened: true }, `created “${title}”`, context.recordEffect));
      } catch (error) {
        return failed('setup.createProject', error);
      }
    },
    'setup.openImport': async (params, context) => {
      const kind = params['kind'] === 'folder' ? 'folder' : 'bundle';
      try {
        await actions().openImport(kind);
        return ok(value({ kind, opened: true }, `opened the ${kind} flow`, context.recordEffect));
      } catch (error) {
        return failed('setup.openImport', error);
      }
    },
  };
}

/** A home session. Its state exists only so the ordinary session, controller and panel have the shape they expect. */
/** The lazy extension accessor's implementation, kicked off when the home session is made (see use-boot-phase.ts). */
let lazyExtImpl: (() => readonly SkillState[]) | null = null;

export function createHomeAgentSession(runtimeStore: RuntimeStore, homeStore: RuntimeStore, services: AppServices, actions: () => HomeAgentActions): ProjectSession {
  const manifest = createEmptyManifest('Home');
  manifest.project.id = HOME_AGENT_PROJECT_ID;
  const state = createProjectState(manifest);
  void import('./extensions.js').then((module) => {
    lazyExtImpl = () => module.extensionSkillStates(module.extensionCommandsOf(services.db, services.mcp).mirror());
  });
  return new ProjectSession({
    store: homeStore,
    projectId: HOME_AGENT_PROJECT_ID,
    state,
    shadow: shadowOf(state),
    // The home agent reads the same extensions (extensions.md §5): they are the writer's, in app scope, for every session.
    extensionStates: () => lazyExtImpl?.() ?? [],
    agentHarness: {
      additionalEntries: homeToolEntries(),
      onlyTools: HOME_SURFACE,
      asyncPorts: homeAsyncPorts(runtimeStore, services, actions),
    },
  });
}
