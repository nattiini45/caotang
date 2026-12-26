/**
 * The goal runner (agent-harness §7.2): turn after turn through the session until the checks pass or a stop rule
 * applies. The runner chooses the next intent and evaluates the checks; it applies nothing itself. Each iteration is
 * an ordinary `session.submit` turn, held to the mode, rules and limits the session carries.
 */

import type { runDeterministic } from '@caotang/coherence';

import type { AskBack } from '../../plan.js';
import { canonicalJson } from '../../util.js';
import { agentScan, documentsInScope, evaluateChecks, type CheckResult } from '../checks.js';
import type { TurnReport } from '../events.js';
import { scopeBreaches, type WriteScope } from '../goal-scope.js';
import {
  goalVerifierFields,
  goalVerifierSources,
  goalVerifierStateOf,
  snapshotGoalVerifierState,
  stepGoalVerifier,
  type GoalVerifierCheck,
  type GoalVerifierEvent,
  type GoalVerifierSource,
  type GoalVerifierUnavailableCode,
} from '../goal-verification.js';
import { GoalVerifierPersistenceError } from '../goal-verifier-call.js';
import { parseGoalVerifierVerdict, prepareGoalVerifierInput } from '../goal-verifier.js';
import { admit } from './admission.js';
import { iterationIntent, verifierTargets } from './intent.js';
import {
  DEFAULT_MAX_ITERATIONS,
  DEFAULT_STALL_AFTER,
  REGRESSION_OPTIONS,
  allPass,
  messageOr,
  plural,
  sum,
  type GoalCheckpoint,
  type GoalRunner,
  type GoalRun,
  type GoalStatus,
  type IterationRecord,
  type RegressionChoice,
} from './model.js';
import { firstStop, onlyUnmeetable, outOfIterations, unmeetableReason, type Stop, type StopExtra, type Verified } from './stops.js';

/* ------------------------------------------------------------------ *
 * The run.
 * ------------------------------------------------------------------ */

export function createGoalRunner(): GoalRunner {
  return {
    async start(goal, options) {
      const { session, state, meter } = options;
      const now = options.now ?? ((): Date => new Date());
      const admitted = admit(goal, options);
      goal = admitted.goal;
      if ('problem' in admitted) return { goal, status: 'refused', reason: admitted.problem, iterations: [], results: [], notes: [] };
      const { checks, verifier, plan, approvedLargeScope } = admitted;

      const maxIterations = goal.maxIterations ?? DEFAULT_MAX_ITERATIONS;
      const stallAfter = goal.stallAfter ?? DEFAULT_STALL_AFTER;
      const writeScope: WriteScope = goal.writeScope ?? { mode: 'full' };
      const evaluate = (): readonly CheckResult[] => evaluateChecks(checks, state, { ...(options.checks ?? {}), now: now(), withheld: options.withheld() });

      const iterations: IterationRecord[] = structuredClone([...(options.checkpoint?.iterations ?? [])]);
      const notes: string[] = [];
      // Said once: a failure that recurs on every iteration is one clause in `notes` and in `reason`, not one per iteration.
      const note = (text: string): void => {
        if (!notes.includes(text)) notes.push(text);
      };
      let results = evaluate();
      const passedBefore = new Set([...(options.checkpoint?.progress?.passed ?? []), ...results.filter((result) => result.pass).map((result) => result.key)]);
      let best = options.checkpoint?.progress?.best ?? sum(iterations[0]?.before ?? results);
      let sinceBest = options.checkpoint?.progress?.sinceBest ?? 0;
      /** A strictly lower total is progress; anything else is one more iteration since the best. */
      const progressTo = (total: number): void => {
        if (total < best) {
          best = total;
          sinceBest = 0;
        } else sinceBest += 1;
      };
      if (options.checkpoint?.progress === undefined) for (const iteration of iterations) progressTo(iteration.distance.after);
      let nextIteration = options.checkpoint?.nextIteration ?? 1;
      let completed: IterationRecord | undefined;
      let verifying = goalVerifierStateOf(options.checkpoint);
      let feedbackFence: (() => void) | undefined;
      const gated = verifier?.gate === true;
      const move = (event: GoalVerifierEvent): void => {
        verifying = stepGoalVerifier(verifying, event);
      };
      const verification = (): Pick<GoalRun, 'verification'> => ('result' in verifying ? { verification: verifying.result } : {});
      const checkpoint = (outcome?: GoalCheckpoint['outcome']): GoalCheckpoint => structuredClone({
        goal, approvedLargeScope, iterations, results, nextIteration, spend: meter.spend(),
        progress: { best, sinceBest, passed: [...passedBefore] }, ...(outcome === undefined ? {} : { outcome }), ...goalVerifierFields(verifying),
      });
      const commitIteration = async (outcome?: GoalCheckpoint['outcome']): Promise<string | undefined> => {
        const record = completed;
        completed = undefined;
        if (record === undefined || options.saveIteration === undefined) return undefined;
        try {
          await options.saveIteration(checkpoint(outcome), record);
          return undefined;
        } catch (error) {
          return `the completed goal checkpoint could not be saved after iteration ${record.n}: ${messageOr(error, 'storage refused')}`;
        }
      };

      const finish = async (status: GoalStatus, reason: string, extra: StopExtra = {}): Promise<GoalRun> => {
        let scanRunId: string | undefined;
        // A run that may not record its closing scan (an unattended run, which applies nothing before review) does not scan at all.
        if (plan !== undefined && options.recordScan !== false) {
          let scanned: ReturnType<typeof runDeterministic> | undefined;
          try {
            const hidden = options.withheld();
            scanned = agentScan(state, hidden.size === 0 ? undefined : hidden, plan.scope, options.checks?.dialogue).run(plan.checks, now());
          } catch (error) {
            note(`the closing coherence scan did not run: ${messageOr(error, 'the scope could not be read')}`);
          }
          // Recording is a second step with its own failure: the scan ran, but it is not the last scan in Findings.
          if (scanned !== undefined) {
            try {
              const file = scanned.file;
              if (options.recordCoherence === undefined) state.coherence = file;
              else options.recordCoherence(file);
              scanRunId = scanned.run.id;
            } catch (error) {
              note(`the closing coherence scan ran but could not be recorded, so it is not the last scan in Findings: ${messageOr(error, 'it could not be saved')}`);
            }
          }
        }
        // The status stays what the checks say; the notes ride along in the one sentence the host shows the writer.
        const said = [reason, ...notes].join('; ');
        const outcome = { status, reason: said, ...extra };
        const savesIteration = completed !== undefined && options.saveIteration !== undefined;
        let failed = await commitIteration(outcome);
        if (!savesIteration && options.saveCheckpoint !== undefined) {
          try {
            await options.saveCheckpoint(checkpoint(outcome));
          } catch (error) {
            failed = `the final goal checkpoint could not be saved: ${messageOr(error, 'storage refused')}`;
          }
        }
        return { goal, status: failed === undefined ? status : 'failed', reason: failed ?? said, iterations, results, notes, ...extra, ...(scanRunId === undefined ? {} : { scanRunId }), ...verification() };
      };

      const unavailable = (reason: string, code: GoalVerifierUnavailableCode): void => {
        move({ type: 'unavailable', key: canonicalJson(verifier), iteration: Math.max(0, nextIteration - 1), reason, code });
        feedbackFence = undefined;
      };
      /** Saves the verifier state; a refused save stops the goal, because a verifier call must never be repeated or lost. */
      const persist = async (phase: 'reservation' | 'settlement'): Promise<void> => {
        try {
          await options.saveCheckpoint?.(checkpoint());
        } catch {
          throw new GoalVerifierPersistenceError(phase);
        }
      };
      /** False, with the verifier marked unavailable, when the passages its verdict was about changed or left the read boundary. */
      const fenceHolds = (): boolean => {
        try {
          feedbackFence?.();
          return true;
        } catch {
          unavailable('The verified passages changed or are no longer readable.', 'source');
          return false;
        }
      };
      /** The passages as they read now, refused when they no longer hash as `sources` did. */
      const recapture = async (spec: GoalVerifierCheck, sources: readonly GoalVerifierSource[]): ReturnType<typeof goalVerifierSources> => {
        const captured = await goalVerifierSources(spec, sources.map(source => source.docId), state, options.withheld);
        if (canonicalJson(captured.sources) !== canonicalJson(sources)) throw new Error('changed sources');
        return captured;
      };
      /** Marks the verifier unavailable and saves that; the run goes on (`complete`) unless `ending` says it stops. */
      const settleUnavailable = async (reason: string, code: GoalVerifierUnavailableCode, ending: Verified = 'complete'): Promise<Verified> => {
        unavailable(reason, code);
        await persist('settlement');
        return ending;
      };
      const verifyPending = async (): Promise<Verified> => {
        if (!('pending' in verifying) || verifier === undefined) return 'complete';
        const pending = verifying.pending;
        if (pending.key !== canonicalJson(verifier)) throw new Error('The saved verifier definition no longer matches the goal.');
        if (pending.phase !== 'prepared') return settleUnavailable('The verifier may already have been sent, but no verdict was saved. It was not repeated.', 'interrupted');
        const limit = meter.stopped();
        if (limit !== undefined) return settleUnavailable('The verifier could not run within the shared run limits.', 'budget', { budget: limit });
        if (options.signal?.aborted === true) return 'cancelled';
        if (pending.input.excerpts.length === 0) return settleUnavailable('There are no changed readable text passages to verify.', 'no-changes');
        if (options.verifier === undefined) return settleUnavailable('The Background verifier is unavailable.', 'route');
        let captured: Awaited<ReturnType<typeof goalVerifierSources>>;
        try {
          captured = await recapture(verifier, pending.sources);
        } catch {
          return settleUnavailable('The verifier passages changed or are no longer readable in their scope.', 'source');
        }
        let call;
        try {
          call = await options.verifier(pending.input, async admission => {
            move({ type: admission.phase, ...(admission.reservation === undefined ? {} : { reservation: admission.reservation }) });
            await persist(admission.phase === 'reserved' ? 'reservation' : 'settlement');
          }, () => {
            options.signal?.throwIfAborted();
            captured.fence();
          });
        } catch (error) {
          if (error instanceof GoalVerifierPersistenceError) throw error;
          return settleUnavailable('The verifier request could not finish.', 'route');
        }
        if (call.kind === 'cancelled') return settleUnavailable('The writer stopped verification.', 'stopped', 'cancelled');
        if (call.kind === 'budget') return settleUnavailable('The verifier could not run within the shared run limits.', 'budget', { budget: call.stop });
        if (call.kind === 'failed') return settleUnavailable(call.reason, 'route');
        try {
          captured.fence();
        } catch {
          return settleUnavailable('The verified passages changed or are no longer readable.', 'source');
        }
        try {
          move({ type: 'verdict', verdict: parseGoalVerifierVerdict(call.content) });
          feedbackFence = captured.fence;
        } catch {
          unavailable('The verifier reply could not be validated.', 'reply');
        }
        await persist('settlement');
        return 'complete';
      };
      const gatePasses = (): boolean => {
        fenceHolds();
        return !gated || (verifying.kind === 'complete' && verifying.result.verdict?.pass === true);
      };
      const unavailableGateReason = (): string | undefined => gated && verifying.kind === 'unavailable' ? verifying.result.reason ?? 'the required verifier is unavailable' : undefined;
      const remaining = (): string => sum(results) === 0 && gated ? 'the required verifier is still unmet' : `${sum(results)} left`;
      const verifiedStop = async (): Promise<Stop | undefined> => {
        try {
          const outcome = await verifyPending();
          if (outcome === 'cancelled') return ['cancelled', 'the writer stopped the run'];
          if (!fenceHolds()) await persist('settlement');
          results = evaluate();
          const budget = typeof outcome === 'object' ? outcome.budget : undefined;
          const currentStop = meter.stopped();
          const stop = budget ?? currentStop;
          if ((budget !== undefined && gated) || (currentStop !== undefined && (gated || !allPass(results)))) {
            return ['budget', 'the verifier reached a shared run limit', stop === undefined ? {} : { budgetStop: stop }];
          }
        } catch (error) {
          return ['failed', error instanceof GoalVerifierPersistenceError ? error.message : 'the saved verification could not be read safely'];
        }
        return undefined;
      };
      /** The writer's Stop or a run limit, checked before an iteration starts. */
      const heldBefore = (n: number): Stop | undefined => {
        if (options.signal?.aborted === true) return ['cancelled', 'the writer stopped the run'];
        const limit = meter.stopped();
        return limit === undefined ? undefined : ['budget', `the run reached its ${limit.dimension} limit before iteration ${n}`, { budgetStop: limit }];
      };

      if (options.checkpoint?.outcome !== undefined) return { goal, ...options.checkpoint.outcome, iterations, results, notes, ...verification() };
      if (verifier !== undefined && 'result' in verifying) {
        const saved = verifying.result;
        try {
          if (saved.key !== canonicalJson(verifier)) throw new Error('changed definition');
          feedbackFence = (await recapture(verifier, saved.sources)).fence;
        } catch {
          unavailable('The saved verifier result no longer matches the readable passages.', 'source');
        }
      }
      if ('pending' in verifying) {
        const stopped = await verifiedStop();
        if (stopped !== undefined) return finish(...stopped);
        const reason = unavailableGateReason();
        if (reason !== undefined) return finish('failed', reason);
      }
      if (allPass(results) && gatePasses()) {
        if (verifier !== undefined && !('result' in verifying)) unavailable('There are no changed text passages: every deterministic check already passes.', 'no-changes');
        return finish('passed', 'every check already passes, so no turn was needed');
      }
      if (onlyUnmeetable(results)) return finish('failed', unmeetableReason(results));

      for (;;) {
        const n = nextIteration;
        const held = heldBefore(n);
        if (held !== undefined) return finish(...held);
        if (n > maxIterations) return finish(...outOfIterations(maxIterations, remaining()));
        if (options.saveCheckpoint !== undefined) {
          try {
            await options.saveCheckpoint(checkpoint());
          } catch (error) {
            return { goal, status: 'failed', reason: `the goal checkpoint could not be saved before iteration ${n}: ${messageOr(error, 'storage refused')}`, iterations, results, notes };
          }
          const heldAfterSave = heldBefore(n);
          if (heldAfterSave !== undefined) return finish(...heldAfterSave);
        }
        const preparedWithheld = canonicalJson([...options.withheld()].sort());
        results = evaluate();
        if (onlyUnmeetable(results)) return finish('failed', unmeetableReason(results));
        const before = results;
        let feedback = verification().verification;
        try { feedbackFence?.(); } catch { feedback = undefined; }
        const verifierDocuments = gated && verifier !== undefined ? documentsInScope(state, verifier.scope, options.withheld()).nodes : undefined;
        const intent = iterationIntent(goal, before, n, feedback, verifierDocuments);
        const preparedTargets = verifierTargets(goal, verifierDocuments ?? []).map(node => ({ id: node.id, title: node.title }));
        const preparedFeedbackFence = gated && feedback?.status === 'complete' && feedback.verdict?.pass === false ? feedbackFence : undefined;
        const treeBefore = state.manifest.tree.map((node) => ({ ...node }));
        const verifierWithheldBefore = verifier === undefined ? undefined : new Set(options.withheld());
        const verifierBefore = verifier === undefined ? undefined : snapshotGoalVerifierState(state);
        let report: TurnReport;
        try {
          report = await session.submit(intent, {
            ...(options.turn ?? {}),
            ...(options.signal === undefined ? {} : { signal: options.signal }),
            preparedReadBoundary: hasSentRequest => {
              const hidden = options.withheld();
              if (canonicalJson([...hidden].sort()) !== preparedWithheld) return false;
              if (hasSentRequest) return true;
              try { preparedFeedbackFence?.(); } catch { return false; }
              if (verifier === undefined || preparedTargets.length === 0) return true;
              const current = documentsInScope(state, verifier.scope, hidden).nodes;
              return preparedTargets.every(target => state.documents.has(target.id) && current.some(node => node.id === target.id && node.title === target.title));
            },
          });
        } catch (error) {
          return finish('failed', `iteration ${n} could not run: ${messageOr(error, 'the turn threw')}`);
        }
        results = evaluate();
        const breaches = scopeBreaches(report, state, treeBefore, writeScope);
        const record: IterationRecord = { n, turnId: report.turnId, intent, before, after: results, report, distance: { before: sum(before), after: sum(results) }, outOfScope: breaches };
        iterations.push(record);
        nextIteration = n + 1;
        completed = record;
        let broken = results.filter((result) => !result.pass && passedBefore.has(result.key));
        for (const result of results) if (result.pass) passedBefore.add(result.key);
        const total = sum(results);
        progressTo(total);
        try {
          await options.onIteration?.(record);
        } catch (error) {
          note(`the iteration observer failed: ${messageOr(error, 'it threw')}`);
        }

        const stop = await firstStop({
          n, report, breaches, total, sinceBest, stallAfter, maxIterations, gated,
          results: () => results,
          limit: () => meter.stopped(),
          remaining,
          passes: () => allPass(results) && gatePasses(),
          verified: async () => {
            if (verifier !== undefined && broken.length > 0) {
              // An earlier result is not this iteration's review, which is skipped.
              if ('result' in verifying) verifying = { kind: 'idle' };
              unavailable('Independent review was skipped because a deterministic check regressed.', 'stopped');
            }
            if (verifier === undefined || verifierBefore === undefined || broken.length > 0) return undefined;
            if (Boolean(options.signal?.aborted) || report.status === 'cancelled') return ['cancelled', 'the writer stopped the run'];
            const limit = report.budgetStop ?? meter.stopped();
            if (limit !== undefined) return ['budget', 'the shared run limit was reached before verification', { budgetStop: limit }];
            if (report.status === 'failed') return ['failed', `iteration ${n} failed: ${report.summary}`];
            try {
              const hidden = new Set([...(verifierWithheldBefore ?? []), ...options.withheld()]);
              const input = prepareGoalVerifierInput(verifier, verifierBefore, state, hidden);
              const captured = await goalVerifierSources(verifier, input.excerpts.map(excerpt => excerpt.docId), state, options.withheld);
              move({ type: 'prepare', pending: { key: canonicalJson(verifier), iteration: n, phase: 'prepared', input, sources: captured.sources } });
            } catch {
              unavailable('The verifier passages could not be prepared under the current read boundary.', 'source');
            }
            const failed = await commitIteration();
            if (failed !== undefined) return ['failed', failed];
            const stopped = await verifiedStop();
            if (stopped !== undefined) return stopped;
            broken = results.filter(result => !result.pass && passedBefore.has(result.key));
            const reason = unavailableGateReason();
            return broken.length === 0 && reason !== undefined ? ['failed', reason] : undefined;
          },
          regression: async () => {
            if (broken.length === 0) return undefined;
            const askBack: AskBack = {
              code: 'needs_input',
              reason: `iteration ${n} broke a check that passed: ${broken.map((result) => result.label).join('; ')}`,
              options: [...REGRESSION_OPTIONS],
            };
            let choice: RegressionChoice;
            try {
              choice = options.onRegression === undefined ? 'stop' : await options.onRegression({ iteration: n, turnId: report.turnId, broken });
            } catch (error) {
              // An unanswerable question is a stop, never a guess: the iteration stays applied and nothing is restored.
              return ['regressed', `${askBack.reason}; the question could not be answered (${messageOr(error, 'the callback threw')}), so the run stopped and nothing was restored`, { askBack }];
            }
            if (choice === 'restore') {
              const restored = session.restore(report.turnId);
              results = evaluate();
              // The bus undo is ok even when some compensations failed: those writes are still in the project.
              const left = restored.ok ? restored.value.failures : [];
              const said = !restored.ok
                ? `restoring iteration ${n} failed: ${restored.error.message}`
                : left.length === 0
                  ? `iteration ${n} was restored`
                  : `restoring iteration ${n} left ${plural(left.length, 'write')} in place: ${left.map((failure) => failure.target).join(', ')}`;
              return ['regressed', `${askBack.reason}; ${said}`, { askBack }];
            }
            if (choice === 'stop') return ['regressed', askBack.reason, { askBack }];
            // Continue anyway: the writer has seen it, so it is not a regression again unless the check is fixed and breaks once more.
            for (const result of broken) passedBefore.delete(result.key);
            return undefined;
          },
        });
        if (stop !== undefined) return finish(...stop);
        const failed = await commitIteration();
        if (failed !== undefined) return finish('failed', failed);
      }
    },
  };
}
