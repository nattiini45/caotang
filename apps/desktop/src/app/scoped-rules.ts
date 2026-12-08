/**
 * The writer's folder-scoped allow rules of one project (agent-harness.md §4, "Rules", #520).
 *
 * A scoped allow approves the agent's writes inside one binder folder of one project, so it is keyed by that project and kept in
 * the app database (`caotang-app`, the `scoped-rules` store), **never in the project, a bundle or an export**. A shared project
 * therefore cannot ship its own approval, and a copy or import mints a fresh project id and inherits nothing; an incoming project
 * whose id already has scoped rules on this machine is re-keyed on open as if it were a collision (project-format.md, the open
 * and import rules). Only `allow` rules with a `{ subtree: nodeId }` scope live here: app storage holds no title path, and a deny
 * or ask never belongs to one machine's project instance.
 *
 * With no app database (a private window that will not open one) the rules are kept for the session only, and the next open has
 * none: failing to remember is never a reason to approve.
 */

import { parseRules, type PermissionRule } from '@caotang/store';
import type { ScopedRulesDb } from './app-db.js';
import { activeAppDb } from './app-db.js';

/** A rule this store holds: an allow with a subtree scope. Anything else is refused at the boundary, never written. */
export function isScopedAllow(rule: PermissionRule): boolean {
  return rule.effect === 'allow' && rule.scope !== undefined && 'subtree' in rule.scope;
}

export class ScopedRules {
  private rules: readonly PermissionRule[] = [];
  /** Why the last read or write of the app database failed, or `null`. The session's rules still hold. */
  failure: string | null = null;

  private constructor(
    readonly projectId: string,
    private readonly db: ScopedRulesDb | null,
  ) {}

  /** The rules kept for a project. A database that cannot be read gives none, and says why in {@link failure}. */
  static async open(projectId: string, db: { readonly scopedRules?: ScopedRulesDb } | null = activeAppDb()): Promise<ScopedRules> {
    const scoped = new ScopedRules(projectId, db?.scopedRules ?? null);
    if (scoped.db === null) return scoped;
    try {
      const stored = await scoped.db.get(projectId);
      // The tolerant read drops what a hand-edited or older record cannot mean; anything but a scoped allow is dropped here too.
      const parsed = parseRules(stored, { trustedSettings: true, at: 'agent.rules.scoped' });
      scoped.rules = parsed.rules.filter(isScopedAllow);
    } catch (error) {
      scoped.failure = error instanceof Error ? error.message : String(error);
    }
    return scoped;
  }

  /** A project's scoped rules with nowhere to keep them: the list starts empty and an edit holds for the session. */
  static none(projectId: string): ScopedRules {
    return new ScopedRules(projectId, null);
  }

  /** The project's scoped allows, in the order the writer keeps them. Read by the session at each evaluation. */
  list(): readonly PermissionRule[] {
    return this.rules;
  }

  /** Replaces the whole list, keeping only scoped allows; the record is written whole, so a save never halves it. */
  async replace(rules: readonly PermissionRule[]): Promise<void> {
    this.rules = rules.filter(isScopedAllow);
    if (this.db === null) return;
    try {
      if (this.rules.length === 0) await this.db.delete(this.projectId);
      else await this.db.put({ key: this.projectId, projectId: this.projectId, rules: this.rules.map((rule) => ({ ...rule })) });
      this.failure = null;
    } catch (error) {
      this.failure = error instanceof Error ? error.message : String(error);
    }
  }
}

/** Removes the record kept for a project, when the project is removed. A database that cannot be reached leaves it: it names no project that exists. */
export async function dropScopedRulesOf(projectId: string, db: { readonly scopedRules?: ScopedRulesDb } | null = activeAppDb()): Promise<void> {
  const scoped = db?.scopedRules;
  if (scoped === undefined) return;
  try {
    await scoped.delete(projectId);
  } catch {
    // A rule of a project that is gone is never read, so a failed sweep costs a few bytes and nothing else.
  }
}

/** Whether any scoped rule is kept for a project id — the re-keying check of an import or copy (project-format.md, #520). */
export async function hasScopedRules(projectId: string, db: { readonly scopedRules?: ScopedRulesDb } | null = activeAppDb()): Promise<boolean> {
  const scoped = db?.scopedRules;
  if (scoped === undefined) return false;
  try {
    return (await scoped.get(projectId)) !== undefined;
  } catch {
    // A store that cannot be read answers as empty does: the project opens under its own id, and no rule was ever read for it.
    return false;
  }
}
