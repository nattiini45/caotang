/**
 * Settings (ui-modules §5): a dialog with four sections. Providers holds the profiles, the save-time probe, the usage totals
 * and the request log. Writing holds the session target and the autosave debounce. Appearance holds the theme and the interface (Classic or Modern). Data holds the
 * browser's storage answer, the checkpoint figures and their limits.
 *
 * Every field is validated where it is typed, and the store answers the rest. A probe that fails is shown beside the profile
 * it concerns, never as a toast alone (context-assembly §6).
 */
/* lingui-set comment="Interpolated values: DEBOUNCE_MAX_MS, DEBOUNCE_MIN_MS, DEMO_PROFILE_NAME, checkpointCap, checkpointDays, completion, entryCount, error, field, keptCount, keptDocuments, max, min, model, note, number, problem, product, profile, prompt, provider, requestsTotal, role, size" */

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { i18n } from '@lingui/core';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import type { RuntimeStore } from '@caotang/store';
import './settings-controls.css';

import type { AppServices } from '../app/services.js';
import type { ProjectSession } from '../app/session.js';
import type { StorageHost } from '../app/storage.js';
import { preloadCatalogues } from '../i18n/preload-catalogues.js';
import { CoherenceSection } from './CoherenceSettings.js';
import { ContextSection } from './ContextSection.js';
import { ExtensionsSection } from './ExtensionsSection.js';
import { HookSettings } from './HookSettings.js';
import { MacrosPanel } from './MacrosPanel.js';
import { McpSection } from './McpSection.js';
import { OpenOnDesktop, useNarrow } from './narrow.js';
import { Modal, useModalDialog } from './modal.js';
import { AgentSection } from './settings/agent-section.js';
import { AppearanceSection } from './settings/appearance-section.js';
import { DataSection } from './settings/data-section.js';
import { ProvidersSection } from './settings/providers-section.js';
import { SECTIONS, type SettingsSection } from './settings/sections.js';
import { WritingSection } from './settings/writing-section.js';
export { settingsCatalogueReady } from './settings-catalogue.js';
export type { SettingsSection } from './settings/sections.js';

export interface SettingsProps {
  readonly services: AppServices;
  /** The project in view, when there is one: its checkpoints and its storage figures belong to it. */
  readonly session: ProjectSession | null;
  readonly store: RuntimeStore | null;
  readonly initialSection?: SettingsSection;
  readonly onClose: () => void;
  /** Called when a macro's run has started, so the agent panel is open for the card it shows. */
  readonly onOpenAgent?: () => void;
  /** Called after a provider changes, so a view that shows the active provider reads it again. */
  readonly onProvidersChanged?: () => void;
  /** The storage bridge; tests pass their own. Defaults to the browser's. */
  readonly storage?: StorageHost | null;
}

export function Settings({
  services,
  session,
  store,
  initialSection = 'providers',
  onClose,
  onOpenAgent,
  onProvidersChanged,
  storage,
}: SettingsProps): ReactNode {
  const ref = useRef<HTMLDialogElement>(null);
  const [section, setSection] = useState<SettingsSection>(initialSection);
  const narrow = useNarrow();
  useModalDialog(ref);
  // The language picker lives here; warm the lazy catalogues while the writer reads the sections, so a
  // choice resolves from the module cache instead of waiting on a cold download (i18n.md §3.3).
  useEffect(() => {
    void preloadCatalogues();
  }, []);

  return (
    <Modal
      ref={ref}
      className="settings"
      aria-labelledby="settings-title"
      data-testid="settings"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className="settings-frame">
        <header className="settings-head">
          <h2 id="settings-title">
            <Trans>Settings</Trans>
          </h2>
          <button type="button" className="button is-quiet" onClick={onClose}>
            <Trans>Close</Trans>
          </button>
        </header>
        <div className="settings-layout">
          <nav className="settings-nav" aria-label={t`Settings sections`}>
            {SECTIONS.map((entry) => (
              <button
                key={entry.id}
                type="button"
                data-section={entry.id}
                className={`settings-nav-item${section === entry.id ? ' is-current' : ''}`}
                aria-current={section === entry.id ? 'page' : undefined}
                onClick={() => setSection(entry.id)}
              >
                {i18n._(entry.label)}
              </button>
            ))}
          </nav>
          <div className="settings-body">
            {section === 'providers' ? <ProvidersSection services={services} onChanged={onProvidersChanged} /> : null}
            {section === 'context' ? <ContextSection services={services} session={session} /> : null}
            {section === 'agent' ? <AgentSection services={services} session={session} /> : null}
            {section === 'macros' ? (
              <MacrosPanel
                session={session}
                onRan={() => {
                  onOpenAgent?.();
                  onClose();
                }}
              />
            ) : null}
            {section === 'writing' ? <WritingSection services={services} /> : null}
            {section === 'hooks' ? <HookSettings session={session} services={services} /> : null}
            {section === 'coherence' ? <CoherenceSection services={services} /> : null}
            {section === 'mcp' ? narrow ? <OpenOnDesktop feature="mcp" /> : <McpSection mcp={services.mcp} session={session} /> : null}
            {section === 'extensions' ? <ExtensionsSection services={services} /> : null}
            {section === 'appearance' ? <AppearanceSection services={services} /> : null}
            {section === 'data' ? <DataSection services={services} session={session} store={store} storage={storage} /> : null}
          </div>
        </div>
      </div>
    </Modal>
  );
}
