/**
 * Owns the task-role routing panel (provider-gateway §6): TargetFields (a destination's model
 * and thinking-level controls, shared by a role's row and its per-step rows) and RolesPanel,
 * the form that edits each role's profile, model, level, steps and fallbacks and saves them
 * through the provider service and the settings. ProvidersSection renders it.
 */
/* lingui-set comment="Interpolated values: DEBOUNCE_MAX_MS, DEBOUNCE_MIN_MS, DEMO_PROFILE_NAME, checkpointCap, checkpointDays, completion, entryCount, error, field, keptCount, keptDocuments, max, min, model, note, number, problem, product, profile, prompt, provider, requestsTotal, role, size" */

import { useState, type FormEvent, type ReactNode } from 'react';
import { i18n } from '@lingui/core';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { modelsOf, unaskedEffort, type ProfileView, type TaskRole, type ThinkingLevel } from '@caotang/gateway';

import type { AppServices } from '../../app/services.js';
import { ROLE_STEP_ROWS, type RoleRef, type RoleSettings } from '../../app/settings.js';
import { useComposingEnter } from '../shared.js';
import { THINKING_LEVEL_NAMES } from '../thinking-levels.js';
import { EMPTY_FALLBACK, EMPTY_STEP, ROLE_NAMES, STEP_NAMES, fallbacksOf, roleDraftsFor, stepsWritten, type RoleDraft, type StepDraft } from './role-model.js';

/**
 * A destination's model and thinking-level controls, for a role's own choice and for a step's (provider-gateway §6): the model list,
 * a field with the destination's default as its placeholder, and the level control the model's capability row allows, which the caller
 * reads for the profile and model it resolved. One component, so a step offers exactly what its role does.
 */
function TargetFields({ label, profile, model, thinking, levels, unasked, listId, onChange }: {
  readonly label: string;
  readonly profile: ProfileView;
  readonly model: string;
  readonly thinking: string;
  readonly levels: readonly ThinkingLevel[];
  readonly unasked: ThinkingLevel | undefined;
  readonly listId: string;
  readonly onChange: (next: { readonly model: string; readonly thinking: string }) => void;
}): ReactNode {
  // The models this connection holds (provider-gateway §2, "One connection, many models"): the same list the chat window's picker
  // shows, because a role sends through that key. A model the connection no longer holds still shows while it is stored, and a
  // provider that lists nothing to pick from falls back to a typed name, so an older record stays editable.
  const held = modelsOf(profile);
  return (
    <>
      {held.length > 1 ? (
        <select
          aria-label={t`${{ destination: label }} model`}
          value={model === '' ? '' : model}
          onChange={(event) => onChange({ model: event.target.value, thinking: '' })}
        >
          <option value="">{t`The connection’s default`}</option>
          {[...new Set([...held, ...(model === '' || held.includes(model) ? [] : [model])])].map((modelOption) => (
            <option key={modelOption} value={modelOption}>
              {modelOption}
            </option>
          ))}
        </select>
      ) : (
        <input
          aria-label={t`${{ destination: label }} model`}
          list={listId}
          placeholder={profile.defaultModel}
          value={model}
          onChange={(event) => onChange({ model: event.target.value, thinking })}
        />
      )}
      <datalist id={listId}>
        {held.map((modelOption) => (
          <option key={modelOption} value={modelOption} />
        ))}
      </datalist>
      {/* The model's capability row decides whether a thinking control exists at all: no documented levels,
          no control (provider-gateway §3 — a level the row does not list is never sent). */}
      {levels.length > 0 ? (
        <select
          aria-label={t`${{ destination: label }} thinking level`}
          value={levels.includes(thinking as ThinkingLevel) ? thinking : (unasked ?? '')}
          onChange={(event) => onChange({ model, thinking: event.target.value })}
        >
          {unasked === undefined ? <option value="">{t`Provider default`}</option> : null}
          {levels.map((level) => (
            <option key={level} value={level}>
              {i18n._(THINKING_LEVEL_NAMES[level])}
            </option>
          ))}
        </select>
      ) : null}
    </>
  );
}

/**
 * The task-role routing (provider-gateway §6): which profile each kind of call runs on, and the model and thinking
 * level its requests default to. Drafting and background follow the chat choice unless they are pinned; chat with no
 * pin is the active profile. The record lives in the settings; the provider service holds the live copy its resolver
 * reads, so both are written here.
 */
export function RolesPanel({ services, onSaved }: { services: AppServices; onSaved: (text: string) => void }): ReactNode {
  const providers = services.providers;
  const profiles = providers.list();
  const [drafts, setDrafts] = useState<Record<TaskRole, RoleDraft>>(() => roleDraftsFor(providers.roleSettings));
  const [message, setMessage] = useState<string | null>(null);
  // The role rows save on Enter (ui-modules §2.5): the mark from the keydown keeps a composing Enter from saving them.
  const ime = useComposingEnter();

  const save = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (ime.takesSubmit()) return;
    const ref = (draft: RoleDraft): RoleRef | undefined => {
      const profile = profiles.find((entry) => entry.id === draft.profileId);
      if (profile === undefined) return undefined;
      const fallbacks = fallbacksOf(draft);
      const steps = stepsWritten(draft);
      return {
        profileId: profile.id,
        ...(draft.model.trim() === '' ? {} : { model: draft.model.trim() }),
        ...(draft.thinking === '' ? {} : { thinking: draft.thinking as ThinkingLevel }),
        ...(fallbacks.length === 0 ? {} : { fallbacks }),
        ...(steps === undefined ? {} : { steps }),
      };
    };
    const chat = ref(drafts.chat);
    const drafting = ref(drafts.drafting);
    const background = ref(drafts.background);
    // Nothing pinned anywhere is stored as no record at all — absent is what following already means.
    const roles: RoleSettings | null =
      chat === undefined && drafting === undefined && background === undefined
        ? null
        : { ...(chat === undefined ? {} : { chat }), drafting: drafting ?? 'follow', background: background ?? 'follow' };
    // The service's live cell first, so the next request routes by it; the settings record follows for the next open.
    providers.applyRoleSettings(roles === null ? undefined : roles);
    void services.settings.update({ provider: { roles } }).then((error) => {
      if (error !== null) setMessage(error);
      else onSaved(t`Saved the task roles.`);
    });
  };

  return (
    <section aria-labelledby="settings-roles">
      <h4 id="settings-roles">
        <Trans>Task roles</Trans>
      </h4>
      <p className="muted">
        <Trans>
          Each kind of call can run on its own profile, model and thinking level. Drafting and background follow the chat choice unless
          they are pinned; chat with no pin is the active profile.
        </Trans>
      </p>
      <p className="muted">
        <Trans>
          A role can name up to two fallbacks. One answers only when the role’s own profile is rate-limited, overloaded or unreachable,
          and only before any of the reply has arrived; the request, context included, then goes to that profile.
        </Trans>
      </p>
      <form className="role-rows" onKeyDown={ime.noteKey} onSubmit={save}>
        {ROLE_NAMES.map(({ id, label, hint }) => {
          const labelText = i18n._(label);
          const draft = drafts[id];
          const pinned = profiles.find((entry) => entry.id === draft.profileId);
          const modelId = draft.model.trim() !== '' ? draft.model.trim() : (pinned?.defaultModel ?? '');
          // The levels the profile resolves to: the row's, with the profile's own request parameters over them.
          const caps = pinned !== undefined && modelId !== '' ? providers.gateway.modelCaps(pinned.id, modelId) : {};
          const levels = caps.effortLevels ?? [];
          return (
            <div className="role-row" key={id}>
              <span className="role-title">
                {labelText} <span className="muted">· {i18n._(hint)}</span>
              </span>
              <select
                aria-label={t`${{ role: labelText }} profile`}
                value={pinned?.id ?? ''}
                // The row keeps the fallbacks it already lists: picking a profile resets the model and level, never the order.
                onChange={(event) => setDrafts({ ...drafts, [id]: { ...draft, profileId: event.target.value, model: '', thinking: '' } })}
              >
                <option value="">{id === 'chat' ? t`Active profile` : t`Follow chat`}</option>
                {profiles.map((profile) => (
                  <option key={profile.id} value={profile.id}>
                    {profile.name}
                  </option>
                ))}
              </select>
              {pinned !== undefined ? (
                <TargetFields
                  label={labelText}
                  profile={pinned}
                  model={draft.model}
                  thinking={draft.thinking}
                  levels={levels}
                  unasked={unaskedEffort(caps)}
                  listId={`role-models-${id}`}
                  onChange={(next) => setDrafts({ ...drafts, [id]: { ...draft, ...next } })}
                />
              ) : null}
              {/* Only a pinned role has a destination a step can differ from: an unpinned row's steps would be dropped on save. */}
              {pinned === undefined || ROLE_STEP_ROWS[id] === undefined ? null : (
                <details className="role-steps">
                  <summary>{t`Per step`}</summary>
                  <p className="muted">
                    <Trans>
                      Each kind of step can run on a profile of its own; one left on follow runs wherever the role runs. A step’s request,
                      context included, goes to the profile you pick here.
                    </Trans>
                  </p>
                  {ROLE_STEP_ROWS[id]?.map((step) => {
                    const entry = draft.steps[step] ?? EMPTY_STEP;
                    const stepProfile = profiles.find((profile) => profile.id === entry.profileId);
                    const stepModel = entry.model.trim() !== '' ? entry.model.trim() : (stepProfile?.defaultModel ?? '');
                    const stepCaps = stepProfile !== undefined && stepModel !== '' ? providers.gateway.modelCaps(stepProfile.id, stepModel) : {};
                    const stepLevels = stepCaps.effortLevels ?? [];
                    const stepLabel = i18n._(STEP_NAMES[step]);
                    const update = (next: StepDraft): void => {
                      setDrafts({ ...drafts, [id]: { ...draft, steps: { ...draft.steps, [step]: next } } });
                    };
                    return (
                      <div className="role-step-row" key={step}>
                        <span>{stepLabel}</span>
                        <select
                          aria-label={t`${{ step: stepLabel }} profile`}
                          value={entry.profileId}
                          // Picking a profile resets that step's model and level; leaving follow drops the step's own choice.
                          onChange={(event) => update(event.target.value === '' ? EMPTY_STEP : { profileId: event.target.value, model: '', thinking: '' })}
                        >
                          <option value="">{t`Follow ${{ role: labelText }}`}</option>
                          {profiles.map((profile) => (
                            <option key={profile.id} value={profile.id}>
                              {profile.name}
                            </option>
                          ))}
                        </select>
                        {stepProfile !== undefined ? (
                          <TargetFields
                            label={stepLabel}
                            profile={stepProfile}
                            model={entry.model}
                            thinking={entry.thinking}
                            levels={stepLevels}
                            unasked={unaskedEffort(stepCaps)}
                            listId={`step-models-${id}-${step}`}
                            onChange={(next) => update({ ...entry, ...next })}
                          />
                        ) : null}
                      </div>
                    );
                  })}
                </details>
              )}
              <div className="role-fallbacks">
                <span className="muted">{t`Fallbacks, in order`}</span>
                {[0, 1].map((slot) => {
                  const value = draft.fallbacks[slot]?.profileId ?? '';
                  // The other slot's profile and the role's own are never offered: a list names each destination once.
                  const taken = new Set([pinned?.id ?? '', draft.fallbacks[slot === 0 ? 1 : 0]?.profileId ?? '']);
                  return (
                    <select
                      key={slot}
                      aria-label={t`${{ role: labelText }} fallback ${{ slot: slot + 1 }}`}
                      value={value}
                      onChange={(event) => {
                        const next = [draft.fallbacks[0] ?? EMPTY_FALLBACK, draft.fallbacks[1] ?? EMPTY_FALLBACK];
                        next[slot] = { profileId: event.target.value };
                        setDrafts({ ...drafts, [id]: { ...draft, fallbacks: next } });
                      }}
                    >
                      <option value="">{t`No fallback`}</option>
                      {profiles.filter((profile) => !taken.has(profile.id)).map((profile) => (
                        <option key={profile.id} value={profile.id}>
                          {profile.name}
                        </option>
                      ))}
                    </select>
                  );
                })}
              </div>
            </div>
          );
        })}
        <div className="profile-form-actions">
          <button type="submit" className="button">
            <Trans>Save task roles</Trans>
          </button>
        </div>
      </form>
      {message !== null ? (
        <p className="form-message is-error" role="alert">
          {message}
        </p>
      ) : null}
    </section>
  );
}
