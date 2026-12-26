/**
 * The existing agent panel mounted in the no-project home window. Its controller and restricted home session load together:
 * the window either has the whole agent or its loading state, never a half-mounted panel.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { t } from '@lingui/core/macro';
import { MemoryIndexedDb, openRuntimeStore, type RuntimeStore } from '@caotang/store';

import type { AgentController } from '../app/agent.js';
import { createHomeAgentSession, type HomeAgentActions } from '../app/home-agent.js';
import type { AppServices } from '../app/services.js';
import type { ProjectSession } from '../app/session.js';
import { contextConfigOf } from '../app/settings.js';
import { LazyBoundary, lazyView } from './lazy-view.js';
import { AgentPanel } from './AgentPanel.js';
import { AnchoredFoot } from './agent/anchored-foot.js';

interface HomeEntry {
  readonly ready: Promise<{ readonly session: ProjectSession; readonly controller: AgentController }>;
  readonly actions: { current: () => HomeAgentActions };
}

const entries = new WeakMap<RuntimeStore, WeakMap<AppServices, HomeEntry>>();

function entryFor(store: RuntimeStore, services: AppServices, actions: () => HomeAgentActions): HomeEntry {
  let byServices = entries.get(store);
  if (byServices === undefined) {
    byServices = new WeakMap();
    entries.set(store, byServices);
  }
  const existing = byServices.get(services);
  if (existing !== undefined) {
    existing.actions.current = actions;
    return existing;
  }
  const currentActions = { current: actions };
  const ready = (async () => {
    // When the app database itself is unavailable the conversation is ephemeral in memory: it must not fall back into the
    // project runtime database, where the reserved home id would become project-store data.
    const homeStore = services.db?.runtime ?? await openRuntimeStore(new MemoryIndexedDb(), 'home-agent');
    const session = createHomeAgentSession(store, homeStore, services, () => currentActions.current());
    const { AgentController: Controller } = await import('../app/agent.js');
    if (services.providers.active() === undefined) {
      // Without a key the built-in demo provider keeps the window useful. It has no network endpoint and never leaves the app.
      const demo = await services.providers.demoProfile();
      await services.providers.activate(demo.id).catch(() => undefined);
    }
    return {
      session,
      controller: new Controller(
        session,
        services.providers,
        () => contextConfigOf(services.settings.current().context),
        () => services.settings.current().agent.loadEveryTool,
        {},
        () => services.settings.current().agent,
        () => services.settings.current().agentSessions,
      ),
    };
  })();
  const made = { ready, actions: currentActions };
  byServices.set(services, made);
  void ready.catch(() => {
    if (byServices.get(services) === made) byServices.delete(services);
  });
  return made;
}

const ProviderSetup = lazyView(() => import('./ProviderSetup.js').then((module) => ({ default: module.ProviderSetup })));

export { agentCatalogueReady } from './agent-catalogue.js';

export interface HomeAgentPanelProps {
  readonly store: RuntimeStore;
  readonly services: AppServices;
  readonly actions: () => HomeAgentActions;
  readonly onClose: () => void;
}

export function HomeAgentPanel({ store, services, actions, onClose }: HomeAgentPanelProps): ReactNode {
  // The action provider is stable for this mounted desktop; `entryFor` replaces the cached one when a later desktop reuses the session.
  const [stableActions] = useState(() => actions);
  const [ready, setReady] = useState<{ readonly session: ProjectSession; readonly controller: AgentController } | null>(null);
  const [, refreshProviders] = useState(0);
  const [setupDismissed, setSetupDismissed] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const entry = entryFor(store, services, stableActions);
    let alive = true;
    let attached: AgentController | null = null;
    void entry.ready.then(({ session, controller }) => {
      if (!alive) return;
      controller.attach();
      attached = controller;
      setReady({ session, controller });
    }).catch(() => {
      if (alive) setLoadFailed(true);
    });
    return () => {
      alive = false;
      attached?.detach();
    };
  }, [store, services, stableActions, attempt]);


  if (loadFailed) {
    return (
      <div className="empty-state" role="alert" data-state="failed">
        <p>{t`The agent could not be loaded.`}</p>
        <button type="button" className="button" onClick={() => { setReady(null); setLoadFailed(false); setAttempt((count) => count + 1); }}>{t`Try again`}</button>
      </div>
    );
  }

  if (ready === null) {
    return (
      <div className="empty-state" role="status" data-state="loading">
        {t`Loading the agent…`}
      </div>
    );
  }

  const providerSetup = !setupDismissed && services.providers.active()?.kind === 'mock' ? (
    <LazyBoundary label={t`Provider setup`} variant="notice">
      <ProviderSetup
        providers={services.providers}
        autoFocus={false}
        onDone={(view) => {
          void services.providers.activate(view.id).then(() => refreshProviders((version) => version + 1)).catch(() => undefined);
        }}
        onClose={() => setSetupDismissed(true)}
      />
    </LazyBoundary>
  ) : null;

  return (
    <div className="wm-home-agent-panel" data-testid="home-agent-panel">
      <AnchoredFoot.Provider value={true}>
        <AgentPanel
          agent={ready.controller}
          session={ready.session}
          startIntent={null}
          open={true}
          onToggle={() => undefined}
          sample={false}
          placement="window"
          onClose={onClose}
          onOpenProviders={() => void stableActions().openProviderSettings()}
          allowGoals={false}
          beforeTurns={providerSetup}
        />
      </AnchoredFoot.Provider>
    </div>
  );
}
