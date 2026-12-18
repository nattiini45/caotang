/**
 * The writer's reviews of a project's skills and macros, and the per-project rows of the app database they share with the recurring
 * tasks' runs and consents ([extensibility.md §10](../../../../docs/architecture/extensibility.md)).
 *
 * The agent is not told of a skill or a macro until the writer has read all of it and approved it. The approval is its pin as it was
 * then: any change is a different pin, and it is unreviewed again. The reviews are kept in the app database (`caotang-app`), keyed by
 * project and name, and **never in the project, a bundle or an export**. A shared project therefore cannot ship its own approval, and a
 * bundle opened on another machine starts with everything unreviewed. With no app database (a private window that will not open one)
 * the reviews are kept for the session only, and the next open asks again: failing to remember is never a reason to trust.
 */

import { messageOf } from '@caotang/ids';

import type { SkillReviewDb, SkillReviewRecord } from './app-db.js';

/** The key of one project's row about one skill, macro or task. */
export const rowKey = (projectId: string, name: string): string => `${projectId}:${name}`;

/** A store of rows kept per project, as the app database holds each of them. */
interface ProjectRows {
  list(projectId: string): Promise<readonly { readonly key: string }[]>;
  delete(keys: readonly string[]): Promise<void>;
}

/** Removes every row a store keeps for a project, when the project is removed. A database that cannot be reached leaves them: they name no project that exists. */
export async function dropProjectRows(store: ProjectRows | undefined, projectId: string): Promise<void> {
  if (store === undefined) return;
  try {
    const kept = await store.list(projectId);
    await store.delete(kept.map((row) => row.key));
  } catch {
    // A row of a project that is gone is never read, so a failed sweep costs a few bytes and nothing else.
  }
}

/** The reviews of one project's skills or macros, by name. */
export class PinReviews {
  private readonly pins = new Map<string, string>();
  /** Why the last write to the app database failed, or `null`. The review itself still holds for the session. */
  failure: string | null = null;

  protected constructor(
    readonly projectId: string,
    private readonly db: SkillReviewDb | null,
  ) {}

  /** Reads the reviews kept for the project. A database that cannot be read gives none, and says why in {@link failure}. */
  protected static async load<T extends PinReviews>(reviews: T): Promise<T> {
    if (reviews.db === null) return reviews;
    try {
      for (const record of await reviews.db.list(reviews.projectId)) reviews.pins.set(record.name, record.pin);
    } catch (error) {
      reviews.failure = messageOf(error);
    }
    return reviews;
  }

  /** The pin as the writer last reviewed it, or `undefined` when they have not. Read at each offer to the model. */
  pinOf(name: string): string | undefined {
    return this.pins.get(name);
  }

  /** Records that the writer read `name` as it is now (its `pin`) and approved it. */
  async approve(name: string, pin: string, now: Date = new Date()): Promise<void> {
    this.pins.set(name, pin);
    if (this.db === null) return;
    const record: SkillReviewRecord = { key: rowKey(this.projectId, name), projectId: this.projectId, name, pin, reviewedAt: now.toISOString() };
    try {
      await this.db.put(record);
      this.failure = null;
    } catch (error) {
      this.failure = messageOf(error);
    }
  }

  /** Forgets a review: it is unreviewed from now on. */
  async forget(name: string): Promise<void> {
    if (!this.pins.delete(name)) return;
    if (this.db === null) return;
    try {
      await this.db.delete([rowKey(this.projectId, name)]);
    } catch (error) {
      this.failure = messageOf(error);
    }
  }
}
