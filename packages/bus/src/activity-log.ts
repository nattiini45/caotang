/**
 * The activity log — [command-bus.md §8](docs/architecture/command-bus.md).
 *
 * The pipeline fills the fields it can honestly fill and leaves the rest out rather than defaulting them: the envelope's
 * `at`, `command`, `issuedBy`, `turnId` and `callId`; `undoGroupId` exactly when §5 registered something; `source`, stamped.
 * `affected` and `summary` come from the **apply**, the only thing standing on both sides of its own effect (a rename's
 * new title, a deleted node's title); a dispatch that reported none is refused rather than given an empty digest.
 * `tokensSpent` is the gateway's to write, never the bus's.
 *
 * One row per *executed* command: a refusal at the name, `validate` or the gate leaves none. A `defect` row is not an
 * execution — it reports something the bus found in an apply after the fact, and it can stand without an effect row.
 */

import type { MessageRef } from '@caotang/i18n';

import type { CommandName } from './command.js';

/**
 * Where a dispatch came from (command-bus §8). `'native'` is the in-process UI and
 * agent; `'mcp'` is reserved for the v0.2 external client. The caller names it when
 * it calls `execute()`, and the row stamps it.
 */
export type ActivitySource = 'native' | 'mcp';

/** §8's `affected` element: the node id, and the **human title** (*"human titles, not bare ids"*). */
export interface ActivityAffected {
  readonly nodeId: string;
  readonly title: string;
}

/**
 * What one dispatch hands the pipeline so §8's row can be written: the nodes whose
 * rendered content changed, and the digest that says what happened.
 *
 * **`affected` is empty when nothing's content changed, which is not the same as
 * "unknown".** A `codex.upsert` that creates an unattached entry changes no node;
 * a `view.setScroll` changes the view state the subscriber already holds. Both
 * report `[]`, and the digest is what carries the fact.
 */
export interface ActivityReport {
  readonly affected: readonly ActivityAffected[];
  /** §8's digest: *"moved 3 scenes into Chapter 4"*. Never empty, never a restatement of the command name. */
  readonly summary: string;
  /** I7: the same digest as a message reference, when the apply has one. The English stays for MCP/CLI/SDK and old rows. */
  readonly summaryRef?: MessageRef;
}

/**
 * The defects §8's log carries a row for, found after the fact. `late-undo-capture`: an apply captured from a timer or a
 * floating continuation after its dispatch settled, and the payload was dropped.
 */
export type ActivityDefect = 'late-undo-capture';

export interface ActivityEntry {
  /** §2's `createdAt` — epoch ms, log/display only */
  readonly at: number;
  /** the command name, from §9's closed set */
  readonly command: string;
  readonly issuedBy: 'user' | 'agent';
  readonly turnId?: string;
  readonly callId?: string;
  /** §5's group, when one was registered into — absent for a `view.*` event */
  readonly undoGroupId?: string;
  /** Stamped rather than omitted, so a reader never applies a default to tell a native row from an external one. */
  readonly source: ActivitySource;
  /** §8: the nodes this command changed, with their titles. Empty is a real answer; see `ActivityReport`. */
  readonly affected: readonly ActivityAffected[];
  /** §8's digest. Required, and the pipeline refuses a dispatch that reported none. */
  readonly summary: string;
  /** I7: the digest as a message reference when the apply supplied one; a stored row without it renders as written. */
  readonly summaryRef?: MessageRef;
  /** §8's agent-turn token cost, the gateway ledger's to write; the bus omits the key. */
  readonly tokensSpent?: number;
  /** Set only on a row that reports a defect found after the fact, never on a row reporting an effect. */
  readonly defect?: ActivityDefect;
}

export interface ActivityLog {
  append(entry: ActivityEntry): void;
  /** Append order, oldest first. A copy: a subscriber cannot rewrite the log. */
  entries(): readonly ActivityEntry[];
  readonly length: number;
  /** The entries of one group, in append order — §5's checkpoint row is this slice. */
  entriesForGroup(groupId: string): readonly ActivityEntry[];
}

export function createActivityLog(): ActivityLog {
  const entries: ActivityEntry[] = [];

  return {
    append(entry) {
      entries.push(entry);
    },
    entries: () => [...entries],
    get length() {
      return entries.length;
    },
    entriesForGroup: (groupId) => entries.filter((entry) => entry.undoGroupId === groupId),
  };
}

/** §3's step-6 surface, handed to an apply for one dispatch; the pipeline refuses a dispatch that reported nothing. */
export interface ActivityScope {
  /** Hand over §8's `affected` and `summary` for this dispatch. Once. */
  report(report: ActivityReport): void;
  /** What the apply handed over — `undefined` if it handed over nothing, which the pipeline refuses. */
  readonly reported: () => ActivityReport | undefined;
}

/**
 * One report per dispatch, and the second **throws** rather than overwriting (§8: one entry per executed command). The
 * throw lands in the pipeline's apply-threw path, which registers what was captured so far — so every apply reports
 * **last**, after its undo capture.
 */
export function createActivityScope(name: CommandName): ActivityScope {
  let report: ActivityReport | undefined;

  return {
    report(next: ActivityReport) {
      if (report !== undefined) {
        throw new Error(
          `the apply for "${name}" reported to the activity log twice, and §8 writes one entry per executed command. The first report is kept; the second is refused.`,
        );
      }
      // Copied, so an apply that keeps the array cannot rewrite an appended row.
      report = { affected: [...next.affected], summary: next.summary, ...(next.summaryRef === undefined ? {} : { summaryRef: next.summaryRef }) };
    },
    reported: () => report,
  };
}
