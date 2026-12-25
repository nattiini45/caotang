/**
 * What the furniture reads from one open project: the binder's filter result for a criteria set, the goal progress probe, and
 * the one furniture store each session gets (binder-filters §3, goals-progress §2.2, §9.2, §9.3). Part of the furniture store
 * (furniture-store.ts); the shapes live in model.ts and the store class in store.ts.
 */
import { createBinderIndex, evaluateFilter, goalCharsOf, vocabularyIds, wordsWrittenBetween, type BinderIndex, type FilterCriteria, type FilterResult, type GoalProbe } from '@caotang/furniture';
import { getBody, sectionLimitCount, type ProjectState, type SessionRecord } from '@caotang/store';
import { activeAppDb } from '../app-db.js';
import type { ProjectSession } from '../session.js';
import { FurnitureStore } from './store.js';

/**
 * The binder's result set for a criteria set (binder-filters §3): the nodes that match, their ancestors, and the two roots.
 * Pure over the project, so the tree the binder shows and the count its bar shows are the same answer.
 */
export function filterResultFor(state: ProjectState, criteria: FilterCriteria, now: Date): FilterResult {
  const index = createBinderIndex(state.manifest.tree, state.manifest.derived.wordCounts);
  return evaluateFilter(
    { criteria },
    index,
    { bodyOf: (id) => getBody(state, id), now, vocabulary: vocabularyIds(state.manifest.vocabulary) },
  );
}

/**
 * The probe a goal's progress reads for one open project (goals-progress §2.2, §9.2, §9.3): the word and character sums of the binder,
 * whether a node is a goal's target, and the words written in a window of sessions. `sessions` is the log the footer loaded, and the
 * open sitting's words are added, because the log holds a sitting only once it ends. Characters are measured from the bodies when a
 * probe first asks for them, so a project with no `chars` goal is never read for them.
 */
export function goalProbeOf(session: ProjectSession, sessions: readonly SessionRecord[]): GoalProbe {
  return goalProbeFor(session.state, () => session.sittingWords(), sessions);
}

/**
 * The probe a goal's progress reads for one project state and the open sitting's words (goals-progress §2.2, §9.2, §9.3,
 * §11). Pure over its arguments, so the page and limit readouts can be tested without an open session.
 */
export function goalProbeFor(state: ProjectState, sittingWords: () => number, sessions: readonly SessionRecord[]): GoalProbe {
  const wordCounts = state.manifest.derived.wordCounts;
  const index = createBinderIndex(state.manifest.tree, wordCounts);
  let measured: BinderIndex | undefined;
  return {
    wordsOf: (id) => index.wordsOf(id),
    isGoalTarget: (id) => index.isGoalTarget(id),
    charsOf: (id) => {
      measured ??= createBinderIndex(state.manifest.tree, wordCounts, charCountsOf(state));
      return measured.charsOf(id);
    },
    // goals-progress §11: pages are estimated from the counted words, and a limited goal counts its section with the
    // store's own rule so the progress and the hooks words check agree.
    pagesOf: (id) => sectionLimitCount(state, id, 'pages'),
    limitOf: (id, metric, exclude) => sectionLimitCount(state, id, metric, exclude),
    wordsWrittenIn: (span) => wordsWrittenBetween(sessions, span.from, span.to) + sittingWords(),
  };
}

/** The characters of each document's body, by id (goals-progress §9.2). A folder or the root carries none of its own. */
function charCountsOf(state: ProjectState): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const node of state.manifest.tree) {
    if (node.type === 'document') counts[node.id] = goalCharsOf(getBody(state, node.id));
  }
  return counts;
}

const stores = new WeakMap<ProjectSession, FurnitureStore>();

/** The furniture store of a session, made and moved the first time it is asked for. */
export function furnitureFor(session: ProjectSession): FurnitureStore {
  let store = stores.get(session);
  if (store === undefined) {
    store = new FurnitureStore(session, activeAppDb());
    stores.set(session, store);
    void store.load();
  }
  return store;
}
