/**
 * Owns the Settings Agent section: the "Load every tool on every request" switch, the per-tab
 * agent traces switch, and the AgentModeSettings and AgentRulesSettings panels below them,
 * read live from the settings service. Settings.tsx renders it for its section.
 */
/* lingui-set comment="Interpolated values: DEBOUNCE_MAX_MS, DEBOUNCE_MIN_MS, DEMO_PROFILE_NAME, checkpointCap, checkpointDays, completion, entryCount, error, field, keptCount, keptDocuments, max, min, model, note, number, problem, product, profile, prompt, provider, requestsTotal, role, size" */

import { useState, useSyncExternalStore, type ReactNode } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';

import type { AppServices } from '../../app/services.js';
import type { ProjectSession } from '../../app/session.js';
import { AgentModeSettings } from '../AgentModeSettings.js';
import { AgentRulesSettings } from '../AgentRulesSettings.js';
import { FormMessage } from './form-message.js';

export function AgentSection({ services, session }: { services: AppServices; session: ProjectSession | null }): ReactNode {
  const [loadEvery, setLoadEvery] = useState(services.settings.current().agent.loadEveryTool);
  // Read live, so the Trace tab's own switch and this one never disagree.
  const keepTraces = useSyncExternalStore(services.settings.subscribe, services.settings.current).agent.keepTraces;
  const [message, setMessage] = useState<string | null>(null);
  const [traceMessage, setTraceMessage] = useState<{ readonly text: string; readonly tone: 'info' | 'error' } | null>(null);

  const change = (next: boolean): void => {
    setLoadEvery(next);
    void services.settings.update({ agent: { loadEveryTool: next } }).then((error) => {
      setMessage(error ?? t`Saved. It applies to the agent’s next request.`);
    });
  };

  return (
    <section className="settings-section" aria-labelledby="settings-agent">
      <h3 id="settings-agent">
        <Trans>Agent</Trans>
      </h3>
      <p className="settings-note">
        <Trans>
          The agent starts each request with a short list of tools and finds the others with a search when a task needs them. Some models
          search poorly. Turn this on to give such a model every tool on every request, at the cost of a longer prompt each time.
        </Trans>
      </p>
      <label className="settings-check">
        <input type="checkbox" checked={loadEvery} data-testid="agent-load-every-tool" onChange={(event) => change(event.target.checked)} />
        <Trans>
          <span>Load every tool on every request</span>
        </Trans>
      </label>
      <FormMessage message={message === null ? null : { text: message, tone: 'info' }} />
      <p className="settings-note">
        <Trans>The Trace tab shows what each turn sent to the model and got back. It holds your prompts and manuscript text, only in this tab’s memory, and a
        reload clears it. Turn it off to gather nothing.</Trans>
      </p>
      <label className="settings-check">
        <input
          type="checkbox"
          checked={keepTraces}
          data-testid="agent-keep-traces"
          onChange={(event) => {
            void services.settings.update({ agent: { keepTraces: event.target.checked } }).then((error) => {
              setTraceMessage(error === null ? { text: t`Saved. It applies to what the agent records next.`, tone: 'info' } : { text: error, tone: 'error' });
            });
          }}
        />
        <span><Trans>Keep agent traces for this tab</Trans></span>
      </label>
      <FormMessage message={traceMessage} />
      <AgentModeSettings services={services} />
      <AgentRulesSettings services={services} session={session} />
    </section>
  );
}
