/**
 * The writer's review of each skill in a project ([extensibility.md §10](../../../../docs/architecture/extensibility.md)): a skill is
 * text the agent will read, pinned by `skillPin`, so a change to any of its files is a different pin. Kept in the app database's
 * `skill-reviews` store; the rules are pin-reviews.ts's.
 */

import { activeAppDb, type SkillReviewDb } from './app-db.js';
import { PinReviews, dropProjectRows } from './pin-reviews.js';

type SkillReviewHome = { readonly reviews?: SkillReviewDb } | null;

export class SkillReviews extends PinReviews {
  /** The reviews kept for a project. A database that cannot be read gives none, and says why in `failure`. */
  static async open(projectId: string, db: SkillReviewHome = activeAppDb()): Promise<SkillReviews> {
    return PinReviews.load(new SkillReviews(projectId, db?.reviews ?? null));
  }

  /** A project's reviews with nowhere to keep them: every skill is unreviewed, and an approval holds for the session. */
  static none(projectId: string): SkillReviews {
    return new SkillReviews(projectId, null);
  }
}

/** Removes every review kept for a project, when the project is removed. */
export function dropReviewsOf(projectId: string, db: SkillReviewHome = activeAppDb()): Promise<void> {
  return dropProjectRows(db?.reviews, projectId);
}
