/**
 * Owns the task-role routing model the Roles panel edits (provider-gateway §6): the role and
 * step display names, the RoleDraft and StepDraft shapes the form holds, and the pure mappings
 * between the stored RoleSettings record and those drafts. RolesPanel renders it; nothing here
 * touches the store.
 */
/* lingui-set comment="Interpolated values: DEBOUNCE_MAX_MS, DEBOUNCE_MIN_MS, DEMO_PROFILE_NAME, checkpointCap, checkpointDays, completion, entryCount, error, field, keptCount, keptDocuments, max, min, model, note, number, problem, product, profile, prompt, provider, requestsTotal, role, size" */

import type { MessageDescriptor } from '@lingui/core';
import { msg } from '@lingui/core/macro';
import { STEP_CLASSES, type StepClass, type TaskRole, type ThinkingLevel } from '@caotang/gateway';

import type { RoleRef, RoleSettings, RoleTargetRef } from '../../app/settings.js';

/** The task roles' display order and what each one is for (provider-gateway §6). */
export const ROLE_NAMES: readonly { readonly id: TaskRole; readonly label: MessageDescriptor; readonly hint: MessageDescriptor }[] = [
  { id: 'chat', label: msg`Chat`, hint: msg`the agent panel` },
  { id: 'drafting', label: msg`Drafting`, hint: msg`the prompt pack’s generations` },
  { id: 'background', label: msg`Background`, hint: msg`checks, encoding work and plans sent to the background` },
];

/** One step's destination as the form holds it: '' fields mean that step follows the role's own choice. */
export interface StepDraft {
  readonly profileId: string;
  readonly model: string;
  readonly thinking: string;
}

export const EMPTY_STEP: StepDraft = { profileId: '', model: '', thinking: '' };

/** A role row as the form holds it: '' fields mean the role's defaults (follow chat; the profile's own model). */
export interface RoleDraft {
  readonly profileId: string;
  readonly model: string;
  readonly thinking: string;
  /** The role's fallbacks, in order: at most two, and none until the writer picks one. */
  readonly fallbacks: readonly { readonly profileId: string }[];
  /** The steps this role routes on its own (provider-gateway §6): a step absent here follows the role's choice. */
  readonly steps: Readonly<Partial<Record<StepClass, StepDraft>>>;
}

/** What each step class is for, in the words the row uses (provider-gateway §6). */
export const STEP_NAMES: Readonly<Record<StepClass, MessageDescriptor>> = {
  plan: msg`Planning`,
  draft: msg`Drafts`,
  summarize: msg`Synopses`,
  review: msg`Reviews`,
  utility: msg`Encoding work`,
  read: msg`Reading`,
};

export const EMPTY_FALLBACK = { profileId: '' };

/** The stored routing as the three editable rows carry it: unpinned roles hold an empty draft. */
export function roleDraftsFor(roles: RoleSettings | undefined): Record<TaskRole, RoleDraft> {
  const stepsOf = (ref: RoleRef): Partial<Record<StepClass, StepDraft>> => {
    const steps: Partial<Record<StepClass, StepDraft>> = {};
    for (const step of STEP_CLASSES) {
      const entry = ref.steps?.[step];
      if (entry === undefined) continue;
      steps[step] = { profileId: entry.profileId, model: entry.model ?? '', thinking: entry.thinking ?? '' };
    }
    return steps;
  };
  const draft = (ref: RoleRef | 'follow' | undefined): RoleDraft =>
    ref === undefined || ref === 'follow'
      ? { profileId: '', model: '', thinking: '', fallbacks: [], steps: {} }
      : {
          profileId: ref.profileId,
          model: ref.model ?? '',
          thinking: ref.thinking ?? '',
          fallbacks: (ref.fallbacks ?? []).map((target) => ({ profileId: target.profileId })),
          steps: stepsOf(ref),
        };
  return { chat: draft(roles?.chat), drafting: draft(roles?.drafting), background: draft(roles?.background) };
}

/** The steps a role routes on its own, as the form writes them: a step left on "follow" is not stored at all. */
export function stepsWritten(draft: RoleDraft): Readonly<Partial<Record<StepClass, RoleTargetRef>>> | undefined {
  const written: Partial<Record<StepClass, RoleTargetRef>> = {};
  for (const step of STEP_CLASSES) {
    const entry = draft.steps[step];
    if (entry === undefined || entry.profileId === '') continue;
    written[step] = {
      profileId: entry.profileId,
      ...(entry.model.trim() === '' ? {} : { model: entry.model.trim() }),
      ...(entry.thinking === '' ? {} : { thinking: entry.thinking as ThinkingLevel }),
    };
  }
  return Object.keys(written).length === 0 ? undefined : written;
}

/** One role's fallbacks as the form writes them: the picked profiles in order, unsaved slots left out. */
export function fallbacksOf(draft: RoleDraft): readonly RoleTargetRef[] {
  const seen = new Set<string>();
  const kept: RoleTargetRef[] = [];
  for (const entry of draft.fallbacks) {
    if (entry.profileId === '' || entry.profileId === draft.profileId || seen.has(entry.profileId)) continue;
    seen.add(entry.profileId);
    kept.push({ profileId: entry.profileId });
    if (kept.length === 2) break;
  }
  return kept;
}
