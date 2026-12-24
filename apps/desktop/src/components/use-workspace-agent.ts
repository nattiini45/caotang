/**
 * The open project's agent, for the workspace: its controller, the recurring tasks that run through it, what it is doing, and the chat
 * window's model picker.
 */

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { unaskedEffort, type ThinkingLevel } from '@caotang/gateway';

import type { AgentController, SubmitOptions } from '../app/agent.js';
import { whenAgent } from '../app/agent-registry.js';
import { chatModelView, withChatModel, type ChatModelView } from '../app/chat-model.js';
import { deviceTimeZone, studioTicks } from '../app/native-os.js';
import { RecurringTasks } from '../app/recurring-tasks.js';
import type { AppServices } from '../app/services.js';
import type { ProjectSession } from '../app/session.js';
import { contextConfigOf, normalizeRoleSettings } from '../app/settings.js';
import type { AgentActivity } from './shell/regions.js';

export interface WorkspaceAgent {
  /** `null` until the controller's download has finished. */
  readonly agent: AgentController | null;
  readonly recurring: RecurringTasks | null;
  readonly activity: AgentActivity;
  /** Starts a turn once the controller has loaded: the request waits for it, so a click before the download is not lost. */
  readonly submit: (intent: string, options?: SubmitOptions) => void;
  readonly chatModel: ChatModelView;
  readonly pickChatModel: (profileId: string, modelId: string, thinking?: string) => void;
}

export function useWorkspaceAgent(session: ProjectSession, services: AppServices): WorkspaceAgent {
  // One agent controller per open project: its turns, its pending decision and its ghost belong to this session.
  // The budgets are read at each turn, so a change in Settings › Context applies to the next one (context-assembly §3).
  // The controller is its own download (the agent loop, the tool table and the task queue): the editor and the rails are drawn without
  // it, and it is made as soon as this project is open, so a queued background task resumes and a draft has somewhere to land.
  const [agent, setAgent] = useState<AgentController | null>(null);
  useEffect(() => {
    let alive = true;
    let made: AgentController | null = null;
    // Load the panel with the controller (agent drawer loading, #1023): the drawer appears once both are here,
    // instead of shifting once for the controller and again while its chunk arrives.
    void Promise.all([import('../app/agent.js'), import('./AgentPanel.js')]).then(([{ AgentController: Controller }]) => {
      const controller = new Controller(
        session,
        services.providers,
        () => contextConfigOf(services.settings.current().context),
        () => services.settings.current().agent.loadEveryTool,
        {},
        () => services.settings.current().agent,
        () => services.settings.current().agentSessions,
      );
      if (alive) {
        made = controller;
        controller.attach();
        setAgent(controller);
      }
    });
    return () => {
      alive = false;
      made?.detach();
      setAgent(null);
    };
  }, [session, services.providers, services.settings]);
  // What the agent is doing, for a shell that shows it with the agent out of sight (Modern's Ask, modern-interface.md §8.10). The
  // selector reads one field of the cached snapshot, so the workspace renders again only when the activity changes, not on every step.
  const activity = useSyncExternalStore(
    useCallback((listener: () => void) => (agent === null ? () => undefined : agent.subscribe(listener)), [agent]),
    (): AgentActivity => activityOf(agent),
  );
  const submit = useCallback(
    (intent: string, options?: SubmitOptions): void => {
      void whenAgent(session).then((controller) => controller.submit(intent, options));
    },
    [session],
  );
  // The project's recurring tasks (agent-harness.md §12): looked at as the project opens and every minute while the tab is visible.
  // A window closed to the tray is not a tab nobody is looking at: its timers still fire, so the due tasks are still looked at
  // (desktop.md §The tray and scheduled task runs). The zone is the operating system's when the shell reports it, so a schedule at
  // 09:00 is 09:00 on the writer's own clock.
  const recurring = useMemo(
    () => (agent === null ? null : new RecurringTasks({
      session,
      agent,
      enabledChecks: () => services.settings.current().coherence.enabledChecks,
      visible: () => studioTicks(),
      timeZone: () => deviceTimeZone() ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    })),
    [session, agent, services.settings],
  );
  useEffect(() => {
    if (recurring === null) return;
    void recurring.attach();
    return () => recurring.detach();
  }, [recurring]);

  // The chat window's model picker (provider-gateway §2, "One connection, many models"): every model picked under the writer's
  // provider connections, and the write a pick makes — the chat role's route, through the settings record the Task roles section
  // writes, so both surfaces show one choice.
  const { providers } = services;
  const levelsOf = (profileId: string, modelId: string): readonly ThinkingLevel[] => providers.gateway.modelCaps(profileId, modelId).effortLevels ?? [];
  const unaskedOf = (profileId: string, modelId: string): ThinkingLevel | undefined => unaskedEffort(providers.gateway.modelCaps(profileId, modelId));
  const chatModel = chatModelView(providers.list(), providers.roleSettings, providers.active()?.id ?? null, levelsOf, unaskedOf);
  const pickChatModel = (profileId: string, modelId: string, thinking?: string): void => {
    const active = providers.active();
    const chosen = withChatModel(
      providers.roleSettings,
      { profileId, model: modelId },
      active === undefined ? null : { profileId: active.id, defaultModel: active.defaultModel },
      // A level the writer picks is theirs to state: `''` clears it back to the provider default, and either way it is written even
      // where chat otherwise follows the active connection, because a level is not that connection's default.
      { ...(thinking === undefined ? {} : { level: thinking }), levels: levelsOf(profileId, modelId) },
    );
    providers.applyRoleSettings(normalizeRoleSettings(chosen));
    void services.settings.update({ provider: { roles: chosen } });
    agent?.refresh();
  };
  return { agent, recurring, activity, submit, chatModel, pickChatModel };
}

/** What the agent is doing: a turn working, a card waiting for the writer, or nothing. `idle` until the controller has loaded. */
function activityOf(agent: AgentController | null): AgentActivity {
  if (agent === null) return 'idle';
  const snapshot = agent.snapshot();
  if (snapshot.phase === 'parked-on-card' || snapshot.phase === 'parked-on-offer') return 'waiting';
  return snapshot.busy ? 'working' : 'idle';
}
