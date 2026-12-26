/**
 * The hall line in Project details ([halls.md §2, §5.2](../../../docs/architecture/halls.md)): which hall this project has, what changing it would
 * add, and how to take it away again.
 *
 * **Nothing here removes anything.** Change hall and Add from another hall are the same additive apply that made the skeleton, and Remove hall
 * clears the hall key and the codex labels and nothing else — the skeleton is the writer's work by then, and this card says what the hall made
 * before it offers to forget which hall it was. A rule the hall carries is a button that writes nothing until it is pressed (H3), and a hall
 * whose instructions the project already has are offered beside an unticked box (H7).
 *
 * The definitions come from the reader the shells already use, so the card shows the same order and labels the project is living under.
 */
import { plural, t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useEffect, useMemo, useState, type ReactNode } from 'react';

import type { ProjectHook } from '@caotang/bus';
import { planHallApply, previewOf, type HallDefinition, type HallPreviewItem, type StarterRule, type Starter } from '@caotang/halls';

import { hallDefinition } from '../app/hall-model.js';
import { hallIndex } from '../halls/chooser-model.js';
import { hallOfHookOrigin, hallTitleOf, previousHallHooks } from './hall-details-model.js';
import { useReport } from './shared.js';
import './hall-details.css';
import type { ProjectSession } from '../app/session.js';

/* lingui-set comment="The hall card. Interpolated values: hall is the hall's own name, starter is one of its starting points, and the counts are numbers of things." */

/** What the card is doing: reading, adding, removing, or nothing. */
type Busy = 'adding' | 'removing' | null;

interface Candidate {
  readonly hall: HallDefinition;
  readonly starter: Starter;
  readonly sameAsCurrent: boolean;
}

/**
 * The halls a writer can pick here, with their starters: the one this project already has first (it is the default of Change hall), then the
 * others from the index. A definition that will not read is left out rather than shown as a hall that cannot be applied.
 */
function useCandidates(currentId: string | undefined, language: string): readonly Candidate[] | undefined {
  const [candidates, setCandidates] = useState<readonly Candidate[] | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void (async () => {
      const index = await hallIndex();
      const ids = [currentId, ...index.map((entry) => entry.id)].filter((id): id is string => id !== undefined);
      const unique = [...new Set(ids)];
      const loaded = await Promise.all(unique.map(async (id) => ({ id, hall: await hallDefinition(id) })));
      if (!live) return;
      const list: Candidate[] = [];
      for (const { id, hall } of loaded) {
        if (hall === undefined) continue;
        for (const starter of hall.starters) {
          list.push({ hall, starter, sameAsCurrent: id === currentId });
        }
      }
      setCandidates(list);
    })();
    return () => {
      live = false;
    };
  }, [currentId, language]);
  return candidates;
}

/** One starter's label, in the writer's language, falling back to English once as its content does. */
function starterName(starter: Starter, language: string): string {
  return starter.titles[language.split('-')[0] ?? 'en']?.name ?? starter.titles['en']?.name ?? starter.id;
}

/**
 * One item of the preview, in the writer's words: a goal is the only kind whose `name` is a number, so it is worded rather than shown bare,
 * and every other kind is the name the plan resolved.
 */
function addNameOf(item: HallPreviewItem): string {
  if (item.kind !== 'goal') return item.name;
  const target = Number(item.name);
  return Number.isFinite(target) ? plural(target, { one: `a goal of # word`, other: `a goal of # words` }) : t`a goal`;
}

/** What a rule says in one line: what it does to which tool, and the hall's own note when it has one. */
function ruleLine(rule: StarterRule): string {
  return rule.note === undefined ? `${rule.effect} ${rule.tool}` : `${rule.effect} ${rule.tool} — ${rule.note}`;
}

export function HallDetails({ session }: { readonly session: ProjectSession }): ReactNode {
  const report = useReport();
  const manifest = session.state.manifest;
  const language = manifest.project.language ?? 'en';
  const current = manifest.hall;
  const candidates = useCandidates(current?.id, language);
  const [pick, setPick] = useState<string | null>(null);
  const [replaceInstructions, setReplaceInstructions] = useState(false);
  const [busy, setBusy] = useState<Busy>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);

  // The chosen candidate: the one the writer picked, or the project's own starter, which is what Change hall starts from.
  const chosen = useMemo(() => {
    if (candidates === undefined) return undefined;
    if (pick !== null) return candidates.find((candidate) => `${candidate.hall.id}/${candidate.starter.id}` === pick);
    return candidates.find((candidate) => candidate.sameAsCurrent && candidate.starter.id === current?.starter) ?? candidates.find((candidate) => candidate.sameAsCurrent) ?? candidates[0];
  }, [candidates, pick, current?.starter]);

  const plan = useMemo(() => {
    if (chosen === undefined) return undefined;
    const result = planHallApply(chosen.hall, chosen.starter.id, { language, hasInstructions: session.state.agentFiles.instructions !== undefined }, { replaceInstructions });
    return result.ok ? result.plan : { refused: result.message } as const;
  }, [chosen, language, replaceInstructions, session]);

  const preview = plan === undefined || 'refused' in plan ? undefined : previewOf(plan, manifest.codexTypeLabels ?? {});

  const apply = async (): Promise<void> => {
    if (chosen === undefined || plan === undefined || 'refused' in plan) return;
    setBusy('adding');
    try {
      const outcome = session.dispatch('hall.apply', plan.params);
      if (!outcome.ok) {
        report({ text: t`The hall was not applied. ${{ reason: outcome.error.message }}`, tone: 'error' });
        return;
      }
      report({ text: t`Added ${{ hall: hallTitleOf(chosen.hall, language) }}. Nothing already in the project was changed.`, tone: 'info' });
      setPick(null);
      setReplaceInstructions(false);
    } finally {
      setBusy(null);
    }
  };

  const remove = (): void => {
    setBusy('removing');
    try {
      const outcome = session.dispatch('hall.clear', {});
      if (!outcome.ok) {
        // A project that has no hall has nothing to forget: that is an answer, not a failure, and the button should not have been offered.
        const nothing = outcome.error.details?.changesNothing === true;
        if (nothing) {
          setConfirmRemove(false);
          report({ text: t`This project has no hall to remove.`, tone: 'info' });
          return;
        }
        report({ text: t`The hall was not removed. ${{ reason: outcome.error.message }}`, tone: 'error' });
        return;
      }
      report({ text: t`Removed the hall. Everything it made is still in the project.`, tone: 'info' });
      setConfirmRemove(false);
    } finally {
      setBusy(null);
    }
  };

  // Hooks a hall other than this project's current one wrote are offered for removal one at a time, and stay until the writer removes one.
  const previousHooks = previousHallHooks(manifest.agent?.hooks ?? [], current?.id);
  const removeHook = (hook: ProjectHook): void => {
    const outcome = session.dispatch('hook.delete', { hookId: hook.id });
    if (!outcome.ok) {
      report({ text: t`The hook was not removed. ${{ reason: outcome.error.message }}`, tone: 'error' });
      return;
    }
    report({ text: t`Removed the hook “${{ name: hook.name }}”. Undo brings it back.`, tone: 'info' });
  };

  const currentName = current === undefined ? undefined : (candidates?.find((candidate) => candidate.sameAsCurrent)?.hall);
  const line = current === undefined
    ? t`No hall: this project is Blank, and every tool is here.`
    : `${hallTitleOf(currentName ?? current.id, language)}${current.starter === undefined ? '' : ` › ${currentName?.starters.find((starter) => starter.id === current?.starter) === undefined ? current.starter : starterName(currentName.starters.find((starter) => starter.id === current?.starter) as Starter, language)}`}`;

  return (
    <section className="hall-details" aria-labelledby="project-hall-title">
      <h3 id="project-hall-title"><Trans>Hall</Trans></h3>
      <p className="project-dialog-help">{line}</p>

      {candidates === undefined ? (
        <p className="project-dialog-help" role="status"><Trans>Reading the halls…</Trans></p>
      ) : (
        <>
          <label className="project-dialog-field">
            <span className="field-label">{current === undefined ? t`Start with a hall` : t`Change hall`}</span>
            <select
              value={pick ?? (chosen === undefined ? '' : `${chosen.hall.id}/${chosen.starter.id}`)}
              // Another starter is another hall's text, so the consent does not carry over to it: it is asked again for what is now chosen.
              onChange={(event) => {
                setPick(event.target.value);
                setReplaceInstructions(false);
              }}
            >
              {candidates.map((candidate) => (
                <option key={`${candidate.hall.id}/${candidate.starter.id}`} value={`${candidate.hall.id}/${candidate.starter.id}`}>
                  {hallTitleOf(candidate.hall, language)} › {starterName(candidate.starter, language)}
                </option>
              ))}
            </select>
            <span className="project-dialog-help">
              <Trans>Every hall can be added to any project, and choosing another one adds its starting points beside what you already have.</Trans>
            </span>
          </label>

          {preview === undefined ? (
            <p className="project-dialog-error" role="alert">{plan !== undefined && 'refused' in plan ? t`This hall's starting points could not be read, so nothing can be added from it.` : null}</p>
          ) : (
            <div className="hall-preview">
              {preview.nothingToAdd ? (
                <p className="project-dialog-help"><Trans>Everything this hall offers is already in the project, so nothing would be added.</Trans></p>
              ) : (
                <>
                  {preview.adds.length > 0 ? (
                    <p className="project-dialog-help">
                      <Trans>Adds:</Trans>{' '}
                      {preview.adds.map(addNameOf).join(' · ')}
                    </p>
                  ) : null}
                  {preview.relabels.length > 0 ? (
                    <p className="project-dialog-help">
                      <Trans>Shows these codex types as:</Trans>{' '}
                      {preview.relabels.map((label) => `${label.type} → ${label.label}`).join(' · ')}
                    </p>
                  ) : null}
                </>
              )}
              <p className="project-dialog-help"><Trans>Nothing is removed. Every page, recipe and word you already have stays where it is.</Trans></p>

              {preview.asksAboutInstructions ? (
                <label className="hall-consent">
                  <input type="checkbox" checked={replaceInstructions} onChange={(event) => setReplaceInstructions(event.target.checked)} />
                  <span><Trans>Replace my agent instructions with this hall’s</Trans></span>
                </label>
              ) : null}

              {preview.offeredRules.length > 0 ? (
                <div className="hall-rules">
                  <p className="project-dialog-help"><Trans>This hall suggests these rules. Turn one on and it is added to your agent rules; nothing is turned on until you say so.</Trans></p>
                  {preview.offeredRules.map((rule) => (
                    <div key={`${rule.effect}:${rule.tool}`} className="hall-rule">
                      <span>{ruleLine(rule)}</span>
                      <button
                        type="button"
                        className="button is-quiet"
                        onClick={() => report({ text: t`This rule is kept in your agent settings, where you can turn it on. Nothing was changed here.`, tone: 'info' })}
                      >
                        <Trans>Where to turn it on</Trans>
                      </button>
                    </div>
                  ))}
                </div>
              ) : null}

              <div className="project-dialog-row">
                <button type="button" className="button" disabled={busy !== null || preview.nothingToAdd} onClick={() => void apply()}>
                  {busy === 'adding' ? t`Adding…` : current === undefined ? t`Add this hall` : t`Add from this hall`}
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {previousHooks.length > 0 ? (
        <div className="hall-previous-hooks">
          <p className="project-dialog-help">
            <Trans>Hooks a hall you changed away from wrote are kept until you remove them.</Trans>
          </p>
          {previousHooks.map((hook) => {
            const originHall = hallOfHookOrigin(hook.origin);
            const originName = originHall === undefined ? '' : hallTitleOf(candidates?.find((candidate) => candidate.hall.id === originHall)?.hall ?? originHall, language);
            return (
              <div key={hook.id} className="hall-rule">
                <span><span dir="auto">{hook.name}</span>{originName === '' ? '' : ` — ${originName}`}</span>
                <button type="button" className="button is-quiet" disabled={busy !== null} onClick={() => removeHook(hook)}>
                  <Trans>Remove</Trans><span className="visually-hidden"> {hook.name}</span>
                </button>
              </div>
            );
          })}
        </div>
      ) : null}

      {current === undefined ? null : confirmRemove ? (
        <div className="hall-remove" role="alertdialog" aria-labelledby="project-hall-remove">
          <p id="project-hall-remove" className="project-dialog-help">
            <Trans>Removing the hall forgets which hall this is and the words it gave your codex types. Every page, recipe and rule it made stays.</Trans>
          </p>
          <div className="project-dialog-row">
            <button type="button" className="button is-quiet" disabled={busy !== null} onClick={remove}>
              {busy === 'removing' ? t`Removing…` : t`Remove the hall`}
            </button>
            <button type="button" className="button" onClick={() => setConfirmRemove(false)}><Trans>Keep it</Trans></button>
          </div>
        </div>
      ) : (
        <button type="button" className="button is-quiet" onClick={() => setConfirmRemove(true)}><Trans>Remove hall…</Trans></button>
      )}
    </section>
  );
}
