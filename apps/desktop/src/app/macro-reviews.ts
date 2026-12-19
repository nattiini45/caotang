/**
 * The writer's review of each macro in a project ([extensibility.md §10](../../../../docs/architecture/extensibility.md)): a macro is a
 * plan template the agent may be told of, pinned by the canonical-JSON SHA-256 of the macro. Kept in the app database's
 * `macro-reviews` store; the rules are pin-reviews.ts's.
 */

import { activeAppDb, type MacroReviewDb } from './app-db.js';
import { PinReviews, dropProjectRows } from './pin-reviews.js';

type MacroReviewHome = { readonly macroReviews?: MacroReviewDb } | null;

export class MacroReviews extends PinReviews {
  /** The reviews kept for a project. A database that cannot be read gives none, and says why in `failure`. */
  static async open(projectId: string, db: MacroReviewHome = activeAppDb()): Promise<MacroReviews> {
    return PinReviews.load(new MacroReviews(projectId, db?.macroReviews ?? null));
  }

  /** A project's reviews with nowhere to keep them: every macro is unreviewed, and an approval holds for the session. */
  static none(projectId: string): MacroReviews {
    return new MacroReviews(projectId, null);
  }
}

/** Removes every review kept for a project, when the project is removed. */
export function dropMacroReviewsOf(projectId: string, db: MacroReviewHome = activeAppDb()): Promise<void> {
  return dropProjectRows(db?.macroReviews, projectId);
}
