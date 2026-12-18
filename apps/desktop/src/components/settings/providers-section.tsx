/**
 * Owns the Settings Providers section: the profile list with each profile's state badges and
 * actions, the removal confirmation, the Setup and Edit forms, and the task roles, usage totals
 * and request log beneath it. Settings.tsx renders it for its section; changes notify the shell
 * through onChanged.
 */
/* lingui-set comment="Interpolated values: DEBOUNCE_MAX_MS, DEBOUNCE_MIN_MS, DEMO_PROFILE_NAME, checkpointCap, checkpointDays, completion, entryCount, error, field, keptCount, keptDocuments, max, min, model, note, number, problem, product, profile, prompt, provider, requestsTotal, role, size" */

import { useEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import { t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { AlertDialog, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from '@ui-sdk/react/alert-dialog';
import { isolate } from '@caotang/i18n';
import { isLocalBase, modelsOf, presetFor, type ProfileView } from '@caotang/gateway';

import type { AppServices } from '../../app/services.js';
import { nativeEgressAvailable } from '../../app/native-egress.js';
import { ProfileEditor } from '../ProfileEditor.js';
import { ProviderSetup } from '../ProviderSetup.js';
import { UsagePanel } from '../UsagePanel.js';
import { probeFailureMessage } from '../provider-probe-message.js';
import { FormMessage, type FormFeedback } from './form-message.js';
import { RequestLogPanel } from './request-log-panel.js';
import { RolesPanel } from './roles-panel.js';

export function ProvidersSection({ services, onChanged }: { services: AppServices; onChanged?: () => void }): ReactNode {
  // Whether this app makes the call itself: a badge about what a browser cannot reach would be false here.
  const native = nativeEgressAvailable();
  useLingui();
  const providers = services.providers;
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  useEffect(() => providers.subscribeVerification(refresh), [providers]);
  const [adding, setAdding] = useState(() => providers.list().every((profile) => profile.kind === 'mock'));
  const [editing, setEditing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<ProfileView | null>(null);
  const removeTrigger = useRef<HTMLButtonElement | null>(null);
  const providersHeading = useRef<HTMLHeadingElement>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<FormFeedback | null>(null);
  const profiles = providers.list();
  const active = providers.active();
  const editedProfile = editing === null ? undefined : providers.get(editing);

  const run = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setMessage(null);
    try {
      await work();
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : String(error), tone: 'error' });
    } finally {
      setBusy(false);
      refresh();
      onChanged?.();
    }
  };

  const remove = async (profile: ProfileView): Promise<void> => {
    await providers.remove(profile.id);
    if (editing === profile.id) setEditing(null);
    setMessage({
      text: t`Removed “${{ profile: isolate(profile.name) }}” and its stored key.`,
      tone: 'info',
    });
    void services.settings.update({ provider: { activeProfileId: providers.active()?.id ?? null } });
    providersHeading.current?.focus();
  };

  return (
    <section className="settings-section" aria-labelledby="settings-providers" data-panel-state={busy ? 'working' : 'idle'}>
      <h3 ref={providersHeading} id="settings-providers" tabIndex={-1}>
        <Trans>Providers</Trans>
      </h3>
      <p className="muted">
        {services.keychain ? (
          <Trans>
            The agent calls the active profile. Keys are held by this computer's keychain and never written into a project, and none of
            them reaches this page. The built-in demo profile answers only the three demo requests.
          </Trans>
        ) : (
          <Trans>
            The agent calls the active profile. Keys are encrypted in this browser and never written into a project. The built-in demo
            profile answers only the three demo requests.
          </Trans>
        )}
      </p>

      <ul className="profile-list" aria-label={t`Provider profiles`}>
        {profiles.map((profile) => {
          const card = presetFor(profile.kind === 'mock' ? 'mock' : profile.preset);
          return (
            <li key={profile.id} className={`profile-row${profile.isActive ? ' is-active' : ''}`} data-profile={profile.name} data-state={profile.kind === 'mock' ? 'demo' : (profile.verification?.kind ?? 'unknown')}>
              <div className="profile-meta">
                <span className="profile-name">{profile.name}</span>
                {profile.isActive ? (
                  <span className="badge is-active">
                    <Trans>Active</Trans>
                  </span>
                ) : null}
                {profile.kind === 'endpoint' && profile.verification?.kind !== 'verified' ? (
                  <span className="badge"><Trans>Not verified</Trans></span>
                ) : null}
                {profile.verification?.kind === 'checking' ? (
                  <span className="muted" role="status"><Trans>Checking this profile…</Trans></span>
                ) : profile.verification?.kind === 'failed' ? (
                  <span className="muted"><Trans>Edit and save this profile to check it again.</Trans></span>
                ) : null}
                <span className="muted">
                  {/* The demo profile's model id is an internal name, so the row says what the profile is and nothing more. */}
                  {profile.kind === 'mock' ? (
                    t`Demo, no key`
                  ) : (
                    <>
                      {card?.name ?? t`OpenAI-compatible endpoint`} · {profile.baseUrl} · {modelsOf(profile).length === 1
                        ? profile.defaultModel
                        : t`${{ count: modelsOf(profile).length }} models: ${{ models: modelsOf(profile).join(', ') }}`}
                    </>
                  )}
                </span>
                {card?.cors === 'blocked' && !native ? (
                  <span className="badge">
                    <Trans>Desktop app or hosted only</Trans>
                  </span>
                ) : null}
                {/* Tied to the profile as it resolves: shown only while its address is this computer's. */}
                {card?.local !== undefined && isLocalBase(profile.baseUrl) ? (
                  <span className="badge">
                    <Trans>Your text stays on this computer</Trans>
                  </span>
                ) : null}
                {profile.responseFormat !== undefined ? (
                  <span className="muted">
                    {profile.responseFormat.supportsJsonObject ? (
                      <Trans>Structured output accepted</Trans>
                    ) : (
                      <Trans>Structured output not accepted</Trans>
                    )}
                  </span>
                ) : null}
              </div>
              <div className="profile-actions">
                {!profile.isActive ? (
                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        const outcome = await providers.activate(profile.id);
                        setMessage({
                          text:
                            outcome.note === undefined
                              ? t`“${{ profile: isolate(profile.name) }}” is now the active profile.`
                              : t`“${{ profile: isolate(profile.name) }}” is now the active profile. ${{ note: outcome.note }}`,
                          tone: 'info',
                        });
                        void services.settings.update({ provider: { activeProfileId: profile.id } });
                      })
                    }
                  >
                    <Trans>Use this profile</Trans>
                  </button>
                ) : null}
                <button type="button" className="button is-quiet" disabled={busy} onClick={() => { setAdding(false); setEditing(profile.id); }}>
                  <Trans>Edit</Trans>
                </button>
                <button
                  type="button"
                  className="button is-quiet is-danger"
                  disabled={busy}
                  aria-label={t`Remove ${{ profile: profile.name }}`}
                  onClick={(event) => {
                    removeTrigger.current = event.currentTarget;
                    setRemoving(profile);
                  }}
                >
                  <Trans>Remove</Trans>
                </button>
              </div>
            </li>
          );
        })}
      </ul>

      <AlertDialog open={removing !== null} onOpenChange={(open, details) => {
        if (open || removing === null) return;
        setRemoving(null);
        if (details.returnValue === 'confirm') void run(() => remove(removing));
      }}>
        <AlertDialogContent className="confirm provider-removal" finalFocus={() => removeTrigger.current}>
          <div className="confirm-body">
            <AlertDialogTitle>{t`Remove provider “${{ profile: isolate(removing?.name ?? '') }}”?`}</AlertDialogTitle>
            <div className="confirm-text"><AlertDialogDescription><Trans>This removes the provider profile and its stored key.</Trans></AlertDialogDescription></div>
            <div className="confirm-actions">
              <AlertDialogClose className="button"><Trans>Cancel</Trans></AlertDialogClose>
              <AlertDialogClose className="button is-danger" value="confirm" data-agent-confirm={t`This removes the provider profile and its stored key.`}>
                <Trans>Remove provider</Trans>
              </AlertDialogClose>
            </div>
          </div>
        </AlertDialogContent>
      </AlertDialog>

      {adding ? (
        <ProviderSetup
          providers={providers}
          onDone={(view) => {
            void services.settings.update({ provider: { activeProfileId: view.id } });
            refresh();
            onChanged?.();
          }}
          onClose={() => setAdding(false)}
        />
      ) : editedProfile !== undefined ? (
        <ProfileEditor
          key={editedProfile.id}
          providers={providers}
          profile={editedProfile}
          onClose={() => setEditing(null)}
          onSaved={(outcome) => {
            setEditing(null);
            setMessage(
              outcome.probeError === undefined
                ? { text: t`Saved “${{ profile: isolate(outcome.view.name) }}”.`, tone: 'info' }
                : { ...probeFailureMessage(outcome.view.name, outcome.probeFailure), tone: 'error' },
            );
            refresh();
            onChanged?.();
          }}
        />
      ) : (
        <button type="button" className="button" disabled={busy} onClick={() => setAdding(true)}>
          <Trans>Add a provider</Trans>
        </button>
      )}

      <FormMessage message={message} />

      <RolesPanel services={services} onSaved={(text) => setMessage({ text, tone: 'info' })} />
      <UsagePanel services={services} />
      <RequestLogPanel services={services} />
      {active === undefined ? (
        <p className="status-line is-error">
          <Trans>No provider is active, so the agent cannot run.</Trans>
        </p>
      ) : null}
    </section>
  );
}
